import { randomUUID } from "node:crypto";
import type { Query } from "../audit/store";
import { LOGIN_MINUTES, SESSION_DAYS } from "./tokens";

export type Account = { id: string; email: string; stripe_customer_id: string | null };
type When = string | Date;

export type SubscriptionInput = {
  id: string;
  userId: string;
  customerId: string | null;
  status: string;
  periodStart: string;
  periodEnd: string;
  cancelAtPeriodEnd: boolean;
  eventCreated: number;
};

export type Entitlement =
  | { kind: "credit"; creditId: string }
  | { kind: "subscription"; subscriptionId: string; period: string };

// Se distingue por una cadena (no por un booleano) para que el tipo se estreche también sin "strict".
export type Consumed = { status: "granted"; entitlement: Entitlement } | { status: "denied"; reason: "payment" | "limit" };

export type Summary = {
  credits: number;
  subscription: null | {
    status: string;
    periodEnd: string;
    used: number;
    limit: number;
    cancelAtPeriodEnd: boolean;
  };
  canPortal: boolean;
};

const iso = (value: When) => new Date(value).toISOString();
const ACTIVE = "status IN ('active','trialing') AND current_period_end + interval '3 days' > clock_timestamp()";

export function createBillingStore(query: Query) {
  return {
    // ---- acceso por enlace
    async countLoginTokens(email: string | null, minutes: number): Promise<number> {
      const rows = await query(
        `SELECT count(*)::int AS n FROM liberate_login_tokens
          WHERE ($1::text IS NULL OR email = $1::text) AND created_at > clock_timestamp() - make_interval(mins => $2::int)`,
        [email, minutes]
      );
      return Number(rows[0]?.n ?? 0);
    },

    async countLoginTokensByIp(ipHash: string, minutes: number): Promise<number> {
      const rows = await query(
        "SELECT count(*)::int AS n FROM liberate_login_tokens WHERE ip_hash = $1 AND created_at > clock_timestamp() - make_interval(mins => $2::int)",
        [ipHash, minutes]
      );
      return Number(rows[0]?.n ?? 0);
    },

    /** Email del enlace si sigue siendo válido, sin gastarlo (para pedir confirmación antes de entrar). */
    async peekLoginToken(hash: string): Promise<string | null> {
      const rows = await query(
        "SELECT email FROM liberate_login_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > clock_timestamp()",
        [hash]
      );
      return rows[0]?.email ?? null;
    },

    /** Si algo falla justo después de gastar el enlace, se devuelve para que el usuario pueda reintentar. */
    async releaseLoginToken(hash: string): Promise<void> {
      await query("UPDATE liberate_login_tokens SET used_at = NULL WHERE token_hash = $1", [hash]);
    },

    async createLoginToken(hash: string, email: string, ipHash: string | null = null): Promise<void> {
      await query("DELETE FROM liberate_login_tokens WHERE expires_at < now() - interval '1 day'");
      await query(
        `INSERT INTO liberate_login_tokens (token_hash, email, expires_at, ip_hash)
         VALUES ($1, $2, clock_timestamp() + make_interval(mins => $3::int), $4)`,
        [hash, email, LOGIN_MINUTES, ipHash]
      );
    },

    /** Un enlace solo sirve una vez: el UPDATE lo marca y lo devuelve en un único paso. */
    async consumeLoginToken(hash: string): Promise<string | null> {
      const rows = await query(
        `UPDATE liberate_login_tokens SET used_at = clock_timestamp()
          WHERE token_hash = $1 AND used_at IS NULL AND expires_at > clock_timestamp() RETURNING email`,
        [hash]
      );
      return rows[0]?.email ?? null;
    },

    async upsertUser(email: string): Promise<Account> {
      const rows = await query(
        `INSERT INTO liberate_users (id, email) VALUES ($1::uuid, $2)
         ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
         RETURNING id, email, stripe_customer_id`,
        [randomUUID(), email]
      );
      return rows[0];
    },

    async createSession(hash: string, userId: string): Promise<void> {
      await query("DELETE FROM liberate_sessions WHERE expires_at < now()");
      await query(
        `INSERT INTO liberate_sessions (token_hash, user_id, expires_at)
         VALUES ($1, $2::uuid, clock_timestamp() + make_interval(days => $3::int))`,
        [hash, userId, SESSION_DAYS]
      );
    },

    async getSession(hash: string): Promise<Account | null> {
      const rows = await query(
        `SELECT u.id, u.email, u.stripe_customer_id FROM liberate_sessions s
           JOIN liberate_users u ON u.id = s.user_id
          WHERE s.token_hash = $1 AND s.expires_at > clock_timestamp()`,
        [hash]
      );
      return rows[0] ?? null;
    },

    async deleteSession(hash: string): Promise<void> {
      await query("DELETE FROM liberate_sessions WHERE token_hash = $1", [hash]);
    },

    // ---- clientes de Stripe
    async getUser(id: string): Promise<Account | null> {
      if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
      const rows = await query("SELECT id, email, stripe_customer_id FROM liberate_users WHERE id = $1::uuid", [id]);
      return rows[0] ?? null;
    },

    async findUserByCustomer(customerId: string): Promise<Account | null> {
      const rows = await query(
        "SELECT id, email, stripe_customer_id FROM liberate_users WHERE stripe_customer_id = $1",
        [customerId]
      );
      return rows[0] ?? null;
    },

    async setCustomer(userId: string, customerId: string): Promise<void> {
      await query(
        "UPDATE liberate_users SET stripe_customer_id = $2 WHERE id = $1::uuid AND stripe_customer_id IS NULL",
        [userId, customerId]
      );
    },

    // ---- pagos
    async eventSeen(eventId: string): Promise<boolean> {
      return (await query("SELECT 1 AS seen FROM liberate_stripe_events WHERE event_id = $1", [eventId])).length > 0;
    },

    async markEvent(eventId: string, type: string): Promise<void> {
      await query(
        "INSERT INTO liberate_stripe_events (event_id, type) VALUES ($1, $2) ON CONFLICT (event_id) DO NOTHING",
        [eventId, type]
      );
    },

    /** Idempotente: la misma sesión de pago nunca crea dos créditos. */
    async grantCredit(userId: string, sessionId: string, paymentIntent: string | null): Promise<boolean> {
      const rows = await query(
        `INSERT INTO liberate_credits (id, user_id, stripe_session_id, payment_intent, revoked_at)
         VALUES ($1::uuid, $2::uuid, $3, $4::text,
                 CASE WHEN EXISTS (SELECT 1 FROM liberate_revoked_payments WHERE payment_intent = $4::text) THEN now() END)
         ON CONFLICT (stripe_session_id) DO NOTHING RETURNING id`,
        [randomUUID(), userId, sessionId, paymentIntent]
      );
      return rows.length > 0;
    },

    /**
     * Un reembolso o disputa retira el crédito (usado o no, para que no pueda volver con una devolución)
     * y deja anotado el pago por si el aviso del cobro llega más tarde.
     */
    async revokeCredit(paymentIntent: string): Promise<boolean> {
      await query("INSERT INTO liberate_revoked_payments (payment_intent) VALUES ($1) ON CONFLICT (payment_intent) DO NOTHING", [paymentIntent]);
      const rows = await query(
        "UPDATE liberate_credits SET revoked_at = now() WHERE payment_intent = $1 AND revoked_at IS NULL RETURNING id",
        [paymentIntent]
      );
      return rows.length > 0;
    },

    /** Ignora eventos más antiguos que el último aplicado y reinicia el contador al cambiar de periodo. */
    async upsertSubscription(sub: SubscriptionInput): Promise<void> {
      await query(
        `INSERT INTO liberate_subscriptions AS s
           (stripe_subscription_id, user_id, stripe_customer_id, status, current_period_start,
            current_period_end, cancel_at_period_end, last_event_created)
         VALUES ($1, $2::uuid, $3, $4, $5::timestamptz, $6::timestamptz, $7::boolean, $8::bigint)
         ON CONFLICT (stripe_subscription_id) DO UPDATE SET
           stripe_customer_id = EXCLUDED.stripe_customer_id,
           status = EXCLUDED.status,
           audits_used = CASE WHEN s.current_period_start IS DISTINCT FROM EXCLUDED.current_period_start THEN 0 ELSE s.audits_used END,
           current_period_start = EXCLUDED.current_period_start,
           current_period_end = EXCLUDED.current_period_end,
           cancel_at_period_end = EXCLUDED.cancel_at_period_end,
           last_event_created = EXCLUDED.last_event_created,
           updated_at = now()
         WHERE s.last_event_created < EXCLUDED.last_event_created
            OR (s.last_event_created = EXCLUDED.last_event_created
                AND EXCLUDED.status IN ('canceled','unpaid','past_due','incomplete_expired'))
         RETURNING stripe_subscription_id`,
        [sub.id, sub.userId, sub.customerId, sub.status, sub.periodStart, sub.periodEnd, sub.cancelAtPeriodEnd, sub.eventCreated]
      );
    },

    async summary(userId: string, limit: number): Promise<Summary> {
      const credits = await query(
        "SELECT count(*)::int AS n FROM liberate_credits WHERE user_id = $1::uuid AND consumed_at IS NULL AND revoked_at IS NULL",
        [userId]
      );
      const subs = await query(
        `SELECT status, current_period_end, audits_used, cancel_at_period_end, (${ACTIVE}) AS active
           FROM liberate_subscriptions WHERE user_id = $1::uuid ORDER BY current_period_end DESC LIMIT 1`,
        [userId]
      );
      const user = await query("SELECT stripe_customer_id FROM liberate_users WHERE id = $1::uuid", [userId]);
      const sub = subs[0];
      return {
        credits: Number(credits[0]?.n ?? 0),
        subscription: sub && sub.active
          ? { status: sub.status, periodEnd: iso(sub.current_period_end), used: Number(sub.audits_used), limit, cancelAtPeriodEnd: !!sub.cancel_at_period_end }
          : null,
        canPortal: !!user[0]?.stripe_customer_id
      };
    },

    /**
     * Gasta una auditoría: primero la del plan mensual y, si está agotada, un crédito suelto.
     * Cada UPDATE es atómico, así que dos peticiones simultáneas nunca gastan lo mismo dos veces.
     */
    async consume(userId: string, jobId: string, limit: number): Promise<Consumed> {
      const sub = await query(
        `UPDATE liberate_subscriptions SET audits_used = audits_used + 1, updated_at = now()
          WHERE stripe_subscription_id = (
                  SELECT stripe_subscription_id FROM liberate_subscriptions
                   WHERE user_id = $1::uuid AND ${ACTIVE} ORDER BY current_period_end DESC LIMIT 1)
            AND ${ACTIVE} AND audits_used < $2::int
          RETURNING stripe_subscription_id, current_period_start`,
        [userId, limit]
      );
      if (sub[0]) {
        return { status: "granted", entitlement: { kind: "subscription", subscriptionId: sub[0].stripe_subscription_id, period: iso(sub[0].current_period_start) } };
      }

      const credit = await query(
        `UPDATE liberate_credits SET consumed_at = now(), consumed_job_id = $2::uuid
          WHERE id = (SELECT id FROM liberate_credits
                       WHERE user_id = $1::uuid AND consumed_at IS NULL AND revoked_at IS NULL
                       ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
            AND consumed_at IS NULL AND revoked_at IS NULL RETURNING id`,
        [userId, jobId]
      );
      if (credit[0]) return { status: "granted", entitlement: { kind: "credit", creditId: credit[0].id } };

      const capped = await query(
        `SELECT 1 AS capped FROM liberate_subscriptions WHERE user_id = $1::uuid AND ${ACTIVE} LIMIT 1`,
        [userId]
      );
      return { status: "denied", reason: capped.length ? "limit" : "payment" };
    },

    /** Devuelve lo gastado (la auditoría no llegó a crearse o la web no se pudo analizar). */
    async giveBack(entitlement: Entitlement): Promise<void> {
      if (entitlement.kind === "credit") {
        await query(
          "UPDATE liberate_credits SET consumed_at = NULL, consumed_job_id = NULL WHERE id = $1::uuid AND revoked_at IS NULL",
          [entitlement.creditId]
        );
      } else {
        await query(
          `UPDATE liberate_subscriptions SET audits_used = greatest(audits_used - 1, 0)
            WHERE stripe_subscription_id = $1 AND current_period_start = $2::timestamptz`,
          [entitlement.subscriptionId, entitlement.period]
        );
      }
    },

    async createJob(args: { id: string; url: string; model: string; total: number; userId: string; entitlement: Entitlement }): Promise<void> {
      const e = args.entitlement;
      await query(
        `INSERT INTO liberate_audit_jobs
           (id, url, model, agents_total, user_id, entitlement, credit_id, subscription_id, entitlement_period)
         VALUES ($1::uuid, $2, $3, $4::int, $5::uuid, $6, $7::uuid, $8, $9::timestamptz)`,
        [
          args.id, args.url, args.model, args.total, args.userId, e.kind,
          e.kind === "credit" ? e.creditId : null,
          e.kind === "subscription" ? e.subscriptionId : null,
          e.kind === "subscription" ? e.period : null
        ]
      );
    },

    /** Red de seguridad: devuelve lo gastado en auditorías fallidas cuya devolución se perdió a medias. */
    async refundPendingFailures(userId: string): Promise<number> {
      const rows = await query(
        `SELECT id FROM liberate_audit_jobs
          WHERE user_id = $1::uuid AND status = 'failed' AND entitlement IS NOT NULL AND entitlement_refunded = false LIMIT 20`,
        [userId]
      );
      let refunded = 0;
      for (const row of rows) if (await this.refundFailedJob(row.id)) refunded++;
      return refunded;
    },

    /** Se llama cuando una auditoría termina en "failed": se devuelve lo gastado, una sola vez. */
    async refundFailedJob(jobId: string): Promise<boolean> {
      const rows = await query(
        `UPDATE liberate_audit_jobs SET entitlement_refunded = true
          WHERE id = $1::uuid AND status = 'failed' AND entitlement IS NOT NULL AND entitlement_refunded = false
          RETURNING entitlement, credit_id, subscription_id, entitlement_period`,
        [jobId]
      );
      const job = rows[0];
      if (!job) return false;
      await this.giveBack(
        job.entitlement === "credit"
          ? { kind: "credit", creditId: job.credit_id }
          : { kind: "subscription", subscriptionId: job.subscription_id, period: iso(job.entitlement_period) }
      );
      return true;
    }
  };
}

export type BillingStore = ReturnType<typeof createBillingStore>;

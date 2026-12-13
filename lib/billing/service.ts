import { randomUUID } from "node:crypto";
import { AGENTS } from "../agents";
import { countResults } from "../audit/store";
import type { Reply } from "../audit/service";
import type { BillingConfig } from "./config";
import { MONTHLY_PRICE_EUR, SINGLE_PRICE_EUR } from "./config";
import { sendLoginEmail } from "./email";
import type { Account, BillingStore } from "./store";
import { createCheckoutSession, createPortalSession, verifyWebhookSignature, type Plan } from "./stripe";
import { SESSION_DAYS, hashToken, newToken } from "./tokens";
import { handleStripeEvent, type StripeEvent } from "./webhook";

export type Ctx = { cfg: BillingConfig; store: BillingStore; fetch: typeof fetch };
export type BillingReply = Reply & { cookie?: { value: string; maxAge: number } };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PER_EMAIL_PER_HOUR = 5;
const PER_IP_PER_HOUR = 20;
const GLOBAL_PER_HOUR = 1000;

/** Sin cobros (user null) no hay propietario que comprobar; con cobros, la auditoría debe ser del usuario. */
export const ownsJob = (user: Account | null, job: { user_id?: string | null } | null) =>
  user === null || (job !== null && job.user_id === user.id);

export async function authenticate(ctx: Ctx, sessionToken: string | undefined): Promise<Account | null> {
  return sessionToken ? ctx.store.getSession(hashToken(sessionToken)) : null;
}

export async function requestLogin(ctx: Ctx, rawEmail: unknown, ip: string | null = null): Promise<BillingReply> {
  const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";
  if (email.length > 254 || !EMAIL.test(email)) return { status: 400, body: { error: "Introduce un email válido." } };

  // Mismo mensaje exista o no la cuenta, y límites para no usar el correo como arma de spam.
  const message = "Si el email es correcto, recibirás un enlace de acceso en unos segundos.";
  const ipHash = ip ? hashToken(ip) : null;
  const tooMany =
    (await ctx.store.countLoginTokens(email, 60)) >= PER_EMAIL_PER_HOUR ||
    (ipHash !== null && (await ctx.store.countLoginTokensByIp(ipHash, 60)) >= PER_IP_PER_HOUR) ||
    (await ctx.store.countLoginTokens(null, 60)) >= GLOBAL_PER_HOUR;
  if (tooMany) return { status: 200, body: { ok: true, message } };

  const token = newToken();
  await ctx.store.createLoginToken(hashToken(token), email, ipHash);
  try {
    await sendLoginEmail(ctx.cfg, ctx.fetch, email, `${ctx.cfg.appUrl}/?token=${token}`);
  } catch {
    return { status: 502, body: { error: "No se pudo enviar el email. Inténtalo de nuevo en unos minutos." } };
  }
  return { status: 200, body: { ok: true, message } };
}

export async function verifyLogin(ctx: Ctx, token: unknown): Promise<BillingReply> {
  const email = typeof token === "string" && token.length < 200 ? await ctx.store.consumeLoginToken(hashToken(token)) : null;
  if (!email) return { status: 400, body: { error: "El enlace ha caducado o ya se usó. Pide uno nuevo." } };

  let user: Account;
  const session = newToken();
  try {
    user = await ctx.store.upsertUser(email);
    await ctx.store.createSession(hashToken(session), user.id);
  } catch (error) {
    await ctx.store.releaseLoginToken(hashToken(token as string)).catch(() => {});
    throw error;
  }
  return { status: 200, body: { ok: true, email: user.email }, cookie: { value: session, maxAge: SESSION_DAYS * 86400 } };
}

/** Dice a quién pertenece el enlace sin gastarlo, para que la página pida confirmación antes de entrar. */
export async function peekLogin(ctx: Ctx, token: unknown): Promise<BillingReply> {
  const email = typeof token === "string" && token.length < 200 ? await ctx.store.peekLoginToken(hashToken(token)) : null;
  return email
    ? { status: 200, body: { email } }
    : { status: 400, body: { error: "El enlace ha caducado o ya se usó. Pide uno nuevo." } };
}

export async function logout(ctx: Ctx, sessionToken: string | undefined): Promise<BillingReply> {
  if (sessionToken) await ctx.store.deleteSession(hashToken(sessionToken));
  return { status: 200, body: { ok: true }, cookie: { value: "", maxAge: 0 } };
}

export async function me(ctx: Ctx, user: Account | null): Promise<BillingReply> {
  const plans = { singleEur: SINGLE_PRICE_EUR, monthlyEur: MONTHLY_PRICE_EUR, monthlyLimit: ctx.cfg.monthlyLimit };
  if (!user) return { status: 200, body: { billingEnabled: true, user: null, plans } };

  await ctx.store.refundPendingFailures(user.id).catch(() => {});
  const summary = await ctx.store.summary(user.id, ctx.cfg.monthlyLimit);
  const sub = summary.subscription;
  const canStart = summary.credits > 0 || (!!sub && sub.used < sub.limit);
  return { status: 200, body: { billingEnabled: true, user: { email: user.email }, plans, canStart, ...summary } };
}

export async function startCheckout(ctx: Ctx, user: Account, plan: unknown): Promise<BillingReply> {
  if (plan !== "single" && plan !== "monthly") return { status: 400, body: { error: "Plan no válido." } };
  if (plan === "monthly" && (await ctx.store.summary(user.id, ctx.cfg.monthlyLimit)).subscription) {
    return { status: 409, body: { error: "Ya tienes una suscripción activa. Puedes gestionarla desde «Gestionar suscripción»." } };
  }
  try {
    const { url } = await createCheckoutSession(ctx.cfg, ctx.fetch, {
      plan: plan as Plan,
      user: { id: user.id, email: user.email, customerId: user.stripe_customer_id }
    });
    return { status: 200, body: { url } };
  } catch (error) {
    console.error("Stripe checkout:", String(error));
    return { status: 502, body: { error: "No se pudo iniciar el pago. Inténtalo de nuevo en unos minutos." } };
  }
}

export async function openPortal(ctx: Ctx, user: Account): Promise<BillingReply> {
  if (!user.stripe_customer_id) return { status: 400, body: { error: "Todavía no tienes pagos que gestionar." } };
  try {
    return { status: 200, body: await createPortalSession(ctx.cfg, ctx.fetch, user.stripe_customer_id) };
  } catch (error) {
    console.error("Stripe portal:", String(error));
    return { status: 502, body: { error: "No se pudo abrir el portal de suscripción." } };
  }
}

export async function stripeWebhook(ctx: Ctx, payload: string, signature: string | null): Promise<BillingReply> {
  if (!verifyWebhookSignature(payload, signature, ctx.cfg.webhookSecret)) {
    return { status: 400, body: { error: "Firma no válida." } };
  }
  let event: StripeEvent;
  try {
    event = JSON.parse(payload);
  } catch {
    return { status: 400, body: { error: "Cuerpo no válido." } };
  }
  // Si falla, Stripe recibe un 500 y reintenta el aviso durante días.
  const outcome = await handleStripeEvent(event, ctx.store, ctx.cfg);
  return { status: 200, body: { received: true, outcome } };
}

/** Crea una auditoría gastando una auditoría disponible del usuario. */
export async function createPaidAudit(ctx: Ctx, user: Account, url: string, model: string): Promise<Reply> {
  const id = randomUUID();
  await ctx.store.refundPendingFailures(user.id).catch(() => {});
  const granted = await ctx.store.consume(user.id, id, ctx.cfg.monthlyLimit);
  if (granted.status === "denied") {
    return granted.reason === "limit"
      ? { status: 402, body: { code: "LIMIT_REACHED", error: `Has llegado al límite de ${ctx.cfg.monthlyLimit} auditorías de este periodo. Se renueva con tu próxima cuota.` } }
      : { status: 402, body: { code: "PAYMENT_REQUIRED", error: "No tienes auditorías disponibles. Elige un plan para continuar." } };
  }
  try {
    await ctx.store.createJob({ id, url, model, total: AGENTS.length, userId: user.id, entitlement: granted.entitlement });
  } catch (error) {
    await ctx.store.giveBack(granted.entitlement).catch(() => {});
    throw error;
  }
  return { status: 201, body: { id, status: "queued", counts: countResults(AGENTS.length, []) } };
}

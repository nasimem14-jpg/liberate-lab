import { test, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { billingMode } from "../lib/billing/config";
import { authenticate, createPaidAudit, logout, me, ownsJob, requestLogin, startCheckout, stripeWebhook, verifyLogin, type Ctx } from "../lib/billing/service";
import { createBillingStore } from "../lib/billing/store";
import { hashToken } from "../lib/billing/tokens";
import { handleStripeEvent, type StripeEvent } from "../lib/billing/webhook";
import { createStore } from "../lib/audit/store";
import { runAudit } from "../lib/audit/service";
import { psql, query, url } from "./pg";
import { answer, env, noSleep } from "./helpers";


const skip = url ? false : "sin TEST_DATABASE_URL";
const audit = createStore(query);
const store = createBillingStore(query);

const cfgFor = (extra: Record<string, string> = {}) => {
  const mode = billingMode({ ...env, ...extra });
  return (mode as Extract<typeof mode, { mode: "on" }>).config;
};

function mockFetch() {
  const calls: { url: string; body: any }[] = [];
  const f = (async (u: unknown, init: any) => {
    calls.push({ url: String(u), body: init.body });
    return new Response(JSON.stringify({ id: "x", url: "https://checkout.stripe.com/c/1" }), { status: 200 });
  }) as typeof fetch;
  return { f, calls };
}

const ctxFor = (extra: Record<string, string> = {}) => {
  const { f, calls } = mockFetch();
  return { ctx: { cfg: cfgFor(extra), store, fetch: f } as Ctx, calls };
};

const newUser = () => store.upsertUser(`u${randomUUID()}@ejemplo.es`);
const now = () => Math.floor(Date.now() / 1000);
const PERIOD = 30 * 86400;

const checkout = (userId: string, over: Record<string, unknown> = {}, eventId = `evt_${randomUUID()}`): StripeEvent => ({
  id: eventId, type: "checkout.session.completed", created: now(),
  data: { object: { id: `cs_${randomUUID()}`, mode: "payment", payment_status: "paid", client_reference_id: userId, customer: `cus_${randomUUID()}`, payment_intent: `pi_${randomUUID()}`, metadata: { app: "liberate-lab", user_id: userId, plan: "single" }, ...over } }
});

const subEvent = (userId: string, id: string, over: Record<string, unknown> = {}, created = now(), type = "customer.subscription.updated"): StripeEvent => ({
  id: `evt_${randomUUID()}`, type, created,
  data: { object: { id, status: "active", customer: `cus_${randomUUID()}`, cancel_at_period_end: false, metadata: { app: "liberate-lab", user_id: userId }, items: { data: [{ price: { id: "price_monthly" }, current_period_start: 1_800_000_000, current_period_end: 1_800_000_000 + PERIOD }] }, ...over } }
});

const grant = async (userId: string, n = 1) => {
  for (let i = 0; i < n; i++) await store.grantCredit(userId, `cs_${randomUUID()}`, `pi_${randomUUID()}`);
};

// Una suscripción activa cuyo periodo contiene "ahora".
const activate = async (ctx: Ctx, userId: string, start = now() - 86400) => {
  const id = `sub_${randomUUID()}`;
  await handleStripeEvent(subEvent(userId, id, { items: { data: [{ price: { id: "price_monthly" }, current_period_start: start, current_period_end: start + PERIOD }] } }), store, ctx.cfg);
  return id;
};

before(async () => {
  if (skip) return;
  await psql(await readFile(new URL("../migrations/001_audit_jobs.sql", import.meta.url), "utf8"));
  await psql(await readFile(new URL("../migrations/002_billing.sql", import.meta.url), "utf8"));
});

test("la migración 002 se puede repetir y no toca las auditorías anteriores", { skip }, async () => {
  const id = randomUUID();
  await audit.createJob(id, "https://antigua.es/", "modelo", 50);
  await psql(await readFile(new URL("../migrations/002_billing.sql", import.meta.url), "utf8"));
  const job = await audit.getJob(id);
  assert.equal(job!.url, "https://antigua.es/");
  assert.equal(job!.agents_total, 50);
  assert.equal(job!.user_id, null);
});

test("enlace de acceso: normaliza el email, sirve una vez, caduca y crea sesión", { skip }, async () => {
  const { ctx, calls } = ctxFor();
  const email = `a${randomUUID()}@ejemplo.es`;
  assert.equal((await requestLogin(ctx, "no-es-un-email")).status, 400);

  assert.equal((await requestLogin(ctx, ` ${email.toUpperCase()} `)).status, 200);
  const sent = JSON.parse(calls[0].body);
  assert.deepEqual(sent.to, [email]);
  const token = /token=([\w-]+)/.exec(sent.text)![1];
  assert.ok(sent.text.includes("https://app.ejemplo.es/?token="));

  const ok = await verifyLogin(ctx, token);
  assert.equal(ok.status, 200);
  assert.equal((await authenticate(ctx, ok.cookie!.value))!.email, email);
  assert.equal((await verifyLogin(ctx, token)).status, 400, "el enlace solo sirve una vez");
  assert.equal(await authenticate(ctx, "inventado"), null);

  await requestLogin(ctx, email);
  const second = /token=([\w-]+)/.exec(JSON.parse(calls[1].body).text)![1];
  await psql(`UPDATE liberate_login_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = '${hashToken(second)}'`);
  assert.equal((await verifyLogin(ctx, second)).status, 400, "caducado");

  await logout(ctx, ok.cookie!.value);
  assert.equal(await authenticate(ctx, ok.cookie!.value), null);
  const stored = await query("SELECT token_hash FROM liberate_sessions WHERE token_hash = $1", [ok.cookie!.value]);
  assert.equal(stored.length, 0, "en la base solo se guarda el hash");
});

test("limita los enlaces por email y no revela si la cuenta existe", { skip }, async () => {
  const { ctx, calls } = ctxFor();
  const email = `l${randomUUID()}@ejemplo.es`;
  const replies: Awaited<ReturnType<typeof requestLogin>>[] = [];
  for (let i = 0; i < 7; i++) replies.push(await requestLogin(ctx, email));
  assert.equal(calls.length, 5);
  assert.ok(replies.every(r => r.status === 200 && r.body.message === replies[0].body.message));
});

test("el webhook exige una firma válida", { skip }, async () => {
  const { ctx } = ctxFor();
  const user = await newUser();
  const payload = JSON.stringify(checkout(user.id));
  const t = now();
  const good = `t=${t},v1=${createHmac("sha256", "whsec_test").update(`${t}.${payload}`).digest("hex")}`;
  assert.equal((await stripeWebhook(ctx, payload, "t=1,v1=00")).status, 400);
  assert.equal((await stripeWebhook(ctx, payload, null)).status, 400);
  const ok = await stripeWebhook(ctx, payload, good);
  assert.equal(ok.status, 200);
  assert.equal((await store.summary(user.id, 50)).credits, 1);
});

test("un pago crea un solo crédito aunque Stripe repita el aviso", { skip }, async () => {
  const { ctx } = ctxFor();
  const user = await newUser();
  const event = checkout(user.id);
  assert.equal(await handleStripeEvent(event, store, ctx.cfg), "handled");
  assert.equal(await handleStripeEvent(event, store, ctx.cfg), "duplicate");
  // El mismo pago notificado con otro tipo de evento tampoco duplica.
  const again = { ...event, id: `evt_${randomUUID()}`, type: "checkout.session.async_payment_succeeded" };
  await handleStripeEvent(again, store, ctx.cfg);
  const summary = await store.summary(user.id, 50);
  assert.equal(summary.credits, 1);
  assert.equal(summary.canPortal, true);
});

test("ignora pagos ajenos y no concede crédito si el pago no se ha completado", { skip }, async () => {
  const { ctx } = ctxFor();
  const user = await newUser();
  assert.equal(await handleStripeEvent(checkout(user.id, { metadata: { plan: "single" } }), store, ctx.cfg), "ignored");
  await handleStripeEvent(checkout(user.id, { payment_status: "unpaid" }), store, ctx.cfg);
  assert.equal((await store.summary(user.id, 50)).credits, 0);
  await handleStripeEvent(checkout(user.id, { payment_status: "no_payment_required" }), store, ctx.cfg); // código del 100 %
  assert.equal((await store.summary(user.id, 50)).credits, 1);
  await assert.rejects(handleStripeEvent(checkout(randomUUID(), { customer: "cus_nadie" }), store, ctx.cfg), /desconocido/);
});

test("un reembolso retira el crédito solo si no se ha usado", { skip }, async () => {
  const { ctx } = ctxFor();
  const user = await newUser();
  const first = checkout(user.id), second = checkout(user.id);
  await handleStripeEvent(first, store, ctx.cfg);
  await handleStripeEvent(second, store, ctx.cfg);
  const refund = (e: StripeEvent) => ({ id: `evt_${randomUUID()}`, type: "charge.refunded", created: now(), data: { object: { refunded: true, payment_intent: e.data.object.payment_intent } } });

  await handleStripeEvent(refund(first), store, ctx.cfg);
  assert.equal((await store.summary(user.id, 50)).credits, 1);

  const used = await store.consume(user.id, randomUUID(), 50);
  assert.equal(used.status, "granted");
  await handleStripeEvent(refund(second), store, ctx.cfg);
  assert.equal((await store.summary(user.id, 50)).credits, 0, "la auditoría ya gastada no se recupera");
  const partial = { id: `evt_${randomUUID()}`, type: "charge.refunded", created: now(), data: { object: { refunded: false, payment_intent: "pi_x" } } };
  assert.equal(await handleStripeEvent(partial, store, ctx.cfg), "ignored");
});

test("suscripciones: ignora las ajenas, ordena eventos y reinicia el contador por periodo", { skip }, async () => {
  const { ctx } = ctxFor();
  const user = await newUser();
  const foreign = subEvent(user.id, `sub_${randomUUID()}`, { metadata: {}, items: { data: [{ price: { id: "price_otro" }, current_period_start: 1, current_period_end: 2 }] } });
  assert.equal(await handleStripeEvent(foreign, store, ctx.cfg), "ignored");

  const id = `sub_${randomUUID()}`;
  const start = now() - 86400;
  const period = { items: { data: [{ price: { id: "price_monthly" }, current_period_start: start, current_period_end: start + PERIOD }] } };
  await handleStripeEvent(subEvent(user.id, id, period, 1000, "customer.subscription.created"), store, ctx.cfg);
  assert.equal((await store.summary(user.id, 50)).subscription?.status, "active");

  // Llega tarde un aviso viejo de cancelación: no debe pisar el estado nuevo.
  await handleStripeEvent(subEvent(user.id, id, { ...period, status: "canceled" }, 500, "customer.subscription.deleted"), store, ctx.cfg);
  assert.equal((await store.summary(user.id, 50)).subscription?.status, "active");

  await store.consume(user.id, randomUUID(), 50);
  await store.consume(user.id, randomUUID(), 50);
  assert.equal((await store.summary(user.id, 50)).subscription?.used, 2);

  // Misma suscripción con forma antigua de la API (periodo en la raíz) y nuevo periodo.
  const next = { current_period_start: start + PERIOD, current_period_end: start + 2 * PERIOD, items: { data: [{ price: { id: "price_monthly" } }] } };
  await handleStripeEvent(subEvent(user.id, id, next, 2000), store, ctx.cfg);
  assert.equal((await store.summary(user.id, 50)).subscription?.used, 0, "periodo nuevo, contador a cero");

  await handleStripeEvent(subEvent(user.id, id, { ...next, status: "canceled" }, 3000, "customer.subscription.deleted"), store, ctx.cfg);
  assert.equal((await store.summary(user.id, 50)).subscription, null);
  await assert.rejects(handleStripeEvent(subEvent(randomUUID(), `sub_${randomUUID()}`, { customer: "cus_nadie" }), store, ctx.cfg), /desconocido/);
});

test("sin auditorías disponibles pide pagar; con crédito, solo una de varias peticiones simultáneas pasa", { skip }, async () => {
  const { ctx } = ctxFor();
  const user = await newUser();
  const none = await createPaidAudit(ctx, user, "https://ejemplo.es/", "modelo");
  assert.equal(none.status, 402);
  assert.equal(none.body.code, "PAYMENT_REQUIRED");

  await grant(user.id, 1);
  const results = await Promise.all(Array.from({ length: 6 }, () => createPaidAudit(ctx, user, "https://ejemplo.es/", "modelo")));
  assert.equal(results.filter(r => r.status === 201).length, 1);
  assert.equal(results.filter(r => r.status === 402).length, 5);
  const created = results.find(r => r.status === 201)!;
  const job = await audit.getJob(created.body.id as string);
  assert.equal(job!.user_id, user.id);
  assert.equal((created.body.counts as any).total, 100);
});

test("el plan mensual respeta el tope incluso con peticiones simultáneas y luego usa los créditos", { skip }, async () => {
  const { ctx } = ctxFor({ MONTHLY_AUDIT_LIMIT: "3" });
  const user = await newUser();
  await activate(ctx, user.id);
  const results = await Promise.all(Array.from({ length: 7 }, () => createPaidAudit(ctx, user, "https://ejemplo.es/", "modelo")));
  assert.equal(results.filter(r => r.status === 201).length, 3);
  const blocked = results.filter(r => r.status === 402);
  assert.equal(blocked.length, 4);
  assert.ok(blocked.every(r => r.body.code === "LIMIT_REACHED"));

  const me1 = await me(ctx, user);
  assert.equal((me1.body as any).subscription.used, 3);
  assert.equal((me1.body as any).canStart, false);

  await grant(user.id, 1);
  assert.equal((await createPaidAudit(ctx, user, "https://ejemplo.es/", "modelo")).status, 201, "al agotar el tope se gasta un crédito");
  assert.equal((await store.summary(user.id, 3)).credits, 0);
});

test("una suscripción vencida o en impago no da acceso", { skip }, async () => {
  const { ctx } = ctxFor();
  const late = await newUser();
  await activate(ctx, late.id, now() - 40 * 86400); // periodo terminado hace más de 3 días y sin renovar
  assert.equal((await createPaidAudit(ctx, late, "https://ejemplo.es/", "modelo")).status, 402);

  const unpaid = await newUser();
  await handleStripeEvent(subEvent(unpaid.id, `sub_${randomUUID()}`, { status: "past_due", items: { data: [{ price: { id: "price_monthly" }, current_period_start: now() - 86400, current_period_end: now() + 86400 }] } }), store, ctx.cfg);
  assert.equal((await createPaidAudit(ctx, unpaid, "https://ejemplo.es/", "modelo")).status, 402);
});

test("si la web no se puede analizar se devuelve la auditoría, una sola vez", { skip }, async () => {
  const { ctx } = ctxFor();
  const user = await newUser();
  await grant(user.id, 1);
  const created = await createPaidAudit(ctx, user, "https://caida.es/", "modelo");
  const id = created.body.id as string;
  assert.equal((await store.summary(user.id, 50)).credits, 0);

  const deps = { store: audit, crawl: async () => { throw new Error("no responde"); }, complete: () => async () => answer, sleep: noSleep, onFailed: async (jobId: string) => void (await store.refundFailedJob(jobId)) };
  const reply = await runAudit(id, deps);
  assert.equal(reply.body.status, "failed");
  assert.equal((await store.summary(user.id, 50)).credits, 1, "el crédito vuelve");
  assert.equal(await store.refundFailedJob(id), false);
  assert.equal((await store.summary(user.id, 50)).credits, 1, "no se devuelve dos veces");

  // Suscripción: devuelve la auditoría solo si el periodo sigue siendo el mismo.
  const sub = await newUser();
  const subId = await activate(ctx, sub.id);
  const job = (await createPaidAudit(ctx, sub, "https://caida.es/", "modelo")).body.id as string;
  assert.equal((await store.summary(sub.id, 50)).subscription?.used, 1);
  await runAudit(job, deps);
  assert.equal((await store.summary(sub.id, 50)).subscription?.used, 0);

  const other = (await createPaidAudit(ctx, sub, "https://caida.es/", "modelo")).body.id as string;
  const nextStart = now() + 86400;
  await handleStripeEvent(subEvent(sub.id, subId, { items: { data: [{ price: { id: "price_monthly" }, current_period_start: nextStart, current_period_end: nextStart + PERIOD }] } }, now() + 5), store, ctx.cfg);
  assert.equal((await store.summary(sub.id, 50)).subscription?.used, 0, "periodo nuevo: contador a cero");
  await store.consume(sub.id, randomUUID(), 50);
  await runAudit(other, deps); // el fallo es del periodo anterior
  assert.equal((await store.summary(sub.id, 50)).subscription?.used, 1, "no se descuenta de un periodo que no es el suyo");
});

test("cada auditoría solo la ve su propietario", { skip }, async () => {
  const { ctx } = ctxFor();
  const owner = await newUser(), stranger = await newUser();
  await grant(owner.id, 1);
  const id = (await createPaidAudit(ctx, owner, "https://ejemplo.es/", "modelo")).body.id as string;
  const job = await audit.getJob(id);
  assert.equal(ownsJob(owner, job), true);
  assert.equal(ownsJob(stranger, job), false);
  assert.equal(ownsJob(stranger, null), false);
  assert.equal(ownsJob(null, job), true, "con los cobros apagados nada cambia");
});

test("iniciar el pago evita una segunda suscripción", { skip }, async () => {
  const { ctx, calls } = ctxFor();
  const user = await newUser();
  assert.equal((await startCheckout(ctx, user, "monthly")).status, 200);
  assert.equal((await startCheckout(ctx, user, "oro")).status, 400);
  await activate(ctx, user.id);
  const before = calls.length;
  assert.equal((await startCheckout(ctx, user, "monthly")).status, 409);
  assert.equal(calls.length, before);
});

test("un reembolso que llega antes que el pago no deja un crédito gratis", { skip }, async () => {
  const { ctx } = ctxFor();
  const user = await newUser();
  const paid = checkout(user.id);
  const refund = { id: `evt_${randomUUID()}`, type: "charge.refunded", created: now(), data: { object: { refunded: true, payment_intent: paid.data.object.payment_intent } } };
  await handleStripeEvent(refund, store, ctx.cfg);      // el reembolso se procesa primero
  await handleStripeEvent(paid, store, ctx.cfg);        // y el aviso del pago llega después (reintento)
  assert.equal((await store.summary(user.id, 50)).credits, 0);
});

test("un crédito reembolsado después de usarse no vuelve aunque la auditoría falle", { skip }, async () => {
  const { ctx } = ctxFor();
  const user = await newUser();
  const paid = checkout(user.id);
  await handleStripeEvent(paid, store, ctx.cfg);
  const id = (await createPaidAudit(ctx, user, "https://caida.es/", "modelo")).body.id as string;
  await handleStripeEvent({ id: `evt_${randomUUID()}`, type: "charge.refunded", created: now(), data: { object: { refunded: true, payment_intent: paid.data.object.payment_intent } } }, store, ctx.cfg);
  await psql(`UPDATE liberate_audit_jobs SET status = 'failed' WHERE id = '${id}'`);
  await store.refundFailedJob(id);
  assert.equal((await store.summary(user.id, 50)).credits, 0);
});

test("eventos de suscripción del mismo segundo: una cancelación no se revierte", { skip }, async () => {
  const { ctx } = ctxFor();
  const user = await newUser();
  const id = `sub_${randomUUID()}`;
  const t = now();
  await handleStripeEvent(subEvent(user.id, id, { status: "canceled", items: { data: [{ price: { id: "price_monthly" }, current_period_start: t - 86400, current_period_end: t + PERIOD }] } }, t, "customer.subscription.deleted"), store, ctx.cfg);
  await handleStripeEvent(subEvent(user.id, id, { status: "active", items: { data: [{ price: { id: "price_monthly" }, current_period_start: t - 86400, current_period_end: t + PERIOD }] } }, t), store, ctx.cfg);
  assert.equal((await store.summary(user.id, 50)).subscription, null);
});

test("si se pierde la devolución de una auditoría fallida, se recupera sola", { skip }, async () => {
  const { ctx } = ctxFor();
  const user = await newUser();
  await grant(user.id, 1);
  const id = (await createPaidAudit(ctx, user, "https://caida.es/", "modelo")).body.id as string;
  await psql(`UPDATE liberate_audit_jobs SET status = 'failed' WHERE id = '${id}'`); // el proceso murió antes de devolver
  const reply = await me(ctx, user);
  assert.equal((reply.body as any).credits, 1);
  assert.equal((reply.body as any).canStart, true);
});

test("suscripciones ajenas sin asignar se ignoran; las de la app con usuario desconocido se reintentan", { skip }, async () => {
  const { ctx } = ctxFor();
  const untagged = subEvent(randomUUID(), `sub_${randomUUID()}`, { metadata: {}, customer: "cus_nadie" });
  assert.equal(await handleStripeEvent(untagged, store, ctx.cfg), "ignored");
  await assert.rejects(handleStripeEvent(subEvent(randomUUID(), `sub_${randomUUID()}`, { customer: "cus_nadie" }), store, ctx.cfg), /desconocido/);
});

test("comprobar un enlace no lo gasta, y los límites por IP funcionan", { skip }, async () => {
  const { ctx, calls } = ctxFor();
  const { peekLogin } = await import("../lib/billing/service");
  const email = `p${randomUUID()}@ejemplo.es`;
  await requestLogin(ctx, email, "203.0.113.7");
  const token = /token=([\w-]+)/.exec(JSON.parse(calls[0].body).text)![1];
  assert.equal((await peekLogin(ctx, token)).body.email, email);
  assert.equal((await peekLogin(ctx, token)).status, 200, "sigue disponible");
  assert.equal((await verifyLogin(ctx, token)).status, 200);
  assert.equal((await peekLogin(ctx, token)).status, 400, "ya gastado");

  const ip = `198.51.100.${Math.floor(Math.random() * 200)}`;
  const before = calls.length;
  for (let i = 0; i < 25; i++) await requestLogin(ctx, `x${i}${randomUUID()}@ejemplo.es`, ip);
  assert.equal(calls.length - before, 20, "máximo 20 enlaces por hora y por IP");
});

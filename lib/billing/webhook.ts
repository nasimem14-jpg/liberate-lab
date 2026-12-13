import type { BillingConfig } from "./config";
import type { BillingStore } from "./store";
import { APP_TAG } from "./stripe";

export type StripeEvent = { id: string; type: string; created: number; data: { object: any } };
export type Outcome = "handled" | "ignored" | "duplicate";

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

/** Con la etiqueta de la app, un usuario desconocido lanza un error (Stripe reintenta); sin ella, se ignora. */
async function resolveUser(store: BillingStore, userId: unknown, customerId: unknown, ours: boolean) {
  const byId = typeof userId === "string" ? await store.getUser(userId) : null;
  if (byId) return byId;
  const byCustomer = typeof customerId === "string" ? await store.findUserByCustomer(customerId) : null;
  if (byCustomer) return byCustomer;
  if (ours) throw new Error("Pago de un usuario desconocido.");
  return null;
}

async function onCheckout(session: any, store: BillingStore): Promise<Outcome> {
  if (session?.metadata?.app !== APP_TAG) return "ignored";
  const user = (await resolveUser(store, session.metadata.user_id ?? session.client_reference_id, session.customer, true))!;
  if (typeof session.customer === "string") await store.setCustomer(user.id, session.customer);

  // "no_payment_required" ocurre con un código de descuento del 100 %.
  const settled = session.payment_status === "paid" || session.payment_status === "no_payment_required";
  if (session.mode === "payment" && session.metadata.plan === "single" && settled) {
    await store.grantCredit(user.id, String(session.id), typeof session.payment_intent === "string" ? session.payment_intent : null);
  }
  return "handled";
}

async function onSubscription(sub: any, created: number, store: BillingStore, config: BillingConfig): Promise<Outcome> {
  const tagged = sub?.metadata?.app === APP_TAG;
  if (!tagged && !sub?.items?.data?.some((item: any) => item?.price?.id === config.priceMonthly)) return "ignored";

  // Una suscripción creada fuera de la app (Panel de Stripe, enlace de pago) no se puede asignar: se ignora.
  const user = await resolveUser(store, sub.metadata?.user_id, sub.customer, tagged);
  if (!user) return "ignored";
  // Según la versión de la API de Stripe, el periodo viene en la suscripción o en su primer elemento.
  const item = sub.items?.data?.[0];
  const start = sub.current_period_start ?? item?.current_period_start;
  const end = sub.current_period_end ?? item?.current_period_end;
  if (typeof start !== "number" || typeof end !== "number") throw new Error("La suscripción no indica su periodo.");

  if (typeof sub.customer === "string") await store.setCustomer(user.id, sub.customer);
  await store.upsertSubscription({
    id: String(sub.id),
    userId: user.id,
    customerId: typeof sub.customer === "string" ? sub.customer : null,
    status: String(sub.status),
    periodStart: iso(start),
    periodEnd: iso(end),
    cancelAtPeriodEnd: !!sub.cancel_at_period_end,
    eventCreated: created
  });
  return "handled";
}

async function dispatch(event: StripeEvent, store: BillingStore, config: BillingConfig): Promise<Outcome> {
  const object = event.data?.object;
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return onCheckout(object, store);
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      return onSubscription(object, event.created, store, config);
    case "charge.refunded":
      if (object?.refunded !== true || typeof object.payment_intent !== "string") return "ignored";
      await store.revokeCredit(object.payment_intent);
      return "handled";
    case "charge.dispute.created":
      if (typeof object?.payment_intent !== "string") return "ignored";
      await store.revokeCredit(object.payment_intent);
      return "handled";
    default:
      return "ignored";
  }
}

/** Cada manejador es idempotente: procesar un aviso dos veces deja el mismo resultado. */
export async function handleStripeEvent(event: StripeEvent, store: BillingStore, config: BillingConfig): Promise<Outcome> {
  if (await store.eventSeen(event.id)) return "duplicate";
  const outcome = await dispatch(event, store, config);
  await store.markEvent(event.id, event.type);
  return outcome;
}

import { createHmac, timingSafeEqual } from "node:crypto";
import type { BillingConfig } from "./config";

export const APP_TAG = "liberate-lab";
export type Plan = "single" | "monthly";

// Texto previo al pago. Revísalo con tu gestor o asesor legal antes de activar los cobros.
export const WITHDRAWAL_NOTICE =
  "Al pagar solicitas que el servicio digital empiece de inmediato y reconoces que, una vez prestado por completo, perderás el derecho de desistimiento.";

export class StripeError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Formato que usa la API de Stripe: claves anidadas como a[b][c]=1 y listas como a[0]=1. */
export function encodeForm(data: Record<string, unknown>): string {
  const pairs: string[] = [];
  const add = (key: string, value: unknown) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) value.forEach((item, index) => add(`${key}[${index}]`, item));
    else if (typeof value === "object") Object.entries(value).forEach(([k, v]) => add(`${key}[${k}]`, v));
    else pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  };
  Object.entries(data).forEach(([key, value]) => add(key, value));
  return pairs.join("&");
}

async function post(config: BillingConfig, f: typeof fetch, path: string, params: Record<string, unknown>) {
  const response = await f(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.stripeKey}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: encodeForm(params),
    signal: AbortSignal.timeout(15000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new StripeError(String(data?.error?.message || `Stripe respondió HTTP ${response.status}`).slice(0, 300), response.status);
  }
  return data;
}

export async function createCheckoutSession(
  config: BillingConfig,
  f: typeof fetch,
  args: { plan: Plan; user: { id: string; email: string; customerId: string | null } }
): Promise<{ url: string }> {
  const { plan, user } = args;
  const monthly = plan === "monthly";
  const tag = { app: APP_TAG, user_id: user.id };

  const params: Record<string, unknown> = {
    mode: monthly ? "subscription" : "payment",
    line_items: [{ price: monthly ? config.priceMonthly : config.priceSingle, quantity: 1 }],
    success_url: `${config.appUrl}/?pago=ok`,
    cancel_url: `${config.appUrl}/?pago=cancelado`,
    client_reference_id: user.id,
    // Los códigos de descuento se crean en Stripe (cupón + código promocional) y se escriben en la pantalla de pago.
    allow_promotion_codes: true,
    locale: "es",
    metadata: { ...tag, plan },
    custom_text: { submit: { message: WITHDRAWAL_NOTICE } }
  };

  if (user.customerId) params.customer = user.customerId;
  else {
    params.customer_email = user.email;
    if (!monthly) params.customer_creation = "always";
  }
  if (monthly) params.subscription_data = { metadata: tag };
  else params.payment_intent_data = { metadata: tag, description: "Liberate Lab · auditoría única" };

  if (config.automaticTax) {
    params.automatic_tax = { enabled: true };
    params.tax_id_collection = { enabled: true };
    params.billing_address_collection = "required";
    if (user.customerId) params.customer_update = { address: "auto", name: "auto" };
  }
  if (config.requireTerms) params.consent_collection = { terms_of_service: "required" };

  const session = await post(config, f, "checkout/sessions", params);
  if (typeof session?.url !== "string") throw new StripeError("Stripe no devolvió la dirección de pago.", 502);
  return { url: session.url };
}

export async function createPortalSession(config: BillingConfig, f: typeof fetch, customerId: string): Promise<{ url: string }> {
  const session = await post(config, f, "billing_portal/sessions", { customer: customerId, return_url: config.appUrl });
  if (typeof session?.url !== "string") throw new StripeError("Stripe no devolvió la dirección del portal.", 502);
  return { url: session.url };
}

/** Comprueba que el aviso lo firma Stripe: HMAC-SHA256 de "marca.cuerpo" y marca reciente. */
export function verifyWebhookSignature(
  payload: string,
  header: string | null | undefined,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = 300
): boolean {
  if (!header) return false;
  const parts = header.split(",").map(part => part.trim().split("="));
  const timestamp = parts.find(([key]) => key === "t")?.[1];
  const signatures = parts.filter(([key]) => key === "v1").map(([, value]) => value);
  if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > toleranceSeconds) return false;

  const expected = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest();
  return signatures.some(
    signature => /^[0-9a-f]{64}$/.test(signature) && timingSafeEqual(Buffer.from(signature, "hex"), expected)
  );
}

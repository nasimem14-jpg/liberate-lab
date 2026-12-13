import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { billingMode } from "../lib/billing/config";
import { env } from "./helpers";
import { StripeError, createCheckoutSession, createPortalSession, encodeForm, verifyWebhookSignature } from "../lib/billing/stripe";

const config = (extra: Record<string, string> = {}) => {
  const mode = billingMode({ ...env, ...extra });
  assert.equal(mode.mode, "on");
  return (mode as Extract<typeof mode, { mode: "on" }>).config;
};

function capture(response: unknown = { id: "cs_1", url: "https://checkout.stripe.com/c/pay/cs_1" }, status = 200) {
  const calls: { url: string; headers: Record<string, string>; params: URLSearchParams }[] = [];
  const f = (async (url: unknown, init: any) => {
    calls.push({ url: String(url), headers: init.headers, params: new URLSearchParams(init.body) });
    return new Response(JSON.stringify(response), { status });
  }) as typeof fetch;
  return { f, calls };
}

test("sin BILLING_ENABLED los cobros están apagados; activados pero incompletos, falla cerrado", () => {
  assert.equal(billingMode({}).mode, "off");
  assert.equal(billingMode({ ...env, BILLING_ENABLED: "false" }).mode, "off");
  const bad = billingMode({ ...env, STRIPE_SECRET_KEY: "", RESEND_API_KEY: undefined });
  assert.equal(bad.mode, "misconfigured");
  assert.deepEqual((bad as any).missing, ["STRIPE_SECRET_KEY", "RESEND_API_KEY"]);
  assert.equal(billingMode({ ...env, APP_URL: "http://app.ejemplo.es" }).mode, "misconfigured");
  assert.equal(config().appUrl, "https://app.ejemplo.es");
  assert.equal(config().monthlyLimit, 50);
  assert.equal(config({ MONTHLY_AUDIT_LIMIT: "30" }).monthlyLimit, 30);
});

test("codifica formularios anidados como espera Stripe", () => {
  const params = new URLSearchParams(encodeForm({ a: 1, b: { c: "x y", d: [true, "z"] }, omitido: undefined, nulo: null }));
  assert.equal(params.get("a"), "1");
  assert.equal(params.get("b[c]"), "x y");
  assert.equal(params.get("b[d][0]"), "true");
  assert.equal(params.get("b[d][1]"), "z");
  assert.equal(params.has("omitido") || params.has("nulo"), false);
});

const sign = (payload: string, t: number, secret = "whsec_test") => `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex")}`;

test("verifica la firma del webhook y rechaza lo demás", () => {
  const body = '{"id":"evt_1"}';
  const now = 1_800_000_000;
  assert.equal(verifyWebhookSignature(body, sign(body, now), "whsec_test", now), true);
  assert.equal(verifyWebhookSignature(body + " ", sign(body, now), "whsec_test", now), false, "cuerpo alterado");
  assert.equal(verifyWebhookSignature(body, sign(body, now, "otra"), "whsec_test", now), false, "secreto distinto");
  assert.equal(verifyWebhookSignature(body, sign(body, now - 301), "whsec_test", now), false, "demasiado antigua");
  assert.equal(verifyWebhookSignature(body, `t=${now},v1=zz`, "whsec_test", now), false);
  assert.equal(verifyWebhookSignature(body, null, "whsec_test", now), false);
  assert.equal(verifyWebhookSignature(body, `${sign(body, now)},v1=${"0".repeat(64)}`, "whsec_test", now), true, "acepta varias firmas");
});

test("el pago único crea un cliente y activa códigos de descuento", async () => {
  const { f, calls } = capture();
  const result = await createCheckoutSession(config(), f, { plan: "single", user: { id: "u1", email: "a@b.es", customerId: null } });
  assert.equal(result.url, "https://checkout.stripe.com/c/pay/cs_1");
  const p = calls[0].params;
  assert.equal(calls[0].url, "https://api.stripe.com/v1/checkout/sessions");
  assert.equal(calls[0].headers.Authorization, "Bearer sk_test_x");
  assert.equal(p.get("mode"), "payment");
  assert.equal(p.get("line_items[0][price]"), "price_single");
  assert.equal(p.get("allow_promotion_codes"), "true");
  assert.equal(p.get("customer_creation"), "always");
  assert.equal(p.get("customer_email"), "a@b.es");
  assert.equal(p.get("client_reference_id"), "u1");
  assert.equal(p.get("metadata[plan]"), "single");
  assert.equal(p.get("payment_intent_data[metadata][user_id]"), "u1");
  assert.equal(p.get("success_url"), "https://app.ejemplo.es/?pago=ok");
  assert.ok(p.get("custom_text[submit][message]"));
  assert.equal(p.has("automatic_tax[enabled]"), false);
});

test("la suscripción reutiliza el cliente y los impuestos son opcionales", async () => {
  const { f, calls } = capture();
  await createCheckoutSession(config({ STRIPE_AUTOMATIC_TAX: "true", STRIPE_REQUIRE_TERMS: "true" }), f, {
    plan: "monthly",
    user: { id: "u1", email: "a@b.es", customerId: "cus_9" }
  });
  const p = calls[0].params;
  assert.equal(p.get("mode"), "subscription");
  assert.equal(p.get("line_items[0][price]"), "price_monthly");
  assert.equal(p.get("customer"), "cus_9");
  assert.equal(p.has("customer_email"), false);
  assert.equal(p.get("subscription_data[metadata][app]"), "liberate-lab");
  assert.equal(p.get("automatic_tax[enabled]"), "true");
  assert.equal(p.get("customer_update[address]"), "auto");
  assert.equal(p.get("consent_collection[terms_of_service]"), "required");
});

test("los errores de Stripe llegan como StripeError", async () => {
  const { f } = capture({ error: { message: "No such price" } }, 400);
  await assert.rejects(
    createCheckoutSession(config(), f, { plan: "single", user: { id: "u1", email: "a@b.es", customerId: null } }),
    (e: unknown) => e instanceof StripeError && e.status === 400 && /No such price/.test(e.message)
  );
  const { f: portal, calls } = capture({ url: "https://billing.stripe.com/p/1" });
  assert.equal((await createPortalSession(config(), portal, "cus_1")).url, "https://billing.stripe.com/p/1");
  assert.equal(calls[0].params.get("return_url"), "https://app.ejemplo.es");
});

export const SINGLE_PRICE_EUR = 1;
export const MONTHLY_PRICE_EUR = 15;
export const DEFAULT_MONTHLY_LIMIT = 50;

export type BillingConfig = {
  appUrl: string;
  stripeKey: string;
  webhookSecret: string;
  priceSingle: string;
  priceMonthly: string;
  resendKey: string;
  emailFrom: string;
  monthlyLimit: number;
  automaticTax: boolean;
  requireTerms: boolean;
};

export type BillingMode =
  | { mode: "off" }
  | { mode: "misconfigured"; missing: string[] }
  | { mode: "on"; config: BillingConfig };

type Env = Record<string, string | undefined>;

const REQUIRED = [
  "DATABASE_URL",
  "APP_URL",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_PRICE_SINGLE",
  "STRIPE_PRICE_MONTHLY",
  "RESEND_API_KEY",
  "EMAIL_FROM"
] as const;

/**
 * Los cobros solo se activan con BILLING_ENABLED=true. Si está activado pero falta algo,
 * el resultado es "misconfigured" y la app NO da auditorías gratis: falla cerrada.
 */
export function billingMode(env: Env = process.env): BillingMode {
  if (env.BILLING_ENABLED !== "true") return { mode: "off" };

  const missing: string[] = REQUIRED.filter(key => !env[key]?.trim());
  const appUrl = (env.APP_URL || "").trim().replace(/\/+$/, "");
  if (appUrl && !/^(https:\/\/[^/\s]+|http:\/\/localhost(:\d+)?)$/.test(appUrl)) {
    missing.push("APP_URL (debe ser un origen https sin ruta)");
  }
  if (missing.length) return { mode: "misconfigured", missing };

  const limit = Number.parseInt(env.MONTHLY_AUDIT_LIMIT || "", 10);
  return {
    mode: "on",
    config: {
      appUrl,
      stripeKey: env.STRIPE_SECRET_KEY!.trim(),
      webhookSecret: env.STRIPE_WEBHOOK_SECRET!.trim(),
      priceSingle: env.STRIPE_PRICE_SINGLE!.trim(),
      priceMonthly: env.STRIPE_PRICE_MONTHLY!.trim(),
      resendKey: env.RESEND_API_KEY!.trim(),
      emailFrom: env.EMAIL_FROM!.trim(),
      monthlyLimit: limit > 0 ? limit : DEFAULT_MONTHLY_LIMIT,
      automaticTax: env.STRIPE_AUTOMATIC_TAX === "true",
      requireTerms: env.STRIPE_REQUIRE_TERMS === "true"
    }
  };
}

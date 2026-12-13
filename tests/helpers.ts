import type { PageEvidence } from "../lib/audit/crawl";

export const evidence: PageEvidence[] = [{
  url: "https://ejemplo.es/", status: 200, title: "Ejemplo de portada", description: "",
  headings: [], links: [], images: [], forms: [], buttons: [],
  text: "Bienvenido a nuestro servicio de ejemplo",
  signals: { hasViewport: true, hasLang: true, hasCanonical: false, hasPrivacyText: false, hasContactText: false, hasPricingText: false }
}];

export const answer = JSON.stringify({ summary: "Resumen", score: 80, findings: [] });

export const noSleep = async () => {};

// Entorno completo de cobros para las pruebas.
export const env = {
  BILLING_ENABLED: "true",
  DATABASE_URL: "postgresql://x",
  APP_URL: "https://app.ejemplo.es/",
  STRIPE_SECRET_KEY: "sk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_test",
  STRIPE_PRICE_SINGLE: "price_single",
  STRIPE_PRICE_MONTHLY: "price_monthly",
  RESEND_API_KEY: "re_x",
  EMAIL_FROM: "Liberate Lab <hola@ejemplo.es>"
};

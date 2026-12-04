import type { PageEvidence } from "../lib/audit/crawl";

export const evidence: PageEvidence[] = [{
  url: "https://ejemplo.es/", status: 200, title: "Ejemplo de portada", description: "",
  headings: [], links: [], images: [], forms: [], buttons: [],
  text: "Bienvenido a nuestro servicio de ejemplo",
  signals: { hasViewport: true, hasLang: true, hasCanonical: false, hasPrivacyText: false, hasContactText: false, hasPricingText: false }
}];

export const answer = JSON.stringify({ summary: "Resumen", score: 80, findings: [] });

export const noSleep = async () => {};

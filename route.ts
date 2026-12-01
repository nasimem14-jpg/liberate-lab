import { NextRequest, NextResponse } from "next/server";
import { AGENTS } from "@/lib/agents";

export const runtime = "nodejs";
export const maxDuration = 300;

type Finding = { severity: "critical" | "high" | "medium" | "low" | "info"; title: string; detail: string; recommendation: string };
type AgentResult = { id: number; name: string; status: "completed" | "error"; summary: string; score: number | null; findings: Finding[]; error?: string };

function isPublicHostname(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (["localhost", "0.0.0.0", "::1", "::"].includes(host) || host.endsWith(".localhost") || host.endsWith(".local")) return false;
  if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) return false;
  if (host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return false;
  return true;
}
function validateUrl(raw: string): URL {
  let parsed: URL;
  try { parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); }
  catch { throw new Error("Introduce una dirección web válida, por ejemplo https://appliberate.es"); }
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Solo se permiten direcciones HTTP o HTTPS.");
  if (!isPublicHostname(parsed.hostname)) throw new Error("No se permiten direcciones locales o privadas.");
  parsed.username = ""; parsed.password = "";
  return parsed;
}
async function fetchPublicPage(start: URL) {
  let current = start;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (!isPublicHostname(current.hostname)) throw new Error("Se bloqueó una redirección a una dirección privada.");
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let response: Response;
    try {
      response = await fetch(current, { method: "GET", redirect: "manual", signal: controller.signal, headers: { "user-agent": "LiberateQualityAudit/1.0", accept: "text/html,application/xhtml+xml" } });
    } finally { clearTimeout(timer); }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) return response;
      current = new URL(location, current);
      if (!["http:", "https:"].includes(current.protocol)) throw new Error("La redirección usa un protocolo no permitido.");
      continue;
    }
    return response;
  }
  throw new Error("La web tiene demasiadas redirecciones.");
}
function cleanHtml(html: string) {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/section|\/article|\/tr)\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[ \t]+/g, " ").replace(/\n\s*\n/g, "\n").trim();
}
function extractEvidence(html: string, url: URL, status: number, contentType: string) {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]+>/g, "").trim() || "";
  const description = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i)?.[1] || "";
  const headings = [...html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].slice(0, 60).map(m => ({ level: Number(m[1]), text: cleanHtml(m[2]).slice(0, 180) }));
  const links = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].slice(0, 120).map(m => { const href = m[1].match(/\bhref=["']([^"']*)/i)?.[1] || ""; let resolved = ""; try { resolved = new URL(href, url).toString(); } catch {} return { text: cleanHtml(m[2]).slice(0, 120), href: resolved }; });
  const images = [...html.matchAll(/<img\b([^>]*)>/gi)].slice(0, 80).map(m => ({ alt: m[1].match(/\balt=["']([^"']*)/i)?.[1] ?? null, src: m[1].match(/\bsrc=["']([^"']*)/i)?.[1] ?? "" }));
  const forms = [...html.matchAll(/<form\b([\s\S]*?)<\/form>/gi)].slice(0, 15).map(m => ({ fields: [...m[1].matchAll(/<(input|textarea|select)\b([^>]*)>/gi)].map(f => ({ type: f[1], name: f[2].match(/\bname=["']([^"']*)/i)?.[1] || "", label: f[2].match(/\baria-label=["']([^"']*)/i)?.[1] || "" })) }));
  const buttons = [...html.matchAll(/<(button|a)\b[^>]*>([\s\S]*?)<\/\1>/gi)].slice(0, 60).map(m => cleanHtml(m[2]).slice(0, 100)).filter(Boolean);
  return { requestedUrl: url.toString(), httpStatus: status, contentType, title, metaDescription: description, headings, links, images, forms, buttons, visibleText: cleanHtml(html).slice(0, 16000), htmlSignals: { hasViewport: /name=["']viewport["']/i.test(html), hasLang: /<html[^>]+lang=/i.test(html), hasCanonical: /rel=["']canonical["']/i.test(html), hasPrivacyText: /privacidad|privacy/i.test(html), hasContactText: /contacto|contact/i.test(html), hasPricingText: /precio|pricing|planes|suscripci[oó]n/i.test(html) } };
}
async function callAgent(agent: typeof AGENTS[number], evidence: unknown, apiKey: string, model: string): Promise<AgentResult> {
  const system = `Eres ${agent.name}, especialista en auditoría digital. Tu función: ${agent.role}\nAnaliza exclusivamente la evidencia pública suministrada. No digas que has hecho clic, iniciado sesión, probado interacciones o visto páginas no incluidas. Separa hechos de hipótesis. No inventes funcionalidades ni defectos. En una aplicación de bienestar emocional, considera privacidad, límites de la IA y seguridad emocional.\nDevuelve solo JSON válido: {"summary":"resumen breve","score":0,"findings":[{"severity":"critical|high|medium|low|info","title":"...","detail":"...","recommendation":"..."}]}. Score entero 0-100. Si falta evidencia, indícalo y no inventes hallazgos. Máximo 4 hallazgos.`;
  const response = await fetch("https://api.openai.com/v1/chat/completions", { method: "POST", headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }, body: JSON.stringify({ model, temperature: 0.2, max_tokens: 550, response_format: { type: "json_object" }, messages: [{ role: "system", content: system }, { role: "user", content: `Evalúa esta web con la evidencia recopilada:\n${JSON.stringify(evidence).slice(0, 18000)}` }] }) });
  if (!response.ok) throw new Error(`OpenAI API ${response.status}: ${(await response.text()).slice(0, 250)}`);
  const data = await response.json(); const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("La IA no devolvió contenido.");
  const parsed = JSON.parse(content);
  return { id: agent.id, name: agent.name, status: "completed", summary: String(parsed.summary || "Sin resumen").slice(0, 700), score: Number.isFinite(Number(parsed.score)) ? Math.max(0, Math.min(100, Math.round(Number(parsed.score)))) : null, findings: Array.isArray(parsed.findings) ? parsed.findings.slice(0, 4).map((f: any) => ({ severity: (["critical", "high", "medium", "low", "info"].includes(f.severity) ? f.severity : "info") as Finding["severity"], title: String(f.title || "Hallazgo").slice(0, 160), detail: String(f.detail || "").slice(0, 500), recommendation: String(f.recommendation || "").slice(0, 500) })) : [] };
}
async function runAgents(apiKey: string, model: string, evidence: unknown) {
  const results: AgentResult[] = []; let cursor = 0;
  const workers = Array.from({ length: 5 }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= AGENTS.length) return;
      const agent = AGENTS[index];
      try { results.push(await callAgent(agent, evidence, apiKey, model)); }
      catch (error) { results.push({ id: agent.id, name: agent.name, status: "error", summary: "No se pudo completar este análisis.", score: null, findings: [], error: String(error).slice(0, 300) }); }
    }
  });
  await Promise.all(workers);
  return results.sort((a, b) => a.id - b.id);
}

export async function POST(request: NextRequest) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return NextResponse.json({ error: "Falta OPENAI_API_KEY. Añádela en Vercel → Settings → Environment Variables y vuelve a desplegar." }, { status: 500 });
  const body = await request.json().catch(() => null);
  if (typeof body?.url !== "string" || !body.url.trim()) return NextResponse.json({ error: "Introduce la URL que quieres analizar." }, { status: 400 });
  let target: URL;
  try { target = validateUrl(body.url.trim()); } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "URL no válida." }, { status: 400 }); }
  const model = process.env.OPENAI_MODEL || "gpt-4.1-mini"; const started = Date.now();
  try {
    const page = await fetchPublicPage(target); const contentType = page.headers.get("content-type") || "";
    if (!page.ok) return NextResponse.json({ error: `La web respondió con HTTP ${page.status}.` }, { status: 400 });
    if (!contentType.toLowerCase().includes("text/html")) return NextResponse.json({ error: "La dirección no devuelve una página HTML pública." }, { status: 400 });
    const html = (await page.text()).slice(0, 450000); const evidence = extractEvidence(html, target, page.status, contentType);
    const results = await runAgents(apiKey, model, evidence); const successful = results.filter(r => r.status === "completed" && r.score !== null);
    const overallScore = successful.length ? Math.round(successful.reduce((sum, item) => sum + (item.score || 0), 0) / successful.length) : null;
    const findings = results.flatMap(r => r.findings.map(f => ({ ...f, agent: r.name }))).sort((a, b) => ({ critical: 0, high: 1, medium: 2, low: 3, info: 4 }[a.severity] - ({ critical: 0, high: 1, medium: 2, low: 3, info: 4 }[b.severity])));
    return NextResponse.json({ target: target.toString(), generatedAt: new Date().toISOString(), model, agentsTotal: AGENTS.length, agentsCompleted: successful.length, agentsFailed: results.length - successful.length, overallScore, durationSeconds: Math.round((Date.now() - started) / 1000), evidenceSummary: { httpStatus: evidence.httpStatus, title: evidence.title, headings: evidence.headings.length, links: evidence.links.length, images: evidence.images.length, forms: evidence.forms.length }, results, priorityFindings: findings.slice(0, 30), disclaimer: "Análisis heurístico basado en el HTML público de la página principal. Los 50 agentes son evaluadores de IA, no 50 usuarios humanos ni 50 navegadores. No hacen clic, no inician sesión ni prueban formularios o el chatbot. No es una auditoría de seguridad ni una evaluación clínica." });
  } catch (error) { return NextResponse.json({ error: `No se pudo completar el análisis: ${String(error).slice(0, 350)}` }, { status: 500 }); }
}


import { NextRequest, NextResponse } from "next/server";
import { AGENTS } from "../../../lib/agents";

export const runtime = "nodejs";
export const maxDuration = 60;

type Finding = {
  severity: "critical" | "high" | "medium" | "low" | "info";
  title: string;
  detail: string;
  recommendation: string;
};

type AgentResult = {
  id: number;
  name: string;
  status: "completed" | "error";
  summary: string;
  score: number | null;
  findings: Finding[];
  error?: string;
};

type PageEvidence = {
  url: string;
  status: number;
  title: string;
  description: string;
  headings: { level: number; text: string }[];
  links: { text: string; href: string }[];
  images: { alt: string | null; src: string }[];
  forms: { fields: { type: string; name: string; label: string }[] }[];
  buttons: string[];
  text: string;
  signals: {
    hasViewport: boolean;
    hasLang: boolean;
    hasCanonical: boolean;
    hasPrivacyText: boolean;
    hasContactText: boolean;
    hasPricingText: boolean;
  };
};

function isPublicHostname(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (
    ["localhost", "0.0.0.0", "::1", "::"].includes(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  ) return false;

  if (
    /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  ) return false;

  if (
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:")
  ) return false;

  return true;
}

function validateUrl(raw: string): URL {
  let parsed: URL;

  try {
    parsed = new URL(
      /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
    );
  } catch {
    throw new Error(
      "Introduce una dirección web válida, por ejemplo https://ejemplo.es"
    );
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("Solo se permiten direcciones HTTP o HTTPS.");
  }

  if (!isPublicHostname(parsed.hostname)) {
    throw new Error("No se permiten direcciones locales o privadas.");
  }

  parsed.username = "";
  parsed.password = "";

  return parsed;
}

async function fetchPublicPage(start: URL): Promise<Response> {
  let current = start;

  for (let attempt = 0; attempt < 5; attempt++) {
    if (!isPublicHostname(current.hostname)) {
      throw new Error("Se bloqueó una redirección a una dirección privada.");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);

    let response: Response;

    try {
      response = await fetch(current, {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": "LiberateQualityAudit/2.0",
          accept: "text/html,application/xhtml+xml"
        }
      });
    } finally {
      clearTimeout(timer);
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");

      if (!location) return response;

      current = new URL(location, current);

      if (!["http:", "https:"].includes(current.protocol)) {
        throw new Error("La redirección usa un protocolo no permitido.");
      }

      continue;
    }

    return response;
  }

  throw new Error("La web tiene demasiadas redirecciones.");
}

function cleanHtml(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/section|\/article|\/tr)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n/g, "\n")
    .trim();
}

function extractEvidence(
  html: string,
  url: URL,
  status: number
): PageEvidence {
  const title =
    html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
      ?.replace(/<[^>]+>/g, "")
      .trim() || "";

  const description =
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i)?.[1] ||
    "";

  const headings = [
    ...html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)
  ]
    .slice(0, 40)
    .map(m => ({
      level: Number(m[1]),
      text: cleanHtml(m[2]).slice(0, 180)
    }));

  const links = [
    ...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)
  ]
    .slice(0, 100)
    .map(m => {
      const href =
        m[1].match(/\bhref=["']([^"']*)/i)?.[1] || "";

      let resolved = "";

      try {
        const destination = new URL(href, url);

        if (
          ["http:", "https:"].includes(destination.protocol) &&
          destination.hostname === url.hostname
        ) {
          resolved = destination.toString();
        }
      } catch {}

      return {
        text: cleanHtml(m[2]).slice(0, 100),
        href: resolved
      };
    })
    .filter(link => link.href);

  const images = [
    ...html.matchAll(/<img\b([^>]*)>/gi)
  ]
    .slice(0, 60)
    .map(m => ({
      alt: m[1].match(/\balt=["']([^"']*)/i)?.[1] ?? null,
      src: m[1].match(/\bsrc=["']([^"']*)/i)?.[1] ?? ""
    }));

  const forms = [
    ...html.matchAll(/<form\b([\s\S]*?)<\/form>/gi)
  ]
    .slice(0, 15)
    .map(m => ({
      fields: [
        ...m[1].matchAll(/<(input|textarea|select)\b([^>]*)>/gi)
      ].map(f => ({
        type: f[1],
        name: f[2].match(/\bname=["']([^"']*)/i)?.[1] || "",
        label: f[2].match(/\baria-label=["']([^"']*)/i)?.[1] || ""
      }))
    }));

  const buttons = [
    ...html.matchAll(/<(button|a)\b[^>]*>([\s\S]*?)<\/\1>/gi)
  ]
    .slice(0, 50)
    .map(m => cleanHtml(m[2]).slice(0, 100))
    .filter(Boolean);

  return {
    url: url.toString(),
    status,
    title,
    description,
    headings,
    links,
    images,
    forms,
    buttons,
    text: cleanHtml(html).slice(0, 7500),
    signals: {
      hasViewport: /name=["']viewport["']/i.test(html),
      hasLang: /<html[^>]+lang=/i.test(html),
      hasCanonical: /rel=["']canonical["']/i.test(html),
      hasPrivacyText: /privacidad|privacy/i.test(html),
      hasContactText: /contacto|contact/i.test(html),
      hasPricingText: /precio|pricing|planes|suscripci[oó]n/i.test(html)
    }
  };
}

function selectPages(homepage: PageEvidence, baseUrl: URL): URL[] {
  const keywords = [
    "about",
    "sobre",
    "nosotros",
    "servicios",
    "producto",
    "features",
    "funciones",
    "pricing",
    "precios",
    "planes",
    "contact",
    "contacto",
    "privacy",
    "privacidad",
    "faq",
    "ayuda"
  ];

  const candidates = homepage.links
    .map(link => {
      try {
        return new URL(link.href);
      } catch {
        return null;
      }
    })
    .filter((url): url is URL => Boolean(url))
    .filter(url =>
      url.hostname === baseUrl.hostname &&
      url.pathname !== "/" &&
      !/\.(pdf|jpg|jpeg|png|gif|svg|webp|zip|mp4)$/i.test(url.pathname)
    );

  const ranked = candidates
    .map(url => ({
      url,
      score: keywords.reduce(
        (score, keyword) =>
          score + (
            `${url.pathname} ${url.search}`.toLowerCase().includes(keyword)
              ? 1
              : 0
          ),
        0
      )
    }))
    .sort((a, b) => b.score - a.score);

  const selected: URL[] = [];
  const seen = new Set<string>([baseUrl.toString()]);

  for (const candidate of ranked) {
    const normalized = candidate.url.toString().split("#")[0];

    if (seen.has(normalized)) continue;

    seen.add(normalized);
    selected.push(candidate.url);

    if (selected.length >= 4) break;
  }

  return selected;
}

async function crawlWebsite(target: URL): Promise<PageEvidence[]> {
  const homepageResponse = await fetchPublicPage(target);

  const contentType =
    homepageResponse.headers.get("content-type") || "";

  if (!homepageResponse.ok) {
    throw new Error(`La web respondió con HTTP ${homepageResponse.status}.`);
  }

  if (!contentType.toLowerCase().includes("text/html")) {
    throw new Error("La dirección no devuelve una página HTML pública.");
  }

  const homepageHtml = (
    await homepageResponse.text()
  ).slice(0, 250000);

  const homepage = extractEvidence(
    homepageHtml,
    target,
    homepageResponse.status
  );

  const urls = selectPages(homepage, target);

  const additionalPages = await Promise.all(
    urls.map(async url => {
      try {
        const response = await fetchPublicPage(url);
        const type = response.headers.get("content-type") || "";

        if (!response.ok || !type.toLowerCase().includes("text/html")) {
          return null;
        }

        const html = (await response.text()).slice(0, 200000);

        return extractEvidence(html, url, response.status);
      } catch {
        return null;
      }
    })
  );

  return [
    homepage,
    ...additionalPages.filter(
      (page): page is PageEvidence => page !== null
    )
  ];
}

function buildAgentInstructions(agent: typeof AGENTS[number]) {
  return `
Eres ${agent.name}, especialista profesional en auditoría digital.

TU ESPECIALIDAD:
${agent.role}

OBJETIVO:
Realizar una auditoría rigurosa desde tu especialidad.
No hagas una valoración genérica de toda la web.
Concéntrate en los problemas y oportunidades que corresponden a tu función.

REGLAS DE INVESTIGACIÓN:

1. Utiliza únicamente las páginas y evidencias proporcionadas.
2. No afirmes que has hecho clic, probado botones, iniciado sesión o utilizado funciones.
3. No inventes errores, características, precios, políticas ni funcionalidades.
4. Distingue entre un problema demostrado y una posible mejora.
5. Cada hallazgo debe incluir una evidencia concreta.
6. Indica en el detalle la URL y el elemento observado cuando sea posible.
7. Si no tienes pruebas suficientes, no presentes una hipótesis como un hecho.
8. No repitas hallazgos que sean esencialmente el mismo problema.
9. No penalices una web por elementos que no puedes comprobar.
10. No inventes datos de usuarios, conversiones, ventas ni rendimiento real.

CRITERIOS DE SEVERIDAD:

critical:
Riesgo grave de seguridad, privacidad o daño al usuario, demostrado por la evidencia.

high:
Problema importante que puede impedir una función esencial o generar un impacto significativo.

medium:
Problema relevante que perjudica la experiencia, comprensión, accesibilidad o conversión.

low:
Mejora menor o problema de impacto limitado.

info:
Observación positiva u oportunidad sin un defecto demostrado.

PUNTUACIÓN:

90-100: Excelente, pocos problemas relevantes.
80-89: Muy bueno, con mejoras menores.
70-79: Bueno, con algunos problemas relevantes.
60-69: Aceptable, necesita mejoras.
40-59: Deficiente, varios problemas importantes.
0-39: Muy deficiente, problemas graves.

No regales puntuaciones altas.
No penalices aspectos que no hayas podido examinar.
Si la evidencia es insuficiente, refleja esa limitación en el resumen.

FORMATO DE RESPUESTA:

Devuelve exclusivamente JSON válido:

{
  "summary": "Resumen específico de tu especialidad",
  "score": 75,
  "findings": [
    {
      "severity": "medium",
      "title": "Nombre concreto del problema",
      "detail": "Qué has observado, dónde aparece y por qué supone un problema. Incluye la URL.",
      "recommendation": "Acción concreta para corregirlo."
    }
  ]
}

Máximo 5 hallazgos.
Si no encuentras problemas demostrables, devuelve findings vacío.
No inventes hallazgos para llenar el informe.
`;
}

async function callAgent(
  agent: typeof AGENTS[number],
  evidence: PageEvidence[],
  apiKey: string,
  model: string
): Promise<AgentResult> {
  const system = buildAgentInstructions(agent);

  const response = await fetch(
    "https://api.openai.com/v1/chat/completions",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_completion_tokens: 1600,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content:
              "Realiza tu auditoría especializada con estas evidencias:\n" +
              JSON.stringify(evidence).slice(0, 26000)
          }
        ]
      })
    }
  );

  if (!response.ok) {
    throw new Error(
      `OpenAI API ${response.status}: ${(await response.text()).slice(0, 250)}`
    );
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;

  if (typeof content !== "string") {
    throw new Error("La IA no devolvió contenido.");
  }

  const parsed = JSON.parse(content);

  const score = Number(parsed.score);

  return {
    id: agent.id,
    name: agent.name,
    status: "completed",
    summary: String(parsed.summary || "Sin resumen").slice(0, 700),
    score: Number.isFinite(score)
      ? Math.max(0, Math.min(100, Math.round(score)))
      : null,
    findings: Array.isArray(parsed.findings)
      ? parsed.findings.slice(0, 5).map((f: any) => ({
          severity: (
            ["critical", "high", "medium", "low", "info"].includes(f.severity)
              ? f.severity
              : "info"
          ) as Finding["severity"],
          title: String(f.title || "Hallazgo").slice(0, 160),
          detail: String(f.detail || "").slice(0, 900),
          recommendation: String(f.recommendation || "").slice(0, 700)
        }))
      : []
  };
}

async function runAgents(
  apiKey: string,
  model: string,
  evidence: PageEvidence[],
  batchIndex: number
) {
  const batch = AGENTS.slice(batchIndex * 5, batchIndex * 5 + 5);

  const results: AgentResult[] = [];

  for (let i = 0; i < batch.length; i += 2) {
    const group = batch.slice(i, i + 2);

    const groupResults = await Promise.all(
      group.map(async agent => {
        try {
          return await callAgent(agent, evidence, apiKey, model);
        } catch (error) {
          return {
            id: agent.id,
            name: agent.name,
            status: "error" as const,
            summary: "No se pudo completar este análisis.",
            score: null,
            findings: [],
            error: String(error).slice(0, 300)
          };
        }
      })
    );

    results.push(...groupResults);
  }

  return results.sort((a, b) => a.id - b.id);
}

export async function POST(request: NextRequest) {
  const apiKey = process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return NextResponse.json(
      {
        error:
          "Falta OPENAI_API_KEY. Añádela en Vercel → Settings → Environment Variables y vuelve a desplegar."
      },
      { status: 500 }
    );
  }

  const body = await request.json().catch(() => null);

  if (typeof body?.url !== "string" || !body.url.trim()) {
    return NextResponse.json(
      { error: "Introduce la URL que quieres analizar." },
      { status: 400 }
    );
  }

  let target: URL;

  try {
    target = validateUrl(body.url.trim());
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error ? error.message : "URL no válida."
      },
      { status: 400 }
    );
  }

  const batchIndex = Number(body.batchIndex ?? 0);

  if (
    !Number.isInteger(batchIndex) ||
    batchIndex < 0 ||
    batchIndex > 9
  ) {
    return NextResponse.json(
      { error: "Lote de agentes no válido." },
      { status: 400 }
    );
  }

  if (batchIndex * 5 >= AGENTS.length) {
    return NextResponse.json(
      { error: "No hay agentes disponibles para este lote." },
      { status: 400 }
    );
  }

  const model = process.env.OPENAI_MODEL || "gpt-5.4-mini";
  const started = Date.now();

  try {
    const evidence = await crawlWebsite(target);

    const results = await runAgents(
      apiKey,
      model,
      evidence,
      batchIndex
    );

    const completed = results.filter(
      result => result.status === "completed"
    ).length;

    return NextResponse.json({
      batchIndex,
      model,
      durationSeconds: Math.round((Date.now() - started) / 1000),

      auditMeta: {
        pagesExamined: evidence.length,
        completedAgents: completed,
        failedAgents: results.length - completed,
        evidenceBased: true,
        limitations: [
          "Solo se han examinado páginas HTML públicas.",
          "No se han probado interacciones, formularios ni zonas privadas.",
          "El análisis no sustituye pruebas reales de navegador, seguridad o rendimiento."
        ]
      },

      evidenceSummary: {
        pages: evidence.map(page => ({
          url: page.url,
          status: page.status,
          title: page.title,
          headings: page.headings.length,
          links: page.links.length,
          images: page.images.length,
          forms: page.forms.length
        }))
      },

      results
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: `No se pudo completar el análisis: ${String(error).slice(0, 350)}`
      },
      { status: 500 }
    );
  }
}

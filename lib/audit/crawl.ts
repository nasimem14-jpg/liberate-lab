export type PageEvidence = {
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

export function isPublicHostname(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (
    ["localhost", "0.0.0.0", "::1", "::"].includes(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  ) return false;

  if (
    /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
  ) return false;

  // Rangos privados IPv6. Solo aplica a IPs: dominios como fcbarcelona.com son públicos.
  if (host.includes(":") && /^(f[cd]|fe80:)/.test(host)) return false;

  return true;
}

export function validateUrl(raw: string): URL {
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

export async function crawlWebsite(target: URL): Promise<PageEvidence[]> {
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

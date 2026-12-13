"use client";
import { useEffect, useState } from "react";
import { AGENTS, CATEGORIES } from "../lib/agents";
import { summarize, type PriorityFinding } from "../lib/audit/report";
import { AGENT_CONCURRENCY, BATCH_SIZE, type AgentResult, type Counts, type Finding } from "../lib/audit/types";

type Report = { target: string; generatedAt: string; model: string; agentsTotal: number; agentsCompleted: number; agentsFailed: number; agentsPending: number; overallScore: number | null; durationSeconds: number; evidenceSummary: EvidenceTotals; results: AgentResult[]; priorityFindings: PriorityFinding[]; categories: { name: string; agents: number; score: number }[]; conclusions: string[]; disclaimer: string };
type EvidenceTotals = { httpStatus: number; title: string; headings: number; links: number; images: number; forms: number };
type EvidencePages = { pages: { status: number; title: string; headings: number; links: number; images: number; forms: number }[] } | null;
type Audit = { results: AgentResult[]; model: string; evidence: EvidencePages; startedAt: number; total: number };

type Account = {
  billingEnabled: boolean;
  unavailable?: boolean;
  user: { email: string } | null;
  plans?: { singleEur: number; monthlyEur: number; monthlyLimit: number };
  credits?: number;
  canStart?: boolean;
  canPortal?: boolean;
  subscription?: { status: string; periodEnd: string; used: number; limit: number; cancelAtPeriodEnd: boolean } | null;
};

const STORAGE_KEY = "liberate-job";
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function readSaved(): { id: string; url: string } | null {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch { return null; }
}
function writeSaved(value: { id: string; url: string } | null) {
  try { value ? localStorage.setItem(STORAGE_KEY, JSON.stringify(value)) : localStorage.removeItem(STORAGE_KEY); } catch {}
}

async function request(path: string, body?: unknown) {
  const response = await fetch(path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

function totals(evidence: EvidencePages): EvidenceTotals {
  const pages = evidence?.pages || [];
  const sum = (key: "headings" | "links" | "images" | "forms") => pages.reduce((n, p) => n + p[key], 0);
  return { httpStatus: pages[0]?.status || 0, title: pages[0]?.title || "", headings: sum("headings"), links: sum("links"), images: sum("images"), forms: sum("forms") };
}

/** Auditoría persistente. Devuelve null si el servidor no tiene base de datos. */
async function runJob(url: string, onCounts: (counts: Counts) => void): Promise<Audit | null> {
  const saved = readSaved();
  let id = "";
  if (saved?.url === url) {
    const previous = await request(`/api/jobs/${saved.id}`);
    // Solo se descarta si ya no existe o falló. Ante un error temporal se conserva para no repetir agentes.
    if (previous.ok && previous.data.status !== "failed") { id = saved.id; onCounts(previous.data.counts); }
    else if (!previous.ok && ![401, 403, 404].includes(previous.status) && previous.data.code !== "NO_DATABASE") throw new Error("No se pudo consultar la auditoría guardada. Pulsa de nuevo para reanudarla.");
  }
  if (!id) {
    const created = await request("/api/jobs", { url });
    if (created.data.code === "NO_DATABASE") return null;
    if (!created.ok) throw new Error(created.data.error || `Error HTTP ${created.status}`);
    id = created.data.id;
    writeSaved({ id, url });
    onCounts(created.data.counts);
  }

  let errors = 0;
  let stalls = 0;
  let done = -1;
  for (;;) {
    const step = await request(`/api/jobs/${id}/run`, {}).catch(() => null);
    if (step?.data.counts) onCounts(step.data.counts);
    if (!step?.ok) {
      if (step?.data.code === "OPENAI_CONFIG" || ++errors >= 5) throw new Error(`${step?.data.error || "Se perdió la conexión con el servidor."} Pulsa de nuevo para reanudar la auditoría.`);
      await wait(5000);
      continue;
    }
    errors = 0;
    if (step.data.status === "completed") break;
    if (step.data.status === "failed") { writeSaved(null); throw new Error(step.data.error || "La auditoría ha fallado."); }
    if (step.data.retryAfterSeconds) {
      stalls = step.data.counts.completed > done ? 0 : stalls + 1;
      done = step.data.counts.completed;
      if (stalls >= 10) throw new Error("OpenAI está limitando las peticiones. Pulsa más tarde para reanudar la auditoría.");
      await wait(step.data.retryAfterSeconds * 1000);
    } else if (!step.data.claimed) await wait(5000);
  }

  const final = await request(`/api/jobs/${id}`);
  if (!final.ok) throw new Error(final.data.error || "No se pudo leer el informe. Pulsa de nuevo para reintentarlo.");
  writeSaved(null);
  return { results: final.data.results, model: final.data.model, evidence: final.data.evidenceSummary, startedAt: new Date(final.data.createdAt).getTime(), total: final.data.counts.total };
}

/** Modo sin base de datos: lotes pequeños, como antes. */
async function runBatches(url: string, onCounts: (counts: Counts) => void): Promise<Audit> {
  const startedAt = Date.now();
  const total = AGENTS.length;
  const batches = Math.ceil(total / BATCH_SIZE);
  const results: AgentResult[] = [];
  let evidence: EvidencePages = null;
  let model = "";
  for (let batchIndex = 0; batchIndex < batches; batchIndex++) {
    const step = await request("/api/audit", { url, batchIndex });
    if (!step.ok) throw new Error(step.data.error || `Error HTTP ${step.status} en el lote ${batchIndex + 1}/${batches}`);
    results.push(...(step.data.results as AgentResult[]));
    evidence = step.data.evidenceSummary;
    model = step.data.model;
    const completed = results.filter(r => r.status === "completed").length;
    onCounts({ total, completed, failed: results.length - completed, pending: total - results.length });
  }
  return { results, model, evidence, startedAt, total };
}

export default function Home() {
  const [url, setUrl] = useState("https://appliberate.es");
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [counts, setCounts] = useState<Counts | null>(null);
  const [expanded, setExpanded] = useState<number | null>(1);
  const completedPercent = report ? Math.round(report.agentsCompleted / report.agentsTotal * 100) : 0;
  const processed = counts ? counts.completed + counts.failed : 0;

  const [account, setAccount] = useState<Account | null>(null);
  const [email, setEmail] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState<{ token: string; email: string } | null>(null);

  async function loadAccount() {
    const r = await request("/api/me").catch(() => null);
    const data = r?.ok ? (r.data as Account) : null;
    if (data) setAccount(data);
    return data;
  }

  useEffect(() => {
    const saved = readSaved(); if (saved) setUrl(saved.url);
    void (async () => {
      const params = new URLSearchParams(location.search);
      const token = params.get("token"); const pago = params.get("pago");
      // El enlace no inicia sesión solo: se pide confirmar a qué cuenta se entra (evita entrar en la cuenta de otra persona).
      if (token) { const r = await request("/api/auth/peek", { token }); if (r.ok) setPending({ token, email: r.data.email }); else setNotice(r.data.error || "El enlace no es válido."); }
      if (token || pago) history.replaceState(null, "", location.pathname);
      let data = await loadAccount();
      if (pago === "cancelado") setNotice("Pago cancelado. No se ha cobrado nada.");
      if (pago === "ok") {
        setNotice("Pago recibido. Activando tu plan…");
        for (let i = 0; i < 10 && data?.billingEnabled && !data.canStart; i++) { await wait(2000); data = await loadAccount(); }
        setNotice(data?.canStart ? "Plan activado. Ya puedes lanzar tu análisis." : "El pago está en proceso. Recarga la página en unos minutos.");
      }
    })();
  }, []);

  async function confirmLogin() {
    if (!pending) return;
    const r = await request("/api/auth/verify", { token: pending.token });
    setPending(null); setNotice(r.ok ? "Sesión iniciada." : r.data.error || "No se pudo iniciar sesión.");
    await loadAccount();
  }
  async function sendLink() { const r = await request("/api/auth/request", { email }); setNotice(r.ok ? r.data.message : r.data.error || "No se pudo enviar el enlace."); }
  async function buy(plan: "single" | "monthly") { const r = await request("/api/billing/checkout", { plan }); if (r.ok && r.data.url) location.href = r.data.url; else setNotice(r.data.error || "No se pudo iniciar el pago."); }
  async function manage() { const r = await request("/api/billing/portal", {}); if (r.ok && r.data.url) location.href = r.data.url; else setNotice(r.data.error || "No se pudo abrir la gestión de la suscripción."); }
  async function logout() { await request("/api/auth/logout", {}); setNotice(""); await loadAccount(); }

  async function runAudit() {
    setBusy(true); setError(""); setReport(null); setCounts(null);
    try {
      const audit = (await runJob(url, setCounts)) ?? (await runBatches(url, setCounts));
      const summary = summarize(audit.results, audit.total);
      setReport({ target: url, generatedAt: new Date().toISOString(), model: audit.model, agentsTotal: audit.total, agentsCompleted: summary.completed, agentsFailed: summary.failed, agentsPending: audit.total - summary.completed - summary.failed, overallScore: summary.overallScore, durationSeconds: Math.round((Date.now() - audit.startedAt) / 1000), evidenceSummary: totals(audit.evidence), results: [...audit.results].sort((a, b) => a.id - b.id), priorityFindings: summary.findings.slice(0, 30), categories: summary.categories, conclusions: summary.conclusions, disclaimer: `Análisis heurístico basado en el HTML público de hasta 5 páginas. Los ${audit.total} agentes son evaluadores de IA, no ${audit.total} usuarios humanos ni navegadores. No hacen clic, no inician sesión ni prueban formularios o el chatbot. «Evidencia citada» indica que el fragmento existe en lo recogido, no que la conclusión esté demostrada. No es una auditoría de seguridad ni una evaluación clínica.` });
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo completar el análisis."); }
    finally { setBusy(false); if (account?.billingEnabled) void loadAccount(); }
  }

  function exportReport() {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const href = URL.createObjectURL(blob); const anchor = document.createElement("a");
    anchor.href = href; anchor.download = `liberate-informe-${report.agentsTotal}-agentes.json`; anchor.click(); URL.revokeObjectURL(href);
  }

  const basisLabel = (f: Finding) => f.basis === "verified" ? "Evidencia citada" : "Hipótesis";
  const severityLabel = (s: string) => ({ critical: "Crítico", high: "Alto", medium: "Medio", low: "Bajo", info: "Información" } as Record<string, string>)[s] || s;

  return <main className="shell">
    <header className="header"><div className="brandMark">✳</div><div><div className="eyebrow">PRODUCT QUALITY INTELLIGENCE</div><h1>Liberate AI Testing Lab</h1><p>Tu laboratorio de pruebas con {AGENTS.length} especialistas de IA</p></div><div className="headerPill"><span className="pulse"/> SISTEMA MULTIAGENTE</div></header>
    <section className="hero"><div className="heroTag">LABORATORIO DE PRODUCTO · {AGENTS.length} AGENTES</div><h2>Descubre qué funciona.<br/><em>Mejora lo que importa.</em></h2><p>Analiza tu web desde {AGENTS.length} perspectivas: experiencia de usuario, diseño, accesibilidad, contenido, confianza, privacidad y bienestar emocional.</p>
      <div className="urlBox"><label htmlFor="targetUrl">DIRECCIÓN DE TU WEB</label><div className="urlRow"><input id="targetUrl" value={url} onChange={e => setUrl(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !busy) void runAudit(); }} placeholder="https://tusitio.com"/><button onClick={() => void runAudit()} disabled={busy || !url.trim()}>{busy ? "Analizando…" : "Lanzar análisis ↗"}</button></div><small>Usa una web pública propia o para la que tengas autorización.</small></div>
      {busy && <div className="busy"><div className="spinner"/><div><b>{counts ? `${counts.completed} completados · ${counts.pending} pendientes · ${counts.failed} fallidos` : "Preparando la auditoría…"}</b><span>Los agentes se ejecutan de {AGENT_CONCURRENCY} en {AGENT_CONCURRENCY}. No cierres esta página.</span><div className="progress"><i style={{ width: `${counts ? processed / counts.total * 100 : 0}%` }}/></div></div></div>}
      {error && <div className="error"><b>No se pudo completar el análisis</b><span>{error}</span></div>}
    </section>
    {account?.billingEnabled && <section className="accountBox" id="cuenta">
      {account.unavailable ? <p>El cobro no está disponible ahora mismo. Inténtalo más tarde.</p> : <>
        {notice && <p className="notice">{notice}</p>}
        {pending && <div className="notice"><b>¿Entrar como {pending.email}?</b> Solo continúa si has pedido tú este enlace. <div className="accountRow"><button onClick={() => void confirmLogin()}>Continuar</button><button className="linkBtn" onClick={() => setPending(null)}>Cancelar</button></div></div>}
        {!account.user ? <div><div className="eyebrow">TU CUENTA</div><h3>Accede para analizar tu web</h3><p className="muted">Escribe tu email y te enviamos un enlace de acceso. Sin contraseñas.</p><div className="accountRow"><input type="email" value={email} onChange={e => setEmail(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && email.includes("@")) void sendLink(); }} placeholder="tu@email.com" aria-label="Tu email"/><button onClick={() => void sendLink()} disabled={!email.includes("@")}>Enviar enlace</button></div></div>
        : <div>
          <div className="accountTop"><div><div className="eyebrow">TU CUENTA</div><b>{account.user.email}</b></div><button className="linkBtn" onClick={() => void logout()}>Cerrar sesión</button></div>
          <p className="accountStatus">{account.subscription ? `Plan mensual activo · ${account.subscription.used} de ${account.subscription.limit} auditorías usadas este periodo · ${account.subscription.cancelAtPeriodEnd ? "termina" : "se renueva"} el ${new Date(account.subscription.periodEnd).toLocaleDateString("es-ES")}` : ""}{account.subscription && (account.credits ?? 0) > 0 ? " · " : ""}{(account.credits ?? 0) > 0 ? `${account.credits} auditoría${account.credits === 1 ? "" : "s"} de un solo uso disponible${account.credits === 1 ? "" : "s"}` : ""}{!account.subscription && !(account.credits ?? 0) ? "No tienes auditorías disponibles." : ""}</p>
          {account.plans && <div className="plans">
            <article className="plan"><span className="eyebrow">AUDITORÍA ÚNICA</span><strong>{account.plans.singleEur} €</strong><small>+ impuestos · un solo pago</small><p>Una auditoría completa con los {AGENTS.length} agentes.</p><button onClick={() => void buy("single")}>Comprar una auditoría</button></article>
            <article className="plan featured"><span className="eyebrow">PLAN MENSUAL</span><strong>{account.plans.monthlyEur} €<em> /mes</em></strong><small>+ impuestos · cancela cuando quieras</small><p>Hasta {account.plans.monthlyLimit} auditorías al mes (uso razonable).</p>{account.subscription ? <button onClick={() => void manage()}>Gestionar suscripción</button> : <button onClick={() => void buy("monthly")}>Suscribirme</button>}</article>
          </div>}
          {account.canPortal && !account.subscription && <p className="muted"><button className="linkBtn" onClick={() => void manage()}>Ver facturas y datos de pago</button></p>}
        </div>}
      </>}
    </section>}
    <section className="introStats"><div><strong>{AGENTS.length}</strong><span>AGENTES EXPERTOS</span></div><div><strong>{CATEGORIES.length}</strong><span>ÁREAS DE EVALUACIÓN</span></div><div><strong>{AGENT_CONCURRENCY}</strong><span>ANÁLISIS SIMULTÁNEOS</span></div><div><strong>1</strong><span>INFORME UNIFICADO</span></div></section>
    <section className="agentsSection"><div className="sectionHead"><div><div className="eyebrow">EL EQUIPO</div><h2>{AGENTS.length} perspectivas especializadas</h2><p>Cada agente tiene un rol y un criterio de evaluación distinto.</p></div><div className="count">{AGENTS.length} <span>AGENTES</span></div></div><div className="agentGrid">{AGENTS.map(a => <article className="agent" key={a.id}><span className="agentNum">{String(a.id).padStart(2, "0")}</span><div><b>{a.name}</b><small>{a.role}</small></div></article>)}</div></section>
    {report && <section className="report" id="report"><div className="sectionHead"><div><div className="eyebrow">RESULTADO DEL ANÁLISIS</div><h2>Informe de evaluación</h2><p className="muted">{report.target} · {new Date(report.generatedAt).toLocaleString("es-ES")}</p></div><button className="download" onClick={exportReport}>↓ Exportar informe JSON</button></div>
      <div className="metrics"><div className="metric mainMetric"><span>PUNTUACIÓN GLOBAL</span><strong>{report.overallScore ?? "—"}<small>/100</small></strong></div><div className="metric"><span>AGENTES COMPLETADOS</span><strong>{report.agentsCompleted}<small>/{report.agentsTotal}</small></strong><div className="progress"><i style={{ width: `${completedPercent}%` }}/></div><p className="muted">{report.agentsPending} pendientes · {report.agentsFailed} fallidos</p></div><div className="metric"><span>HALLAZGOS</span><strong>{report.priorityFindings.length}</strong></div><div className="metric"><span>DURACIÓN</span><strong>{report.durationSeconds}<small>s</small></strong></div></div>
      <div className="evidence"><b>Evidencia recogida</b><span>HTTP {report.evidenceSummary.httpStatus}</span><span>{report.evidenceSummary.headings} encabezados</span><span>{report.evidenceSummary.links} enlaces</span><span>{report.evidenceSummary.images} imágenes</span><span>{report.evidenceSummary.forms} formularios</span></div>
      <h3 className="subhead">Conclusiones</h3><article className="finding">{report.conclusions.map(c => <p key={c}>{c}</p>)}</article>
      <h3 className="subhead">Hallazgos prioritarios</h3>{report.priorityFindings.length ? report.priorityFindings.map((f, i) => <article className="finding" key={`${f.title}-${i}`}><div className="findingTop"><span className={`severity ${f.severity}`}>{severityLabel(f.severity)}</span><b>{f.title}</b><small>{f.agents.length > 1 ? `${f.agent} +${f.agents.length - 1}` : f.agent}</small></div><p><b>{basisLabel(f)}:</b> {f.detail}</p>{f.basis === "verified" && <p className="muted">Cita: «{f.evidence}»</p>}<p className="recommendation"><b>Recomendación:</b> {f.recommendation}</p></article>) : <p className="muted">No se han generado hallazgos prioritarios.</p>}
      <h3 className="subhead">Análisis individual de los agentes</h3><div className="resultList">{report.results.map(r => <article className="agentResult" key={r.id}><button className="resultToggle" onClick={() => setExpanded(expanded === r.id ? null : r.id)}><span><b>{String(r.id).padStart(2, "0")} · {r.name}</b><small>{r.status === "completed" ? "Análisis completado" : "No completado"}</small></span><strong>{r.score === null ? "—" : `${r.score}/100`}　{expanded === r.id ? "−" : "+"}</strong></button>{expanded === r.id && <div className="resultBody"><p>{r.summary}</p>{r.error && <p className="error">{r.error}</p>}{r.findings.map((f, i) => <div className="miniFinding" key={i}><b>{f.title}</b><p>{basisLabel(f)}: {f.detail}</p><small>Recomendación: {f.recommendation}</small></div>)}</div>}</article>)}</div>
      <p className="disclaimer">{report.disclaimer}</p>
    </section>}
    <footer><span>LIBERATE AI TESTING LAB · V1.0</span><span>Hecho para mejorar productos con criterio.</span></footer>
  </main>;
}

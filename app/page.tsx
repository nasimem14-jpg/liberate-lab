"use client";
import { useMemo, useState } from "react";
import { AGENTS } from "../lib/agents";

type Finding = { severity: string; title: string; detail: string; recommendation: string; agent?: string };
type AgentResult = { id: number; name: string; status: string; summary: string; score: number | null; findings: Finding[]; error?: string };
type Report = { target: string; generatedAt: string; model: string; agentsTotal: number; agentsCompleted: number; agentsFailed: number; overallScore: number | null; durationSeconds: number; evidenceSummary: { httpStatus: number; title: string; headings: number; links: number; images: number; forms: number }; results: AgentResult[]; priorityFindings: Finding[]; disclaimer: string };

export default function Home() {
  const [url, setUrl] = useState("https://appliberate.es");
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const [expanded, setExpanded] = useState<number | null>(1);
  const completedPercent = useMemo(() => report ? Math.round(report.agentsCompleted / 50 * 100) : 0, [report]);

  async function runAudit() {
    setBusy(true); setError(""); setReport(null); setProgress(0);
    try {
      const allResults: AgentResult[] = [];
      let evidenceSummary: Report["evidenceSummary"] | null = null;
      let model = "gpt-4.1-mini";
      const started = Date.now();
      for (let batchIndex = 0; batchIndex < 10; batchIndex++) {
        const response = await fetch("/api/audit", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url, batchIndex }) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || `Error HTTP ${response.status} en el lote ${batchIndex + 1}/10`);
        allResults.push(...(data.results as AgentResult[]));
        evidenceSummary = data.evidenceSummary;
        model = data.model || model;
        setProgress(Math.round((batchIndex + 1) * 10));
      }
      const successful = allResults.filter(r => r.status === "completed" && r.score !== null);
      const findings = allResults.flatMap(r => r.findings.map(f => ({ ...f, agent: r.name }))).sort((a, b) => ({ critical: 0, high: 1, medium: 2, low: 3, info: 4 }[a.severity] - ({ critical: 0, high: 1, medium: 2, low: 3, info: 4 }[b.severity])));
      setReport({ target: url, generatedAt: new Date().toISOString(), model, agentsTotal: 50, agentsCompleted: successful.length, agentsFailed: 50 - successful.length, overallScore: successful.length ? Math.round(successful.reduce((sum, item) => sum + (item.score || 0), 0) / successful.length) : null, durationSeconds: Math.round((Date.now() - started) / 1000), evidenceSummary: evidenceSummary || { httpStatus: 0, title: "", headings: 0, links: 0, images: 0, forms: 0 }, results: allResults.sort((a,b) => a.id-b.id), priorityFindings: findings.slice(0,30), disclaimer: "Análisis heurístico basado en el HTML público de la página principal. Los 50 agentes son evaluadores de IA, no 50 usuarios humanos ni 50 navegadores. No hacen clic, no inician sesión ni prueban formularios o el chatbot. No es una auditoría de seguridad ni una evaluación clínica." });
    } catch (e) { setError(e instanceof Error ? e.message : "No se pudo completar el análisis."); }
    finally { setBusy(false); }
  }

  function exportReport() {
    if (!report) return;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
    const href = URL.createObjectURL(blob); const anchor = document.createElement("a");
    anchor.href = href; anchor.download = "liberate-informe-50-agentes.json"; anchor.click(); URL.revokeObjectURL(href);
  }

  const severityLabel = (s: string) => ({ critical: "Crítico", high: "Alto", medium: "Medio", low: "Bajo", info: "Información" } as Record<string, string>)[s] || s;

  return <main className="shell">
    <header className="header"><div className="brandMark">✳</div><div><div className="eyebrow">PRODUCT QUALITY INTELLIGENCE</div><h1>Liberate AI Testing Lab</h1><p>Tu laboratorio de pruebas con 50 especialistas de IA</p></div><div className="headerPill"><span className="pulse"/> SISTEMA MULTIAGENTE</div></header>
    <section className="hero"><div className="heroTag">LABORATORIO DE PRODUCTO · 50 AGENTES</div><h2>Descubre qué funciona.<br/><em>Mejora lo que importa.</em></h2><p>Analiza tu web desde 50 perspectivas: experiencia de usuario, diseño, accesibilidad, contenido, confianza, privacidad y bienestar emocional.</p>
      <div className="urlBox"><label htmlFor="targetUrl">DIRECCIÓN DE TU WEB</label><div className="urlRow"><input id="targetUrl" value={url} onChange={e => setUrl(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !busy) void runAudit(); }} placeholder="https://tusitio.com"/><button onClick={() => void runAudit()} disabled={busy || !url.trim()}>{busy ? "Analizando…" : "Lanzar análisis ↗"}</button></div><small>Usa una web pública propia o para la que tengas autorización.</small></div>
      {busy && <div className="busy"><div className="spinner"/><div><b>Los 50 agentes están trabajando · {progress}/100%</b><span>Procesando 10 lotes pequeños para evitar que una única petición agote el tiempo de Vercel. No cierres esta página.</span><div className="progress"><i style={{ width: `${progress}%` }}/></div></div></div>}
      {error && <div className="error"><b>No se pudo completar el análisis</b><span>{error}</span></div>}
    </section>
    <section className="introStats"><div><strong>50</strong><span>AGENTES EXPERTOS</span></div><div><strong>10</strong><span>ÁREAS DE EVALUACIÓN</span></div><div><strong>5</strong><span>ANÁLISIS SIMULTÁNEOS</span></div><div><strong>1</strong><span>INFORME UNIFICADO</span></div></section>
    <section className="agentsSection"><div className="sectionHead"><div><div className="eyebrow">EL EQUIPO</div><h2>50 perspectivas especializadas</h2><p>Cada agente tiene un rol y un criterio de evaluación distinto.</p></div><div className="count">50 <span>AGENTES</span></div></div><div className="agentGrid">{AGENTS.map(a => <article className="agent" key={a.id}><span className="agentNum">{String(a.id).padStart(2, "0")}</span><div><b>{a.name}</b><small>{a.role}</small></div></article>)}</div></section>
    {report && <section className="report" id="report"><div className="sectionHead"><div><div className="eyebrow">RESULTADO DEL ANÁLISIS</div><h2>Informe de evaluación</h2><p className="muted">{report.target} · {new Date(report.generatedAt).toLocaleString("es-ES")}</p></div><button className="download" onClick={exportReport}>↓ Exportar informe JSON</button></div>
      <div className="metrics"><div className="metric mainMetric"><span>PUNTUACIÓN GLOBAL</span><strong>{report.overallScore ?? "—"}<small>/100</small></strong></div><div className="metric"><span>AGENTES COMPLETADOS</span><strong>{report.agentsCompleted}<small>/50</small></strong><div className="progress"><i style={{ width: `${completedPercent}%` }}/></div></div><div className="metric"><span>HALLAZGOS</span><strong>{report.priorityFindings.length}</strong></div><div className="metric"><span>DURACIÓN</span><strong>{report.durationSeconds}<small>s</small></strong></div></div>
      <div className="evidence"><b>Evidencia recogida</b><span>HTTP {report.evidenceSummary.httpStatus}</span><span>{report.evidenceSummary.headings} encabezados</span><span>{report.evidenceSummary.links} enlaces</span><span>{report.evidenceSummary.images} imágenes</span><span>{report.evidenceSummary.forms} formularios</span></div>
      <h3 className="subhead">Hallazgos prioritarios</h3>{report.priorityFindings.length ? report.priorityFindings.map((f, i) => <article className="finding" key={`${f.title}-${i}`}><div className="findingTop"><span className={`severity ${f.severity}`}>{severityLabel(f.severity)}</span><b>{f.title}</b><small>{f.agent}</small></div><p>{f.detail}</p><p className="recommendation"><b>Recomendación:</b> {f.recommendation}</p></article>) : <p className="muted">No se han generado hallazgos prioritarios.</p>}
      <h3 className="subhead">Análisis individual de los agentes</h3><div className="resultList">{report.results.map(r => <article className="agentResult" key={r.id}><button className="resultToggle" onClick={() => setExpanded(expanded === r.id ? null : r.id)}><span><b>{String(r.id).padStart(2, "0")} · {r.name}</b><small>{r.status === "completed" ? "Análisis completado" : "No completado"}</small></span><strong>{r.score === null ? "—" : `${r.score}/100`}　{expanded === r.id ? "−" : "+"}</strong></button>{expanded === r.id && <div className="resultBody"><p>{r.summary}</p>{r.error && <p className="error">{r.error}</p>}{r.findings.map((f, i) => <div className="miniFinding" key={i}><b>{f.title}</b><p>{f.detail}</p><small>{f.recommendation}</small></div>)}</div>}</article>)}</div>
      <p className="disclaimer">{report.disclaimer}</p>
    </section>}
    <footer><span>LIBERATE AI TESTING LAB · V1.0</span><span>Hecho para mejorar productos con criterio.</span></footer>
  </main>;
}

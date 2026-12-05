import type { AgentResult, Finding } from "./types";

export type PriorityFinding = Finding & { agent: string; agents: string[] };

const RANK = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
const STOP = new Set("para por con sin los las una uno del que como más sobre entre este esta pagina web".split(" "));

function tokens(text: string): Set<string> {
  const plain = text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const words: string[] = plain.match(/[a-z0-9]+/g) || [];
  return new Set(words.filter(t => t.length > 2 && !STOP.has(t)));
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  const shared = [...a].filter(t => b.has(t)).length;
  return shared / (a.size + b.size - shared);
}

/** Fusión conservadora: exige títulos parecidos y además detalle parecido o la misma cita. */
export function mergeFindings(results: AgentResult[]): PriorityFinding[] {
  const groups: { item: PriorityFinding; title: Set<string>; detail: Set<string> }[] = [];
  const all = results
    .filter(r => r.status === "completed")
    .flatMap(r => r.findings.map(f => ({ ...f, agent: r.name, agents: [r.name] })))
    .sort(compare);

  for (const finding of all) {
    const title = tokens(finding.title);
    const detail = tokens(finding.detail);
    const match = groups.find(
      g =>
        similarity(g.title, title) >= 0.6 &&
        (similarity(g.detail, detail) >= 0.4 || (!!finding.evidence && g.item.evidence === finding.evidence))
    );
    if (!match) groups.push({ item: finding, title, detail });
    else if (!match.item.agents.includes(finding.agent)) match.item.agents.push(finding.agent);
  }

  return groups.map(g => g.item).sort(compare);
}

// Primero lo que cita evidencia, después impacto y número de agentes coincidentes.
function compare(a: PriorityFinding, b: PriorityFinding): number {
  return (
    Number(a.basis !== "verified") - Number(b.basis !== "verified") ||
    RANK[a.severity] - RANK[b.severity] ||
    b.agents.length - a.agents.length
  );
}

const average = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) / values.length);

export function summarize(results: AgentResult[], total: number) {
  const completed = results.filter(r => r.status === "completed");
  const scored = completed.filter(r => r.score !== null);
  const findings = mergeFindings(results);

  const byCategory = new Map<string, number[]>();
  for (const r of scored) {
    if (r.category) byCategory.set(r.category, [...(byCategory.get(r.category) || []), r.score!]);
  }
  const categories = [...byCategory]
    .map(([name, scores]) => ({ name, agents: scores.length, score: average(scores) }))
    .sort((a, b) => a.score - b.score);

  const problems = findings.filter(f => f.severity !== "info");
  const verified = problems.filter(f => f.basis === "verified");

  const conclusions = [`Cobertura: ${completed.length} de ${total} agentes completaron su análisis.`];
  if (completed.length < total) {
    conclusions.push(`La puntuación es parcial: ${total - completed.length} agentes no aportan resultados.`);
  }
  if (verified.length) {
    conclusions.push(`Problemas con evidencia citada a revisar primero: ${verified.slice(0, 3).map(f => f.title).join("; ")}.`);
  } else if (completed.length) {
    conclusions.push("Ningún problema incluye una cita comprobable; trata los hallazgos como hipótesis.");
  }
  if (problems.length > verified.length) {
    conclusions.push(`${problems.length - verified.length} posibles problemas son hipótesis pendientes de comprobar.`);
  }
  const weakest = categories.find(c => c.agents >= 5);
  if (weakest) conclusions.push(`Categoría con menor puntuación: ${weakest.name} (${weakest.score}/100).`);

  return {
    completed: completed.length,
    failed: results.filter(r => r.status === "error").length,
    overallScore: scored.length ? average(scored.map(r => r.score!)) : null,
    findings,
    categories,
    conclusions
  };
}

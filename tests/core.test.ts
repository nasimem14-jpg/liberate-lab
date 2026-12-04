import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENTS } from "../lib/agents";
import { callAgent, parseAgentContent } from "../lib/audit/agent";
import { validateUrl } from "../lib/audit/crawl";
import { runPool } from "../lib/audit/pool";
import { mergeFindings, summarize } from "../lib/audit/report";
import { withRetry } from "../lib/audit/retry";
import type { AgentResult, Finding } from "../lib/audit/types";
import { answer, evidence, noSleep } from "./helpers";

const apiError = (status: number, code?: string) => Object.assign(new Error(`HTTP ${status}`), { status, code });

test("reintenta errores temporales", async () => {
  let calls = 0;
  const result = await callAgent(AGENTS[0], evidence, async () => {
    if (++calls < 3) throw apiError(429);
    return answer;
  }, Date.now() + 60000, noSleep);
  assert.equal(calls, 3);
  assert.equal(result.status, "completed");
});

test("no reintenta errores permanentes ni falta de saldo", async () => {
  for (const error of [apiError(400), apiError(401), apiError(429, "insufficient_quota")]) {
    let calls = 0;
    await assert.rejects(withRetry(async () => { calls++; throw error; }, { sleep: noSleep }));
    assert.equal(calls, 1);
  }
});

test("no inventa un análisis si la respuesta está incompleta", () => {
  assert.throws(() => parseAgentContent(AGENTS[0], "{}", "", evidence), SyntaxError);
});

test("solo marca como evidencia citada lo que existe en lo enviado", () => {
  const content = JSON.stringify({ summary: "x", score: null, findings: [
    { title: "a", evidence: "nuestro servicio de ejemplo" },
    { title: "b", evidence: "texto que nadie ha escrito" },
    { title: "c" }
  ] });
  const result = parseAgentContent(AGENTS[0], content, JSON.stringify(evidence), evidence);
  assert.deepEqual(result.findings.map(f => f.basis), ["verified", "hypothesis", "hypothesis"]);
  assert.equal(result.score, null);
});

test("nunca ejecuta más de 4 a la vez", async () => {
  let active = 0, peak = 0;
  await runPool(AGENTS, 4, async () => {
    peak = Math.max(peak, ++active);
    await new Promise(r => setImmediate(r));
    active--;
  });
  assert.equal(peak, 4);
});

const finding = (over: Partial<Finding>): Finding => ({ severity: "medium", title: "Falta la meta descripción", detail: "La portada no tiene meta descripción", recommendation: "Añadirla", basis: "hypothesis", ...over });
const agentResult = (id: number, findings: Finding[], status: "completed" | "error" = "completed"): AgentResult => ({ id, name: `A${id}`, status, summary: "", score: status === "completed" ? 80 : null, findings });

test("fusiona duplicados, conserva problemas distintos y prioriza la evidencia", () => {
  const merged = mergeFindings([
    agentResult(1, [finding({})]),
    agentResult(2, [finding({ title: "Falta meta descripción" })]),
    agentResult(3, [finding({ title: "Formulario sin etiquetas", detail: "Los campos carecen de label", severity: "critical" })]),
    agentResult(4, [finding({ title: "Sin enlace canonical", detail: "No existe canonical", severity: "low", basis: "verified" })])
  ]);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].title, "Sin enlace canonical");
  assert.deepEqual(merged.find(f => f.title.includes("meta"))!.agents, ["A1", "A2"]);
});

test("los fallos no puntúan y se declaran", () => {
  const summary = summarize([agentResult(1, []), agentResult(2, [finding({})], "error")], 100);
  assert.equal(summary.completed, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.overallScore, 80);
  assert.equal(summary.findings.length, 0);
  assert.ok(summary.conclusions.some(c => c.includes("parcial")));
});

test("permite dominios que empiezan por fc/fd y bloquea direcciones privadas", () => {
  assert.equal(validateUrl("fcbarcelona.com").hostname, "fcbarcelona.com");
  for (const bad of ["http://127.0.0.1", "http://192.168.1.1", "http://[fd00::1]", "http://localhost"]) {
    assert.throws(() => validateUrl(bad), bad);
  }
});

test("una cita no puede unir dos textos distintos", () => {
  const content = JSON.stringify({ summary: "x", score: 1, findings: [{ title: "a", evidence: "de portada https://ejemplo.es/" }] });
  const result = parseAgentContent(AGENTS[0], content, JSON.stringify(evidence), evidence);
  assert.equal(result.findings[0].basis, "hypothesis");
});

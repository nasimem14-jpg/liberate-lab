import { test, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createStore } from "../lib/audit/store";
import { createAudit, getAudit, runAudit } from "../lib/audit/service";
import { runSlice, type WorkerDeps } from "../lib/audit/worker";
import type { Complete } from "../lib/audit/agent";
import { psql, query, url } from "./pg";
import { answer, evidence, noSleep } from "./helpers";

const skip = url ? false : "sin TEST_DATABASE_URL";
const store = createStore(query);
const migration = () => readFile(new URL("../migrations/001_audit_jobs.sql", import.meta.url), "utf8");

before(async () => {
  if (skip) return;
  await psql("CREATE TABLE IF NOT EXISTS auditorias_antiguas (n int); INSERT INTO auditorias_antiguas VALUES (1);");
  await psql(await migration());
});

const nameOf = (system: string) => system.match(/Eres (.+), especialista/)![1];

function deps(complete: Complete, extra: Partial<WorkerDeps> = {}): WorkerDeps {
  return { store, crawl: async () => evidence, complete: () => complete, sleep: noSleep, startBudgetMs: 600000, hardLimitMs: 900000, ...extra };
}

async function newJob() {
  return (await createAudit(store, "https://ejemplo.es/", "modelo")).body.id as string;
}

test("la migración se puede repetir y no toca datos anteriores", { skip }, async () => {
  await psql(await migration());
  assert.equal(await psql("SELECT count(*) > 0 FROM auditorias_antiguas"), "t");
});

test("solo un worker obtiene el lease; al caducar, otro lo recupera", { skip }, async () => {
  const id = await newJob();
  const [a, b] = [randomUUID(), randomUUID()];
  const claims = await Promise.all([store.claim(id, a, 60), store.claim(id, b, 60)]);
  assert.equal(claims.filter(Boolean).length, 1);
  const [holder, other] = claims[0] ? [a, b] : [b, a];
  assert.equal((await runSlice(id, other, deps(async () => answer))).claimed, false);

  await psql(`UPDATE liberate_audit_jobs SET lease_expires_at = now() - interval '1 second' WHERE id = '${id}'`);
  assert.ok(await store.claim(id, other, 60));
  const late = { id: 1, name: "x", status: "completed" as const, summary: "", score: 1, findings: [] };
  assert.equal(await store.saveResult(id, holder, late), false, "el worker antiguo no puede escribir");
  assert.equal(await store.saveResult(id, other, late), true);
  assert.equal(await store.saveResult(id, other, { ...late, score: 99 }), false, "completado no se sobrescribe");
});

test("reanuda sin repetir agentes completados y los contadores cuadran", { skip }, async () => {
  const id = await newJob();
  const calls: string[] = [];
  let allowed = 10;

  // Primer tramo: se interrumpe por un error de configuración tras 10 agentes.
  const interrupted = await runAudit(id, deps(async system => {
    if (allowed-- <= 0) throw Object.assign(new Error("clave"), { status: 401 });
    calls.push(nameOf(system));
    return answer;
  }));
  assert.equal(interrupted.status, 502);
  assert.deepEqual(interrupted.body.counts, { total: 100, completed: 10, failed: 0, pending: 90 });
  const first = new Set(calls);

  calls.length = 0;
  const finished = await runAudit(id, deps(async system => { calls.push(nameOf(system)); return answer; }));
  assert.equal(calls.length, 90);
  assert.ok(calls.every(name => !first.has(name)));
  assert.equal(finished.body.status, "completed");

  const report = await getAudit(store, id);
  assert.deepEqual(report.body.counts, { total: 100, completed: 100, failed: 0, pending: 0 });
  assert.equal((report.body.results as unknown[]).length, 100);
});

test("un worker muerto se recupera al caducar su lease", { skip }, async () => {
  const id = await newJob();
  const dead = randomUUID();
  await store.claim(id, dead, 60);
  await store.saveEvidence(id, dead, evidence);
  await store.saveResult(id, dead, { id: 1, name: "x", status: "completed", summary: "", score: 50, findings: [] });
  await psql(`UPDATE liberate_audit_jobs SET lease_expires_at = now() - interval '1 second' WHERE id = '${id}'`);

  let calls = 0, crawls = 0;
  await runSlice(id, randomUUID(), deps(async () => { calls++; return answer; }, { crawl: async () => { crawls++; return evidence; } }));
  assert.equal(calls, 99);
  assert.equal(crawls, 0, "reutiliza la evidencia guardada");
});

test("un agente que falla se reintenta un tramo más y luego queda como fallido", { skip }, async () => {
  const id = await newJob();
  const failing: Complete = async system => {
    if (nameOf(system) === "Director de experiencia") throw Object.assign(new Error("mal"), { status: 400 });
    return answer;
  };
  const one = await runAudit(id, deps(failing));
  assert.deepEqual(one.body.counts, { total: 100, completed: 99, failed: 0, pending: 1 });
  const two = await runAudit(id, deps(failing));
  assert.deepEqual(two.body.counts, { total: 100, completed: 99, failed: 1, pending: 0 });
  assert.equal(two.body.status, "completed");
});

test("id desconocido devuelve 404", { skip }, async () => {
  assert.equal((await getAudit(store, "nada")).status, 404);
  assert.equal((await getAudit(store, randomUUID())).status, 404);
});

test("un límite de peticiones deja los agentes pendientes, no fallidos", { skip }, async () => {
  const id = await newJob();
  const limited: Complete = async () => { throw Object.assign(new Error("429"), { status: 429 }); };
  for (let i = 0; i < 3; i++) {
    const reply = await runAudit(id, deps(limited));
    assert.deepEqual(reply.body.counts, { total: 100, completed: 0, failed: 0, pending: 100 });
    assert.equal(reply.body.retryAfterSeconds, 20);
  }
});

test("guarda textos con emojis cortados o caracteres nulos", { skip }, async () => {
  const id = await newJob();
  const owner = randomUUID();
  await store.claim(id, owner, 60);
  await store.saveEvidence(id, owner, [{ ...evidence[0], text: "a\u0000b \ud83d" }]);
  assert.equal((await store.getJob(id))!.evidence![0].text, "ab \uFFFD");
});

test("una web que no responde marca la auditoría como fallida", { skip }, async () => {
  const id = await newJob();
  await runSlice(id, randomUUID(), deps(async () => answer, { crawl: () => new Promise(() => {}), crawlTimeoutMs: 50 }));
  assert.equal((await store.getJob(id))!.status, "failed");
});

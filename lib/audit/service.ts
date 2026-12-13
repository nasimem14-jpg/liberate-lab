import { randomUUID } from "node:crypto";
import { AGENTS } from "../agents";
import { countResults, type Store } from "./store";
import { runSlice, type WorkerDeps } from "./worker";
import { isFatal } from "./retry";
import type { PageEvidence } from "./crawl";

export type Reply = { status: number; body: Record<string, unknown> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const notFound: Reply = { status: 404, body: { error: "Auditoría no encontrada." } };

/** Sin base de datos (o sin migrar) la interfaz recurre al modo por lotes. */
export const noDatabase: Reply = {
  status: 503,
  body: { code: "NO_DATABASE", error: "La recuperación de auditorías no está configurada." }
};

export function evidenceSummary(evidence: PageEvidence[]) {
  return {
    pages: evidence.map(page => ({
      url: page.url,
      status: page.status,
      title: page.title,
      headings: page.headings.length,
      links: page.links.length,
      images: page.images.length,
      forms: page.forms.length
    }))
  };
}

export function failure(error: unknown): Reply {
  if ((error as { code?: string })?.code === "42P01") return noDatabase;
  return { status: 500, body: { error: `No se pudo completar la operación: ${String(error).slice(0, 350)}` } };
}

export async function createAudit(store: Store, url: string, model: string): Promise<Reply> {
  const id = randomUUID();
  await store.createJob(id, url, model, AGENTS.length);
  return { status: 201, body: { id, status: "queued", counts: countResults(AGENTS.length, []) } };
}

export async function getAudit(store: Store, id: string): Promise<Reply> {
  const job = UUID.test(id) ? await store.getJob(id) : null;
  if (!job) return notFound;
  const rows = await store.listResults(id);
  return {
    status: 200,
    body: {
      id,
      url: job.url,
      model: job.model,
      status: job.status,
      error: job.error,
      createdAt: job.created_at,
      updatedAt: job.updated_at,
      counts: countResults(job.agents_total, rows),
      evidenceSummary: job.evidence ? evidenceSummary(job.evidence) : null,
      results: rows.map(r => r.result)
    }
  };
}

export async function runAudit(id: string, deps: WorkerDeps): Promise<Reply> {
  if (!UUID.test(id) || !(await deps.store.getJob(id))) return notFound;

  let claimed = false;
  let rateLimited = false;
  let fatal: unknown = null;
  try {
    ({ claimed, rateLimited = false } = await runSlice(id, randomUUID(), deps));
  } catch (error) {
    if (!isFatal(error)) throw error;
    fatal = error;
  }

  const job = (await deps.store.getJob(id))!;
  const counts = countResults(job.agents_total, await deps.store.listResults(id));
  const body = { id, claimed, status: job.status, counts, error: job.error, ...(rateLimited ? { retryAfterSeconds: 20 } : {}) };

  return fatal
    ? { status: 502, body: { ...body, code: "OPENAI_CONFIG", error: `OpenAI rechazó la petición: ${String(fatal).slice(0, 250)}` } }
    : { status: 200, body };
}

import { AGENTS } from "../agents";
import { callAgent, errorResult, type Complete } from "./agent";
import type { PageEvidence } from "./crawl";
import { runPool } from "./pool";
import { isFatal } from "./retry";
import { countResults, runnableIds, type Store } from "./store";
import { AGENT_CONCURRENCY } from "./types";

export type WorkerDeps = {
  store: Store;
  crawl: (url: string) => Promise<PageEvidence[]>;
  complete: (model: string) => Complete;
  /** Tiempo durante el que se lanzan agentes nuevos. */
  startBudgetMs?: number;
  /** Límite total del tramo; debe quedar por debajo de maxDuration. */
  hardLimitMs?: number;
  leaseSeconds?: number;
  crawlTimeoutMs?: number;
  /** Se llama cuando la auditoría termina en "failed" (p. ej. para devolver lo cobrado). */
  onFailed?: (jobId: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
};

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("La web tardó demasiado en responder.")), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/** Procesa un tramo de una auditoría. Se puede llamar repetidamente hasta que termine. */
export async function runSlice(jobId: string, owner: string, deps: WorkerDeps): Promise<{ claimed: boolean; rateLimited?: boolean }> {
  const { store, startBudgetMs = 20000, hardLimitMs = 52000, leaseSeconds = 75, crawlTimeoutMs = 30000 } = deps;
  const started = Date.now();
  const job = await store.claim(jobId, owner, leaseSeconds);
  if (!job) return { claimed: false };

  try {
    let evidence = job.evidence;
    if (!evidence) {
      try {
        evidence = await withTimeout(deps.crawl(job.url), crawlTimeoutMs);
      } catch (error) {
        await store.release(jobId, owner, "failed", String(error).slice(0, 350));
        await deps.onFailed?.(jobId).catch(err => console.error("onFailed:", String(err)));
        return { claimed: true };
      }
      await store.saveEvidence(jobId, owner, evidence);
    }

    const ids = AGENTS.slice(0, job.agents_total).map(a => a.id);
    const todo = runnableIds(ids, await store.listResults(jobId));
    const complete = deps.complete(job.model);
    let stop = false;
    let rateLimited = false;

    await runPool(
      todo,
      AGENT_CONCURRENCY,
      async id => {
        if (!(await store.renew(jobId, owner, leaseSeconds))) {
          stop = true;
          return;
        }
        const agent = AGENTS.find(a => a.id === id)!;
        let result;
        try {
          result = await callAgent(agent, evidence!, complete, started + hardLimitMs, deps.sleep);
        } catch (error) {
          if (isFatal(error)) {
            stop = true; // El agente queda pendiente; no se gasta el resto.
            throw error;
          }
          // El límite de peticiones no cuenta como fallo: el agente queda pendiente.
          if ((error as { status?: number }).status === 429) {
            rateLimited = stop = true;
            return;
          }
          result = errorResult(agent, error);
        }
        await store.saveResult(jobId, owner, result);
      },
      () => !stop && Date.now() - started < startBudgetMs
    );

    const rows = await store.listResults(jobId);
    const done = countResults(job.agents_total, rows).pending === 0;
    await store.release(jobId, owner, done ? "completed" : "queued");
    return { claimed: true, rateLimited };
  } catch (error) {
    // El trabajo sigue siendo recuperable.
    await store.release(jobId, owner, "queued", String(error).slice(0, 350)).catch(() => {});
    throw error;
  }
}

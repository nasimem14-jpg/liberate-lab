import type { AgentResult, Counts } from "./types";
import type { PageEvidence } from "./crawl";

export type Query = (sql: string, params?: unknown[]) => Promise<any[]>;

export const MAX_AGENT_RUNS = 2;

/** jsonb rechaza el carácter nulo y los emojis cortados por la mitad. */
const toJson = (value: unknown) =>
  JSON.stringify(value, (_key, v) =>
    typeof v === "string" ? v.replace(/\u0000/g, "").replace(/\p{Surrogate}/gu, "\uFFFD") : v
  );

export type Job = {
  id: string;
  url: string;
  model: string;
  status: "queued" | "running" | "completed" | "failed";
  evidence: PageEvidence[] | null;
  user_id?: string | null;
  agents_total: number;
  error: string | null;
  created_at: string;
  updated_at: string;
};

export type ResultRow = { agent_id: number; status: "completed" | "error"; attempts: number; result: AgentResult };

// Cada operación es una sola sentencia SQL: es atómica sin transacciones explícitas.
const OWNS = "lease_owner = $2 AND lease_expires_at > clock_timestamp()";

export function createStore(query: Query) {
  return {
    async createJob(id: string, url: string, model: string, total: number): Promise<void> {
      await query(
        "INSERT INTO liberate_audit_jobs (id, url, model, agents_total) VALUES ($1, $2, $3, $4)",
        [id, url, model, total]
      );
    },

    async getJob(id: string): Promise<Job | null> {
      return (await query("SELECT * FROM liberate_audit_jobs WHERE id = $1", [id]))[0] ?? null;
    },

    /** Toma el lease si está libre o caducado. Devuelve null si otro worker lo tiene. */
    async claim(id: string, owner: string, seconds: number): Promise<Job | null> {
      const rows = await query(
        `UPDATE liberate_audit_jobs
            SET status = 'running', lease_owner = $2,
                lease_expires_at = clock_timestamp() + make_interval(secs => $3::int), updated_at = now()
          WHERE id = $1 AND status IN ('queued','running')
            AND (lease_expires_at IS NULL OR lease_expires_at <= clock_timestamp())
          RETURNING *`,
        [id, owner, seconds]
      );
      return rows[0] ?? null;
    },

    async renew(id: string, owner: string, seconds: number): Promise<boolean> {
      const rows = await query(
        `UPDATE liberate_audit_jobs
            SET lease_expires_at = clock_timestamp() + make_interval(secs => $3::int), updated_at = now()
          WHERE id = $1 AND ${OWNS} RETURNING id`,
        [id, owner, seconds]
      );
      return rows.length > 0;
    },

    async saveEvidence(id: string, owner: string, evidence: PageEvidence[]): Promise<void> {
      await query(
        `UPDATE liberate_audit_jobs SET evidence = $3::jsonb, updated_at = now() WHERE id = $1 AND ${OWNS} RETURNING id`,
        [id, owner, toJson(evidence)]
      );
    },

    /** Guarda un resultado solo con el lease vigente. Un resultado completado nunca se sobrescribe. */
    async saveResult(id: string, owner: string, result: AgentResult): Promise<boolean> {
      const rows = await query(
        `WITH lease AS (SELECT id FROM liberate_audit_jobs WHERE id = $1 AND ${OWNS} FOR UPDATE)
         INSERT INTO liberate_audit_results AS r (job_id, agent_id, status, result)
         SELECT id, $3::int, $4, $5::jsonb FROM lease
         ON CONFLICT (job_id, agent_id) DO UPDATE
           SET status = EXCLUDED.status, result = EXCLUDED.result, attempts = r.attempts + 1, updated_at = now()
           WHERE r.status <> 'completed'
         RETURNING agent_id`,
        [id, owner, result.id, result.status, toJson(result)]
      );
      return rows.length > 0;
    },

    async listResults(id: string): Promise<ResultRow[]> {
      return query(
        "SELECT agent_id, status, attempts, result FROM liberate_audit_results WHERE job_id = $1 ORDER BY agent_id",
        [id]
      );
    },

    /** Libera el lease y fija el estado, solo si todavía es nuestro. */
    async release(id: string, owner: string, status: Job["status"], error: string | null = null): Promise<void> {
      await query(
        `UPDATE liberate_audit_jobs
            SET status = $3, error = $4, lease_owner = NULL, lease_expires_at = NULL, updated_at = now()
          WHERE id = $1 AND lease_owner = $2 RETURNING id`,
        [id, owner, status, error]
      );
    }
  };
}

export type Store = ReturnType<typeof createStore>;

const exhausted = (row: ResultRow) => row.status === "error" && row.attempts >= MAX_AGENT_RUNS;

export function countResults(total: number, rows: ResultRow[]): Counts {
  const completed = rows.filter(r => r.status === "completed").length;
  const failed = rows.filter(exhausted).length;
  return { total, completed, failed, pending: total - completed - failed };
}

/** Ids que aún hay que ejecutar: sin resultado, o con error y reintentos disponibles. */
export function runnableIds(ids: number[], rows: ResultRow[]): number[] {
  const done = new Set(rows.filter(r => r.status === "completed" || exhausted(r)).map(r => r.agent_id));
  return ids.filter(id => !done.has(id));
}

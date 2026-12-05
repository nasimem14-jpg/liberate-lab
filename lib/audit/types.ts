export type Finding = {
  severity: "critical" | "high" | "medium" | "low" | "info";
  title: string;
  detail: string;
  recommendation: string;
  evidence?: string;
  /** "verified": la cita existe en las evidencias recogidas. No certifica la conclusión. */
  basis?: "verified" | "hypothesis";
};

export type AgentResult = {
  id: number;
  name: string;
  category?: string;
  status: "completed" | "error";
  summary: string;
  score: number | null;
  findings: Finding[];
  error?: string;
};

export type Counts = { total: number; completed: number; pending: number; failed: number };

export const AGENT_CONCURRENCY = 4;
export const BATCH_SIZE = 5;

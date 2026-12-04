const TRANSIENT_CODES = ["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EAI_AGAIN", "EPIPE"];

type ApiError = { status?: number; code?: string; name?: string; headers?: any; constructor?: { name?: string } };

/** Errores que afectarían a todos los agentes: clave, permisos, modelo o saldo. */
export function isFatal(error: unknown): boolean {
  const e = (error || {}) as ApiError;
  return e.code === "insufficient_quota" || [401, 403, 404].includes(e.status ?? 0);
}

export function isTransient(error: unknown): boolean {
  if (isFatal(error)) return false;
  if (error instanceof SyntaxError) return true; // JSON cortado o incompleto
  const e = (error || {}) as ApiError;
  if (typeof e.status === "number") return [408, 409, 429].includes(e.status) || e.status >= 500;
  const kind = `${e.name} ${e.constructor?.name}`;
  return /Timeout|Abort|Connection/i.test(kind) || TRANSIENT_CODES.includes(e.code ?? "");
}

function retryAfterMs(error: unknown): number {
  const headers = (error as ApiError | undefined)?.headers;
  const value = Number(headers?.get?.("retry-after") ?? headers?.["retry-after"]);
  return Number.isFinite(value) && value > 0 ? value * 1000 : 0;
}

export async function withRetry<T>(
  task: () => Promise<T>,
  {
    attempts = 3,
    baseMs = 1000,
    deadline = Infinity,
    sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
  } = {}
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task();
    } catch (error) {
      // Espera exponencial con variación aleatoria, respetando Retry-After.
      const wait = Math.max(retryAfterMs(error), baseMs * 2 ** (attempt - 1) * (1 + Math.random() / 2));
      if (attempt >= attempts || !isTransient(error) || Date.now() + wait >= deadline) throw error;
      await sleep(wait);
    }
  }
}

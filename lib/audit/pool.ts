/** Ejecuta las tareas con un máximo de `limit` a la vez. `canStart` permite dejar de lanzar nuevas. */
export async function runPool<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
  canStart: () => boolean = () => true
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && canStart()) await task(items[next++]);
  };
  const settled = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker));
  const failed = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
  if (failed) throw failed.reason;
}

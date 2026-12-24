/**
 * Runs at most one task at a time, because the server handles one model request at a time
 * and answers 503 to a second one.
 * - A request made while a task is running waits; a newer request replaces the waiting one.
 * - onSettled is called only for the newest request, never for an outdated one.
 * - cancel() is final: nothing is reported and no new task is started after it.
 */
export function createLatestOnly<Q, R>(
  _run: (query: Q) => Promise<R>,
  _onSettled: (
    query: Q,
    result: { ok: true; value: R } | { ok: false; error: unknown }
  ) => void
): { request(query: Q): void; cancel(): void } {
  throw new Error("Not implemented: createLatestOnly");
}

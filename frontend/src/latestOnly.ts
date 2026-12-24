/**
 * Runs at most one task at a time, because the server handles one model request at a time
 * and answers 503 to a second one.
 * - A request made while a task is running waits; a newer request replaces the waiting one.
 * - onSettled is called only for the newest request, never for an outdated one.
 * - cancel() is final: nothing is reported and no new task is started after it.
 */
export function createLatestOnly<Q, R>(
  run: (query: Q) => Promise<R>,
  onSettled: (
    query: Q,
    result: { ok: true; value: R } | { ok: false; error: unknown }
  ) => void
): { request(query: Q): void; cancel(): void } {
  // Wrapped in an object, so that "no waiting request" differs from any query value.
  let waiting: { query: Q } | null = null;
  let running = false;
  let cancelled = false;

  async function runWaiting() {
    running = true;
    while (waiting !== null && !cancelled) {
      const { query } = waiting;
      waiting = null;
      let result: { ok: true; value: R } | { ok: false; error: unknown };
      try {
        result = { ok: true, value: await run(query) };
      } catch (error) {
        result = { ok: false, error };
      }
      // A newer request or cancel() made this result outdated.
      if (waiting === null && !cancelled) onSettled(query, result);
    }
    running = false;
  }

  return {
    request(query: Q) {
      if (cancelled) return;
      waiting = { query };
      if (!running) void runWaiting();
    },
    cancel() {
      cancelled = true;
    },
  };
}

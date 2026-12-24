import { describe, it, expect, vi } from "vitest";
import { createLatestOnly } from "../latestOnly";

type Result = { ok: true; value: string } | { ok: false; error: unknown };

/** Creates a runner whose tasks finish only when the test calls finish() or fail(). */
function setup() {
  const running = new Map<string, { resolve(value: string): void; reject(error: Error): void }>();
  const run = vi.fn(
    (query: string) =>
      new Promise<string>((resolve, reject) => {
        running.set(query, { resolve, reject });
      })
  );
  const onSettled = vi.fn<(query: string, result: Result) => void>();
  const runner = createLatestOnly(run, onSettled);
  const letPromisesSettle = () => new Promise((resolve) => setTimeout(resolve));

  return {
    runner,
    onSettled,
    startedQueries: () => run.mock.calls.map(([query]) => query),
    async finish(query: string) {
      running.get(query)!.resolve(`result ${query}`);
      await letPromisesSettle();
    },
    async fail(query: string, error: Error) {
      running.get(query)!.reject(error);
      await letPromisesSettle();
    },
  };
}

// Skipped until the implementation in the next commit.
describe.skip("createLatestOnly", () => {
  it("runs one task at a time and skips replaced requests", async () => {
    const { runner, onSettled, startedQueries, finish } = setup();

    runner.request("A");
    runner.request("B");
    runner.request("C");
    expect(startedQueries()).toEqual(["A"]);

    await finish("A");
    expect(startedQueries()).toEqual(["A", "C"]);
    expect(onSettled).not.toHaveBeenCalled();

    await finish("C");
    expect(startedQueries()).toEqual(["A", "C"]);
    expect(onSettled.mock.calls).toEqual([["C", { ok: true, value: "result C" }]]);
  });

  it("ignores the error of an outdated task and runs the waiting one", async () => {
    const { runner, onSettled, startedQueries, finish, fail } = setup();

    runner.request("A");
    runner.request("B");
    await fail("A", new Error("busy"));
    expect(onSettled).not.toHaveBeenCalled();
    expect(startedQueries()).toEqual(["A", "B"]);

    await finish("B");
    expect(onSettled.mock.calls).toEqual([["B", { ok: true, value: "result B" }]]);
  });

  it("reports the error of the newest request and accepts a new one", async () => {
    const { runner, onSettled, finish, fail } = setup();
    const error = new Error("busy");

    runner.request("A");
    await fail("A", error);
    expect(onSettled.mock.calls).toEqual([["A", { ok: false, error }]]);

    runner.request("B");
    await finish("B");
    expect(onSettled).toHaveBeenCalledTimes(2);
    expect(onSettled).toHaveBeenLastCalledWith("B", { ok: true, value: "result B" });
  });

  it.each(["success", "error"])("reports no %s after cancel", async (ending) => {
    const { runner, onSettled, finish, fail } = setup();

    runner.request("A");
    runner.cancel();
    await (ending === "success" ? finish("A") : fail("A", new Error("busy")));

    expect(onSettled).not.toHaveBeenCalled();
  });

  it("does not start the waiting task after cancel", async () => {
    const { runner, onSettled, startedQueries, finish } = setup();

    runner.request("A");
    runner.request("B");
    runner.cancel();
    await finish("A");

    expect(startedQueries()).toEqual(["A"]);
    expect(onSettled).not.toHaveBeenCalled();
  });

  it("ignores requests made after cancel", () => {
    const { runner, startedQueries } = setup();

    runner.cancel();
    runner.request("A");

    expect(startedQueries()).toEqual([]);
  });
});

// Copyright 2026 the AAI authors. MIT license.
/**
 * The eval engine's `ctx.step` under the step's own retry policy.
 *
 * The decision is the replay engine's (`workflow/replay/retry-policy.ts`), so
 * what is pinned here is the eval engine's half: that it CALLS that decision
 * for every budget (`maxAttempts`, `FatalError`, `maxWaits`), that `stepInfo()`
 * reports the attempt a body is really on — a body with a last-chance branch is
 * measured on its primary path unless it fails — and that each step's attempts
 * land on the run record where a case can assert on them.
 */

import { workflow } from "@alexkroman1/aai";
import { stepInfo, stepReport } from "@alexkroman1/aai/step";
import { FatalError, RetryableError } from "@alexkroman1/aai/step-errors";
import { omitUndefined } from "@alexkroman1/aai/utils";
import { afterEach, describe, expect, test } from "vitest";
import { createEvalWorkflowEngine, type EvalWorkflowEngine } from "./workflow-engine.ts";
import type { EvalRunRecord, EvalWorkflowEngineOptions } from "./workflow-engine-types.ts";

/** Released after every test — the slots this publishes are process-global. */
let engine: EvalWorkflowEngine | undefined;

afterEach(async () => {
  await engine?.release();
  engine = undefined;
});

/** One step that throws `failures[n]` on its n-th attempt, then returns. */
function flaky(failures: readonly Error[], options?: { maxAttempts?: number; maxWaits?: number }) {
  return workflow({
    run: async (_input: Record<string, unknown>, ctx) => {
      let calls = 0;
      return await ctx.step(
        "flaky",
        () => {
          const info = stepInfo();
          const failure = failures[calls];
          calls += 1;
          if (failure !== undefined) throw failure;
          return { calls, attempt: info?.attempt, last: info?.isLastAttempt };
        },
        options,
      );
    },
  });
}

/** Run `def` once on a fresh engine and hand back its settled record. */
async function runOnce(
  def: ReturnType<typeof flaky>,
  options?: Pick<EvalWorkflowEngineOptions, "retries" | "retryDelays">,
): Promise<EvalRunRecord> {
  engine = createEvalWorkflowEngine({
    workflows: { def },
    env: {},
    ...omitUndefined(options ?? {}),
  });
  const record = engine.record(await engine.adapter.start("def", [{}]));
  // A plain throw, not `expect.fail`: an assertion in a helper is
  // `noMisplacedAssertion`, which reads the callee identifier.
  if (record === undefined) throw new Error("the engine did not record the run it started");
  await record.settled;
  return record;
}

describe("ctx.step retries under the step's own policy", () => {
  test("a step that succeeds first time is on attempt 1 of the DEFAULT ceiling, not its last", async () => {
    const record = await runOnce(flaky([]));
    expect(record.output).toEqual({ calls: 1, attempt: 1, last: false });
    expect(record.steps).toEqual([
      { name: "flaky", key: "flaky#0", status: "ok", attempts: 1, waits: 0, retried: [] },
    ]);
  });

  test("a thrown error is retried, and the retry is narrated and recorded", async () => {
    const record = await runOnce(flaky([new Error("blip")], { maxAttempts: 2 }));
    expect(record.status).toBe("completed");
    // The second attempt of two IS the last, which is when a body degrades.
    expect(record.output).toEqual({ calls: 2, attempt: 2, last: true });
    expect(record.steps[0]).toMatchObject({ attempts: 2, retried: ["blip"], status: "ok" });
    expect(record.reported).toEqual(["Step flaky failed on attempt 1 of 2, retrying in 0ms: blip"]);
  });

  test("the attempt budget is a ceiling: the last failure is the run's", async () => {
    const record = await runOnce(
      flaky([new Error("one"), new Error("two"), new Error("three")], { maxAttempts: 2 }),
    );
    expect(record.status).toBe("failed");
    expect(record.error?.message).toBe("two");
    expect(record.steps[0]).toMatchObject({ attempts: 2, retried: ["one"], status: "failed" });
  });

  test("a FatalError fails at once", async () => {
    const record = await runOnce(flaky([new FatalError("no readable text")]));
    expect(record.status).toBe("failed");
    expect(record.steps[0]).toMatchObject({ attempts: 1, retried: [], status: "failed" });
  });

  test("a Retry-After under maxWaits is waited out WITHOUT spending an attempt", async () => {
    const limited = () => new RetryableError("rate limited", { retryAfter: 20_000 });
    const record = await runOnce(flaky([limited(), limited()], { maxAttempts: 1, maxWaits: 2 }));
    // One attempt allowed, and the body still got there: the waits were free.
    expect(record.output).toEqual({ calls: 3, attempt: 1, last: true });
    expect(record.steps[0]).toMatchObject({ attempts: 1, waits: 2, status: "ok" });
    expect(record.reported[0]).toMatch(/^Step flaky was asked to retry in \d+ms \(wait 1 of 2/);
  });

  test("a Retry-After with no maxWaits spends an attempt like any failure", async () => {
    const record = await runOnce(
      flaky([new RetryableError("rate limited", { retryAfter: 20_000 })], { maxAttempts: 1 }),
    );
    expect(record.status).toBe("failed");
    expect(record.steps[0]).toMatchObject({ attempts: 1, waits: 0 });
  });

  test('"record" skips a long Retry-After; "wait" really waits it out', async () => {
    const started = Date.now();
    await runOnce(
      flaky([new RetryableError("rate limited", { retryAfter: 20_000 })], { maxWaits: 1 }),
    );
    expect(Date.now() - started).toBeLessThan(5000);

    const waited = Date.now();
    const record = await runOnce(
      flaky([new RetryableError("rate limited", { retryAfter: 50 })], { maxWaits: 1 }),
      { retryDelays: "wait" },
    );
    expect(record.status).toBe("completed");
    expect(Date.now() - waited).toBeGreaterThanOrEqual(40);
  });

  test("retries: false runs a step once, on its first-and-last attempt", async () => {
    expect((await runOnce(flaky([]), { retries: false })).output).toEqual({
      calls: 1,
      attempt: 1,
      last: true,
    });
    const failed = await runOnce(flaky([new Error("blip")]), { retries: false });
    expect(failed.status).toBe("failed");
    expect(failed.steps[0]).toMatchObject({ attempts: 1, retried: [] });
  });

  test("a refused maxWaits is the call's verdict, not an attempt", async () => {
    const record = await runOnce(flaky([], { maxWaits: 1.5 }));
    expect(record.error?.message).toMatch(/maxWaits must be a non-negative integer/);
    expect(record.steps).toEqual([]);
  });

  test("stepInfo answers the step's own name and key, and nothing outside a step", async () => {
    const seen: unknown[] = [];
    const def = workflow({
      run: async (_input: Record<string, unknown>, ctx) => {
        seen.push(stepInfo());
        await ctx.step("a", () => seen.push(stepInfo()?.key));
        await ctx.step("a", () => seen.push(stepInfo()?.key));
        await stepReport("done");
        return seen;
      },
    });
    engine = createEvalWorkflowEngine({ workflows: { def }, env: {} });
    const record = engine.record(await engine.adapter.start("def", [{}]));
    await record?.settled;
    expect(record?.output).toEqual([undefined, "a#0", "a#1"]);
    expect(record?.steps.map((step) => step.key)).toEqual(["a#0", "a#1"]);
  });
});

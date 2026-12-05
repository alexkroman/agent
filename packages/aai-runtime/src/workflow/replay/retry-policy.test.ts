// Copyright 2026 the AAI authors. MIT license.
import { FatalError, RetryableError } from "@alexkroman1/aai/step-errors";
import { describe, expect, test } from "vitest";
import {
  assertMaxWaits,
  type Budgets,
  decideRetry,
  MAX_IN_PROCESS_RETRY_MS,
  type RetryPolicy,
} from "./retry-policy.ts";

const policy = (over: Partial<RetryPolicy> = {}): RetryPolicy => ({
  name: "fetch",
  maxAttempts: 3,
  ...over,
});
const spent = (tries: number, waits = 0): Budgets => ({ tries, waits });

describe("decideRetry", () => {
  test("a plain failure is retried while tries remain, then fails", () => {
    expect(decideRetry(policy(), spent(1), new Error("boom"))).toEqual({
      kind: "retry",
      attempt: 1,
      delayMs: 0,
    });
    expect(decideRetry(policy(), spent(3), new Error("boom"))).toEqual({ kind: "fail" });
  });

  test("a FatalError fails at once, whatever is left", () => {
    expect(decideRetry(policy(), spent(1), new FatalError("no"))).toEqual({ kind: "fail" });
  });

  test("a named Retry-After is a wait under maxWaits and hands the try back", () => {
    const budgets = spent(1);
    const err = new RetryableError("429", { retryAfter: 1000 });
    const decision = decideRetry(policy({ maxWaits: 1 }), budgets, err);
    expect(decision).toMatchObject({ kind: "wait", attempt: 1, taken: 1, max: 1 });
    expect(budgets).toEqual({ tries: 0, waits: 1 });
    // The waits are spent: the same failure now costs a try.
    budgets.tries = 1;
    expect(decideRetry(policy({ maxWaits: 1 }), budgets, err)).toMatchObject({ kind: "retry" });
  });

  test("without maxWaits a Retry-After is an ordinary retry, its delay clamped", () => {
    const err = new RetryableError("429", { retryAfter: 10 * 60_000 });
    const decision = decideRetry(policy(), spent(1), err);
    expect(decision.kind).toBe("retry");
    expect(decision.kind === "retry" && decision.delayMs).toBe(MAX_IN_PROCESS_RETRY_MS);
  });
});

describe("assertMaxWaits", () => {
  test("accepts unset or a non-negative integer, refuses the rest", () => {
    expect(() => assertMaxWaits("s", undefined)).not.toThrow();
    expect(() => assertMaxWaits("s", 0)).not.toThrow();
    expect(() => assertMaxWaits("s", 1.5)).toThrow(RangeError);
    expect(() => assertMaxWaits("s", -1)).toThrow(/maxWaits must be a non-negative integer/);
  });
});

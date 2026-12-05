// Copyright 2026 the AAI authors. MIT license.
import { agent } from "@alexkroman1/aai";
import { describe, expect, test } from "vitest";
import { type EvalSuiteFrame, runningEvalSuite, withEvalSuite } from "./_suite-frame.ts";

const frameFor = (name: string): EvalSuiteFrame => ({
  agent: agent({ name }),
  env: { NAME: name },
});

describe("the running eval suite frame", () => {
  test("is absent outside a case", () => {
    expect(runningEvalSuite()).toBeUndefined();
  });

  test("is the frame the body runs in, across an await, and gone afterwards", async () => {
    const frame = frameFor("a");
    const seen = await withEvalSuite(frame, async () => {
      await Promise.resolve();
      return runningEvalSuite();
    });
    expect(seen).toBe(frame);
    expect(runningEvalSuite()).toBeUndefined();
  });

  test("concurrent bodies each read their own suite", async () => {
    const a = frameFor("a");
    const b = frameFor("b");
    const [seenA, seenB] = await Promise.all([
      withEvalSuite(a, async () => {
        await Promise.resolve();
        return runningEvalSuite();
      }),
      withEvalSuite(b, async () => {
        await Promise.resolve();
        return runningEvalSuite();
      }),
    ]);
    expect(seenA).toBe(a);
    expect(seenB).toBe(b);
  });

  test("a nested suite shadows the outer one only inside its body", async () => {
    const outer = frameFor("outer");
    const inner = frameFor("inner");
    await withEvalSuite(outer, async () => {
      const nested = await withEvalSuite(inner, async () => runningEvalSuite());
      expect(nested).toBe(inner);
      expect(runningEvalSuite()).toBe(outer);
    });
  });
});

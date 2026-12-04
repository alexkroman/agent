// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createRunSnapshot } from "./testing-workflows.ts";
import { type AnyWorkflowDef, workflow } from "./workflow.ts";
import {
  declaredWorkflowName,
  isRunOf,
  recordWorkflowNames,
  workflowNameOf,
} from "./workflow-names.ts";

function def(): AnyWorkflowDef {
  return workflow({
    description: "a def",
    input: z.object({}),
    run: async () => ({ ok: true }),
  });
}

describe("workflowNameOf", () => {
  test("answers undefined for a def no lowering has recorded", () => {
    expect(workflowNameOf(def())).toBeUndefined();
  });

  test("records the key of the lowering, first key winning within one map", () => {
    const shared = def();
    recordWorkflowNames({ first: shared, second: shared });
    expect(workflowNameOf(shared)).toBe("first");
  });

  test("a later lowering renames a def it holds under another key", () => {
    const d = def();
    recordWorkflowNames({ old: d });
    recordWorkflowNames({ renamed: d });
    expect(workflowNameOf(d)).toBe("renamed");
  });
});

describe("declaredWorkflowName", () => {
  test("trusts the recorded name only when the map agrees with it", () => {
    const d = def();
    recordWorkflowNames({ recorded: d });
    expect(declaredWorkflowName({ recorded: d }, d)).toBe("recorded");
    // The same def under another key in THIS map: the map wins over the record.
    expect(declaredWorkflowName({ local: d }, d)).toBe("local");
  });

  test("scans an unlowered map, first key winning, and answers undefined for a stranger", () => {
    const a = def();
    const b = def();
    expect(declaredWorkflowName({ a, b }, b)).toBe("b");
    expect(declaredWorkflowName({ twice: a, again: a }, a)).toBe("twice");
    expect(declaredWorkflowName({ a }, b)).toBeUndefined();
  });
});

describe("isRunOf", () => {
  const call = workflow({
    description: "call",
    input: z.object({}),
    run: async () => ({ said: "hello" }),
  });
  const announce = workflow({ description: "announce", run: async () => 1 });
  recordWorkflowNames({ call, announce });

  test("matches a run by the name its def was declared under, and narrows its output", () => {
    const run = createRunSnapshot({
      workflow: "call",
      status: "completed",
      output: { said: "hi" },
    });
    expect(isRunOf(run, call)).toBe(true);
    expect(isRunOf(run, announce)).toBe(false);
    expect(isRunOf(undefined, call)).toBe(false);
    if (isRunOf(run, call) && run.status === "completed") {
      const said: string = run.output.said;
      expect(said).toBe("hi");
    }
  });

  test("follows a rename of the declared key", () => {
    const d = workflow({ description: "renamed", run: async () => 0 });
    recordWorkflowNames({ before: d });
    recordWorkflowNames({ after: d });
    expect(isRunOf(createRunSnapshot({ workflow: "after" }), d)).toBe(true);
    expect(isRunOf(createRunSnapshot({ workflow: "before" }), d)).toBe(false);
  });

  test("throws for a def no agent declares, rather than answering a silent false", () => {
    expect(() => isRunOf(createRunSnapshot(), def())).toThrow(/not declared by any agent/);
  });
});

// Copyright 2025 the AAI authors. MIT license.
import { describe, expect, vi } from "vitest";
import { buildAgentBundle, createWorkerEvaluator, evalWorkerBundle } from "./_bundler.ts";
import { linkSdkNodeModules, test } from "./_test-utils.ts";

// 30s, not the 5s default — the same reason `_dev-server-restart.test.ts`
// raises its own. Every `evaluate()` here writes a real file to a tmpdir and
// ESM-imports it, so these are filesystem+loader tests wearing the clothes of
// unit tests. Standalone they finish in tens of milliseconds; under a full
// `turbo run test` the eight package suites contend for CPU and this suite
// timed out at 5s mid-import. A generous ceiling costs nothing on the happy
// path, because a test that passes still returns as soon as the import
// settles — the timeout only decides how long a genuinely stuck one hangs.
vi.setConfig({ testTimeout: 30_000 });

describe("createWorkerEvaluator", () => {
  test("byte-identical code returns the cached result without re-import", async () => {
    const evaluate = createWorkerEvaluator();
    const code = `export default { name: "memo-test", tools: {} };`;
    const first = await evaluate(code);
    const second = await evaluate(code);
    // Same object reference — a fresh import would produce a new object.
    expect(second).toBe(first);
    expect(first.name).toBe("memo-test");
  });

  test("changed code re-evaluates and returns the new AgentDef", async () => {
    const evaluate = createWorkerEvaluator();
    const first = await evaluate(`export default { name: "memo-v1", tools: {} };`);
    const second = await evaluate(`export default { name: "memo-v2", tools: {} };`);
    expect(second).not.toBe(first);
    expect(second.name).toBe("memo-v2");
  });

  test("invalid exports still throw and are not cached", async () => {
    const evaluate = createWorkerEvaluator();
    const bad = "export const notDefault = 42;";
    await expect(evaluate(bad)).rejects.toThrow("agent.ts must export default");
    // Failure was not memoized as a success.
    await expect(evaluate(bad)).rejects.toThrow("agent.ts must export default");
  });
});

describe("evalWorkerBundle prints a module-evaluation warning once per process", () => {
  test("the same line from a second import of the same worker is dropped", async () => {
    // The failure this pins: `aai build` evaluates the worker twice (the
    // vendor pre-build, then the full build), and `withWorkflows`' name-clash
    // warning — printed by the bundle's own SDK copy as the module evaluates —
    // came out twice. The SDK cannot dedupe across copies; this process can.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const code = [
        `console.warn('workflows/digest.ts default-exports a workflow, but agent({ workflows }) declares a different "digest".');`,
        `console.warn("another line, printed once too");`,
        `export default { name: "warns", tools: {} };`,
      ].join("\n");
      await evalWorkerBundle(code);
      await evalWorkerBundle(code);
      expect(warn.mock.calls.map(([line]) => line)).toEqual([
        'workflows/digest.ts default-exports a workflow, but agent({ workflows }) declares a different "digest".',
        "another line, printed once too",
      ]);
      // And `console.warn` is the caller's again once the import has settled.
      console.warn("after");
      expect(warn).toHaveBeenLastCalledWith("after");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("buildAgentBundle", () => {
  test("throws when no agent.ts found", async ({ tmpDir: dir }) => {
    await linkSdkNodeModules(dir);
    await expect(buildAgentBundle(dir)).rejects.toThrow("agent.ts");
  });
});

describe("evalWorkerBundle", () => {
  test("evaluates a worker bundle without touching the filesystem", async () => {
    const agent = await evalWorkerBundle(
      `export default { name: "evaled", systemPrompt: "p", greeting: "g", tools: {} };`,
    );
    expect(agent.name).toBe("evaled");
  });
});

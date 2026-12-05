// Copyright 2026 the AAI authors. MIT license.
/**
 * The guest's `run_code` and the eval's `createVmRunCode` answer the SAME
 * thing for every row of the SDK's parity table (#1831's snippets): an eval
 * executor that answers differently measures the harness, not the agent.
 *
 * Here because this package can import both — its own executor, and
 * `@alexkroman1/aai-runtime/eval` (a test-only use; the harness carries no
 * runtime copy). The self-hosted Deno executor runs the same table in
 * `aai-cli`'s `_run-code-deno.scenario.test.ts`, which needs a real `deno`.
 */
import { parityTimeoutMs, RUN_CODE_PARITY_CASES } from "@alexkroman1/aai/host-internal";
import { createVmRunCode } from "@alexkroman1/aai-runtime/eval";
import { describe, expect, test } from "vitest";
import { runCode } from "./trial.ts";

describe("run_code parity: guest worker and eval vm", () => {
  test("the table is not empty", () => {
    expect(RUN_CODE_PARITY_CASES.length).toBeGreaterThan(10);
  });

  test.each(RUN_CODE_PARITY_CASES.map((row) => [row.name, row] as const))(
    "%s",
    async (_name, row) => {
      const timeoutMs = parityTimeoutMs(row);
      const [guest, vm] = await Promise.all([
        runCode(row.code, timeoutMs),
        createVmRunCode({ timeoutMs })(row.code),
      ]);
      expect(guest).toEqual(row.expected);
      expect(vm).toEqual(guest);
    },
  );
});

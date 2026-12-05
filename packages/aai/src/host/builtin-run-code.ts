// Copyright 2025 the AAI authors. MIT license.
/**
 * The `run_code` builtin.
 *
 * run_code executes untrusted JavaScript, so it only ever runs behind an
 * isolation boundary that some HOST supplies as `RuntimeOptions.runCode`, and
 * never in the host process itself. There are two:
 *
 * - **The platform.** The guest harness passes its in-sandbox executor, and
 *   the Modal container is the boundary. Code runs with the same authority as
 *   the rest of the sandboxed agent (open egress, filesystem, env) — nothing
 *   more; an escape lands in a container that is already confined.
 * - **Self-hosted, opt-in.** `aai dev` and `aai start` pass a zero-permission
 *   Deno executor when the process env says `AAI_RUN_CODE=deno`: each snippet
 *   is its own `deno` process with no `--allow-*` flag, so no network, file,
 *   env, subprocess, FFI or sys access (`aai-cli`'s `_run-code-deno.ts`).
 *
 * Without an executor — a self-hosted server that did not opt in, or has no
 * `deno` — this refuses ({@link RUN_CODE_REFUSAL}) rather than evaluating
 * attacker-influenceable code in the host process.
 */

import { z } from "zod";
import type { ToolDef } from "../sdk/types.ts";

/** Isolated executor backing the run_code builtin (see the module doc). */
export type RunCodeExecutor = (code: string) => Promise<string | { error: string }>;

/**
 * What `run_code` answers when no executor was supplied — the sentence the
 * model reads off-platform.
 *
 * A constant rather than a literal in `execute` because it has a READER: the
 * eval harness (`@alexkroman1/aai-runtime/eval`'s `runCodeOutput`) has to tell a
 * refusal from a result, and four template evals had re-typed a fragment of
 * this sentence as a regex — which means a rewording here would have passed
 * every one of them against a refusal. The reader imports this; nothing
 * re-spells it.
 */
export const RUN_CODE_REFUSAL =
  "run_code is only available in the sandboxed runtime and cannot run in this environment.";

/**
 * What a `run_code` executor answers when the code ran and printed nothing —
 * the sentence the model reads instead of an empty string.
 *
 * One definition for every executor (the guest's worker, the self-hosted Deno
 * one, the eval's `createVmRunCode`), because a template's prompt and its tests
 * reason about this exact text: an eval executor that answered `""` here could
 * not check the rule against what the deployed model reads.
 */
export const RUN_CODE_NO_OUTPUT = "Code ran successfully (no output)";

/**
 * Wall-clock cap for one `run_code` execution, in milliseconds. The guest
 * enforces it by terminating the worker thread the code runs in
 * (`aai-guest-core`'s `trial.ts`); the Deno and eval executors default to it so
 * a snippet is held to the deployed budget everywhere.
 */
export const RUN_CODE_TIMEOUT_MS = 5000;

/**
 * Characters of console output one `run_code` call keeps; past it the rest is
 * dropped and the output ends with {@link runCodeTruncationNote}. Counted as
 * each line is logged, so a logging loop cannot balloon the executor's heap.
 */
export const RUN_CODE_OUTPUT_MAX_CHARS = 100_000;

/** The line a `run_code` output ends with once it passed `maxChars`. */
export function runCodeTruncationNote(maxChars: number): string {
  return `[output truncated at ${maxChars} characters]`;
}

const runCodeParams = z.object({
  code: z.string().describe("JavaScript code to execute. Use console.log() for output."),
});

export function createRunCode(
  runCode?: RunCodeExecutor,
): ToolDef<typeof runCodeParams> & { guidance: string } {
  return {
    guidance:
      "You MUST use the run_code tool for ANY question involving math, counting, calculations, " +
      "data processing, or code. NEVER do mental math or recite code verbally. " +
      "run_code executes JavaScript (not Python). Always write JavaScript.",
    description:
      "Execute JavaScript code in a sandbox and return the output. Use this for calculations, data transformations, string manipulation, or any task that benefits from running code. Output is captured from console.log().",
    inputSchema: runCodeParams,
    async execute({ code }) {
      if (!runCode) return { error: RUN_CODE_REFUSAL };
      return await runCode(code);
    },
  };
}

// Copyright 2026 the AAI authors. MIT license.
/**
 * A `run_code` executor for an EVAL, backed by `node:vm`.
 *
 * The `run_code` builtin refuses unless the host supplies a
 * {@link RunCodeExecutor}: a deployed agent runs it only inside the Modal
 * Sandbox, the container is the security boundary, and off-platform there is
 * none — so declining beats evaluating model-written JavaScript in the host
 * process. That is right, and it left every template whose whole subject is
 * "does this agent ANSWER by running code" able to assert the CALL and never the
 * answer: a `toBeDefined()` on the result is satisfied by the refusal string
 * itself.
 *
 * So four template evals — `code-interpreter-agent`, `entertainment-picks-agent` and the two
 * starters since removed as near-duplicates (`math-buddy`,
 * `personal-finance`) — each wrote the same eleven lines: a `runInNewContext`
 * with a capturing `console.log`, a one-second timeout, and `errorMessage` on
 * the throw. Byte-identical in all four, comment included. This is that, once,
 * and the survivors call it.
 *
 * **They did not, for a while, and the gap was invisible.** This module shipped
 * with its argument written and the four copies left in place, so the dedupe
 * existed and had no consumer — a state no gate can see: `knip` counts the
 * barrel re-export as a use, and the template-coverage ratchet records an
 * unexercised export without judging it. An extraction is finished when the
 * copies are GONE, not when the replacement compiles.
 *
 * **It runs a snippet the way the guest does**, because an executor that
 * differs measures the harness instead of the agent: the copies ran the code as
 * a script (so `await` was a `SyntaxError`), captured `console.log` alone (so
 * `console.error` threw), printed nothing for a silent snippet where the
 * deployed model reads "Code ran successfully (no output)", and allowed one
 * second against the guest's five. The budgets and the sentences are the SDK's
 * (`@alexkroman1/aai/host-internal`), the same constants the guest's worker and
 * the self-hosted Deno executor answer with.
 *
 * **The wrong version was easy to write two ways**, and both were in the copies:
 *
 * 1. **Forgetting the timeout.** `runInNewContext(code, sandbox)` with no
 *    `timeout` lets `while (true) {}` from a model hang the case to the suite
 *    deadline, which reads as a broken harness rather than as a model that
 *    emitted a loop. It is a REQUIRED-by-default here, not an option a copy can
 *    omit.
 * 2. **Letting the throw escape.** A `SyntaxError` from generated code is a
 *    finding about the model, not a failure of the eval, and the builtin's own
 *    contract says so — its return type admits `{ error }` precisely so a
 *    failed evaluation goes BACK to the model, which may then fix it. A copy
 *    that let the throw propagate would fail the case on the agent's first typo.
 *
 * **It is NOT a sandbox and does not pretend to be one.** `node:vm` is an
 * isolation boundary for *accidents*, not for adversaries — a context can reach
 * the host realm through any object handed into it, so `globals` is the one knob
 * and everything in it is a capability grant. A deployed agent still gets the
 * refusal; this exists so a developer's own machine can see what the code
 * printed.
 *
 * @module
 */

import { runInNewContext } from "node:vm";
import {
  RUN_CODE_OUTPUT_MAX_CHARS,
  RUN_CODE_TIMEOUT_MS,
  runCodeTruncationNote,
  RUN_CODE_NO_OUTPUT as SHARED_NO_OUTPUT,
} from "@alexkroman1/aai/host-internal";
import { errorMessage } from "@alexkroman1/aai/utils";
import pTimeout from "p-timeout";
import type { RunCodeExecutor } from "../host-agent-options.ts";

/**
 * What a `run_code` executor answers when the code ran and printed nothing:
 * `"Code ran successfully (no output)"`, the sentence a deployed model reads.
 *
 * {@link createVmRunCode} answers it exactly as the guest does, so a case can
 * assert the silent-snippet result against this rather than re-typing it.
 */
export const RUN_CODE_NO_OUTPUT: string = SHARED_NO_OUTPUT;

/**
 * What {@link createVmRunCode} takes.
 *
 * @input
 */
export type VmRunCodeOptions = {
  /**
   * Wall-clock budget for one evaluation, in milliseconds. Defaults to 5000,
   * the guest's own `run_code` budget, so an eval is held to what a deployed
   * agent gets — no stricter and no looser.
   *
   * A `while (true) {}` is a thing a model emits, and without this the case
   * hangs to the suite deadline and reads as a broken harness.
   */
  readonly timeoutMs?: number;
  /**
   * Extra globals the evaluated code may see, merged over the capturing
   * `console`.
   *
   * Every entry is a CAPABILITY GRANT into a context that can reach the host
   * realm through any object it is handed, so add one deliberately. The default
   * is `console` and nothing else, which is what the templates needed and the
   * smallest thing that makes an answer readable.
   */
  readonly globals?: Record<string, unknown>;
};

type Capture = {
  readonly console: Readonly<Record<string, (...args: unknown[]) => void>>;
  text(): string;
};

/**
 * The guest worker's capturing console: every level writes, each argument is
 * `String`-ed, and the kept output stops at the shared character cap with the
 * shared truncation note.
 */
function capturingConsole(): Capture {
  const lines: string[] = [];
  let kept = 0;
  let dropped = false;
  const push = (...args: unknown[]): void => {
    if (dropped) return;
    const line = args.map(String).join(" ");
    if (kept + line.length > RUN_CODE_OUTPUT_MAX_CHARS) {
      lines.push(line.slice(0, Math.max(0, RUN_CODE_OUTPUT_MAX_CHARS - kept)));
      lines.push(runCodeTruncationNote(RUN_CODE_OUTPUT_MAX_CHARS));
      dropped = true;
      return;
    }
    kept += line.length + 1;
    lines.push(line);
  };
  return {
    console: { log: push, info: push, warn: push, error: push, debug: push },
    text: () => lines.join("\n").trim(),
  };
}

/**
 * Build a `run_code` executor that evaluates in a fresh `node:vm` context and
 * answers with whatever the code PRINTED, with the guest's semantics:
 *
 * - the code is the body of an `async` function, so top-level `await` works,
 *   and that function's promise is awaited before the output is read (a `.then`
 *   that logs is captured);
 * - `console.log`/`info`/`warn`/`error`/`debug` are all captured, each argument
 *   formatted with `String` and joined by a space (so an object prints as
 *   `[object Object]`, as it does deployed — a model that wants JSON writes
 *   `JSON.stringify`);
 * - the output is trimmed and capped at the guest's 100,000 characters with its
 *   truncation note, and a snippet that printed nothing answers
 *   {@link RUN_CODE_NO_OUTPUT} rather than `""`.
 *
 * Pass it as `openEvalSession`'s / `describeEval`'s `runCode`, and the cases can
 * assert both halves — that the agent reached for code, and what the code came
 * back with.
 *
 * A throw from the evaluated code (a `SyntaxError`, a `ReferenceError`, a
 * rejected `await`, the timeout) comes back as `{ error }` rather than
 * propagating, so the model is handed its own failure and the case measures
 * what it did next.
 *
 * The timeout interrupts SYNCHRONOUS code (`node:vm`'s own `timeout`) and bounds
 * the wait on a promise that never settles. A busy loop AFTER an `await` runs on
 * the host's microtask queue, where nothing in-process can stop it; the guest
 * runs each call in a worker thread it can terminate.
 *
 * ```ts no-check
 * import { createVmRunCode } from "@alexkroman1/aai-runtime/eval";
 * import { describeEval } from "@alexkroman1/aai-runtime/eval/vitest";
 *
 * describeEval(agentDef, (test) => { … }, { runCode: createVmRunCode() });
 * ```
 */
export function createVmRunCode(options: VmRunCodeOptions = {}): RunCodeExecutor {
  const timeout = options.timeoutMs ?? RUN_CODE_TIMEOUT_MS;
  return async (code) => {
    const captured = capturingConsole();
    try {
      // The code is a function BODY, as in the guest's worker; the newlines
      // keep a trailing `//` comment from swallowing the closing brace.
      const done: unknown = runInNewContext(
        `(async () => {\n${code}\n})()`,
        { console: captured.console, ...options.globals },
        { timeout },
      );
      await pTimeout(Promise.resolve(done), {
        milliseconds: timeout,
        message: `run_code timed out after ${timeout}ms`,
      });
    } catch (err) {
      return { error: errorMessage(err) };
    }
    return captured.text() || RUN_CODE_NO_OUTPUT;
  };
}

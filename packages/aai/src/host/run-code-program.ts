// Copyright 2026 the AAI authors. MIT license.
/**
 * What a `run_code` snippet MEANS, written once for every executor.
 *
 * Three executors run a model's snippet, each behind different plumbing: the
 * guest's worker thread (`aai-guest-core`'s `trial.ts`), the self-hosted
 * zero-permission Deno process (`aai-cli`'s `_run-code-deno.ts`) and the eval's
 * `node:vm` context (`aai-runtime`'s `createVmRunCode`). They used to carry a
 * copy each of the wrapper and the output formatting, and the copies drifted:
 * the eval ran the code as a script (no `await`), captured `console.log` alone
 * and printed `""` for a silent snippet; the Deno one ran it as a module, so an
 * object printed as `{ a: 1 }`, `console.error` went to stderr after every
 * stdout line, and the cap was in bytes. An eval executor that answers
 * differently measures the harness, not the agent (#1831).
 *
 * So the parts that DEFINE the answer live here, and each executor only
 * transports them:
 *
 * - {@link RUN_CODE_CAPTURE_SOURCE} — the program that runs IN the sandbox: the
 *   code as the body of an `async` function, the injected capturing `console`
 *   (`log`/`info`/`warn`/`error`/`debug`, `args.map(String).join(" ")`), the
 *   character cap counted as each line is logged, and the error message of a
 *   throw. A SOURCE STRING, because it has to be evaluated inside each sandbox's
 *   own realm — a worker's isolate, a Deno process, a vm context — and the guest
 *   harness ships as one bundled file with no second module to load.
 * - {@link RUN_CODE_WORKER_SOURCE}, {@link runCodeDenoProgram} and
 *   {@link RUN_CODE_CONTEXT_PROGRAM} — that program wrapped for each transport.
 *   Only how the input gets in and the result gets out differs.
 * - {@link runCodeAnswer} — the host half: the captured lines joined by
 *   newlines and trimmed, {@link RUN_CODE_NO_OUTPUT} for nothing, `{ error }`
 *   for a throw.
 * - {@link runCodeTimeoutMessage} — what the deadline answers, whichever
 *   mechanism enforced it.
 *
 * What stays with each executor is what its sandbox genuinely needs: how the
 * deadline is enforced (terminate the worker, kill the process group, vm's
 * `timeout` plus a bound on the wait), and the Deno process's argv, env and
 * stdout framing.
 *
 * `RUN_CODE_PARITY_CASES` is the table every executor's spec runs, so a change
 * here or in one transport that changes an answer fails in each of them.
 *
 * @internal Not part of the published API surface.
 *
 * @module
 */

import { isRecord } from "../sdk/is-record.ts";
import {
  RUN_CODE_NO_OUTPUT,
  RUN_CODE_OUTPUT_MAX_CHARS,
  RUN_CODE_TIMEOUT_MS,
  runCodeTruncationNote,
} from "./builtin-run-code.ts";

/**
 * `describeThrown(err)`, as source: the text a thrown value is answered with,
 * and it never throws. `String(err)` itself throws for a value with no
 * primitive form (`Object.create(null)`, a revoked proxy), and a throw there
 * would reject the capture — Deno then wrote no result at all and the worker's
 * handler threw again — so each step falls back to the next: the message (for
 * an `Error`, by brand), `String`, `Object.prototype.toString`, a fixed line.
 */
const DESCRIBE_THROWN = `function describeThrown(err) {
    try {
      const isError = err instanceof Error || Object.prototype.toString.call(err) === "[object Error]";
      return isError ? String(err.message) : String(err);
    } catch {
      try {
        return Object.prototype.toString.call(err);
      } catch {
        return "a thrown value that cannot be printed";
      }
    }
  }`;

/**
 * The sandbox-side program, as the source of one function expression:
 * `(code, maxChars, truncationNote) => Promise<{ output: string[], error? }>`.
 *
 * Plain ES2020 with no free variable but the realm's own builtins, so it means
 * the same in a worker, a Deno module and a vm context. It never rejects: a
 * throw from the code — a `SyntaxError` from compiling it included — comes back
 * as `error`, with whatever was printed before it.
 *
 * - The code is compiled with `new Function`, never spliced into this source,
 *   so a quote in it cannot end this program; the trailing newline keeps a
 *   final `// comment` from swallowing the closing brace.
 * - `console` is a PARAMETER, not a patched global, so concurrent calls in one
 *   realm cannot clobber each other.
 * - The cap is applied as each line is logged, so a logging loop cannot grow
 *   the sandbox's heap: `kept` counts each kept line plus its newline, the line
 *   that crosses `maxChars` is cut to fit, and the note ends the output.
 * - An error's message is read for anything that IS an `Error`, by brand
 *   (`[object Error]`), so one thrown by a host-realm global in a vm context
 *   reads the same as one from the code; anything else is `String`-ed.
 */
export const RUN_CODE_CAPTURE_SOURCE: string = `async function runCodeCapture(code, maxChars, truncationNote) {
  ${DESCRIBE_THROWN}
  const output = [];
  let kept = 0;
  let dropped = false;
  const push = (...args) => {
    if (dropped) return;
    const line = args.map(String).join(" ");
    if (kept + line.length > maxChars) {
      output.push(line.slice(0, Math.max(0, maxChars - kept)));
      output.push(truncationNote);
      dropped = true;
      return;
    }
    kept += line.length + 1;
    output.push(line);
  };
  const sandboxConsole = { log: push, info: push, warn: push, error: push, debug: push };
  try {
    const body = new Function("console", "return (async () => {\\n" + code + "\\n})();");
    await body(sandboxConsole);
    return { output };
  } catch (err) {
    return { output, error: describeThrown(err) };
  }
}`;

/** What every transport hands {@link RUN_CODE_CAPTURE_SOURCE}. */
export type RunCodeInput = {
  readonly code: string;
  readonly maxChars: number;
  readonly truncationNote: string;
};

/** The input for one snippet, with the shared output cap. */
export function runCodeInput(code: string): RunCodeInput {
  return {
    code,
    maxChars: RUN_CODE_OUTPUT_MAX_CHARS,
    truncationNote: runCodeTruncationNote(RUN_CODE_OUTPUT_MAX_CHARS),
  };
}

/**
 * Holds a worker or a Deno process open until the capture settles. Without
 * it, code awaiting a promise that never settles empties the event loop and
 * the sandbox EXITS without an answer — the guest's worker said "ended without
 * a result", Deno printed its own pending-promise error — while the vm
 * executor, whose loop is the host's, waits to the deadline. With it, every
 * executor answers that snippet with the timeout. Not in the capture itself:
 * in a vm context the interval would be the host's, and outlive a promise
 * that never settles.
 */
const KEEP_ALIVE = "const keepAlive = setInterval(() => {}, 1 << 30);";

/**
 * The guest's worker body, for `runEvalWorker` with a {@link RunCodeInput} as
 * `workerData`. CommonJS, which is what `eval: true` gives. It posts exactly
 * one message: the capture's result.
 */
export const RUN_CODE_WORKER_SOURCE: string = `const { parentPort, workerData } = require("node:worker_threads");
${KEEP_ALIVE}
(${RUN_CODE_CAPTURE_SOURCE})(workerData.code, workerData.maxChars, workerData.truncationNote).then(
  (result) => parentPort.postMessage(result),
  (err) => {
    ${DESCRIBE_THROWN}
    parentPort.postMessage({ output: [], error: describeThrown(err) });
  },
).finally(() => clearInterval(keepAlive));
`;

/**
 * The name a vm context is given its {@link RunCodeInput} under, for
 * {@link RUN_CODE_CONTEXT_PROGRAM}. The program deletes it before the code
 * runs, so the code never sees it.
 */
export const RUN_CODE_CONTEXT_INPUT: string = "__run_code_input";

/**
 * The program for a `node:vm` context whose global {@link RUN_CODE_CONTEXT_INPUT}
 * holds a {@link RunCodeInput}. Its completion value is the capture's promise.
 * Run as a script, so `runInNewContext`'s `timeout` covers the synchronous part
 * of the code — everything up to its first `await`.
 */
export const RUN_CODE_CONTEXT_PROGRAM: string = `(() => {
  const input = globalThis.${RUN_CODE_CONTEXT_INPUT};
  delete globalThis.${RUN_CODE_CONTEXT_INPUT};
  return (${RUN_CODE_CAPTURE_SOURCE})(input.code, input.maxChars, input.truncationNote);
})()`;

/**
 * What prefixes the result frame on a Deno process's stdout. The frame is the
 * LAST thing the program writes; anything before it (a snippet writing to
 * `Deno.stdout` directly, which bypasses the capture as `globalThis.console`
 * bypasses it in the guest's worker) is not part of the answer.
 */
export const RUN_CODE_RESULT_MARKER: string = "\u0000aai-run-code-result\u0000";

/**
 * The whole program a zero-permission `deno run -` reads on stdin for one
 * snippet.
 *
 * The code is in it as a JSON string literal — `JSON.stringify` escapes every
 * quote, backslash, line terminator and lone surrogate, so the literal cannot
 * end early — and the capture compiles it from there; Deno parses only this
 * program. The `Deno` handles the epilogue needs are taken BEFORE the code runs,
 * so a snippet that reassigns `Deno.stdout` or `JSON` cannot break the frame;
 * it is held open until the capture settles (`KEEP_ALIVE`), and it ends with
 * `Deno.exit(0)`, so a dangling timer does not hold the answer to the deadline
 * (the guest's worker is terminated once it answers).
 */
export function runCodeDenoProgram(code: string): string {
  const input = runCodeInput(code);
  return `const out = Deno.stdout;
const write = out.writeSync.bind(out);
const exit = Deno.exit.bind(Deno);
const stringify = JSON.stringify;
const encoder = new TextEncoder();
const answer = (result) => {
  const bytes = encoder.encode("\\n" + ${JSON.stringify(RUN_CODE_RESULT_MARKER)} + stringify(result) + "\\n");
  for (let at = 0; at < bytes.length; ) at += write(bytes.subarray(at));
  clearInterval(keepAlive);
  exit(0);
};
${KEEP_ALIVE}
(${RUN_CODE_CAPTURE_SOURCE})(${JSON.stringify(input.code)}, ${input.maxChars}, ${JSON.stringify(input.truncationNote)}).then(
  answer,
  (err) => {
    ${DESCRIBE_THROWN}
    answer({ output: [], error: describeThrown(err) });
  },
);
`;
}

/**
 * The result frame out of a Deno process's stdout, or `undefined` when the
 * program never wrote one (it was killed, or the code ended the process).
 */
export function readRunCodeResult(stdout: string): unknown {
  const at = stdout.lastIndexOf(RUN_CODE_RESULT_MARKER);
  if (at === -1) return undefined;
  const line = stdout.slice(at + RUN_CODE_RESULT_MARKER.length).split("\n", 1)[0] ?? "";
  try {
    return JSON.parse(line) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The answer a model reads, out of the capture's result — the one formatting
 * every executor applies: the error of a throw, else the captured lines joined
 * by newlines and trimmed, else {@link RUN_CODE_NO_OUTPUT}.
 *
 * Takes `unknown` because the result crossed a thread, a process or a realm:
 * anything that is not the capture's shape answers as an error, never a cast.
 */
export function runCodeAnswer(result: unknown): string | { error: string } {
  if (!isRecord(result)) return { error: "run_code answered nothing readable" };
  const { output, error } = result;
  if (typeof error === "string") return { error };
  const lines = Array.isArray(output) ? output.map(String) : [];
  return lines.join("\n").trim() || RUN_CODE_NO_OUTPUT;
}

/** What every executor answers when a snippet passes its deadline. */
export function runCodeTimeoutMessage(timeoutMs: number): string {
  return `run_code timed out after ${timeoutMs}ms`;
}

/** One row of {@link RUN_CODE_PARITY_CASES}. */
export type RunCodeParityCase = {
  /** What the row checks; the spec's test name. */
  readonly name: string;
  readonly code: string;
  /** The deadline to run it under; the shared default when absent. */
  readonly timeoutMs?: number;
  /** The exact answer every executor owes. */
  readonly expected: string | { readonly error: string };
};

const CAP_LINE = "x".repeat(100);
/** Lines of `CAP_LINE` that fit, each counted with its newline. */
const CAP_KEPT = Math.floor(RUN_CODE_OUTPUT_MAX_CHARS / (CAP_LINE.length + 1));
const PARITY_TIMEOUT_MS = 1000;

/**
 * The snippets of #1831's table, with the answer a deployed model reads for
 * each. Every executor's spec runs all of them and asserts these answers
 * exactly, so the guest, Deno and eval executors cannot drift apart without a
 * spec failing. Test data on a runtime subpath because the three executors sit
 * in three packages that may not import each other.
 */
export const RUN_CODE_PARITY_CASES: readonly RunCodeParityCase[] = [
  {
    name: "top-level await",
    code: "const x = await Promise.resolve(3); console.log(x)",
    expected: "3",
  },
  {
    name: "a microtask that logs after the body returned",
    code: 'Promise.resolve().then(() => console.log("late"))',
    expected: "late",
  },
  {
    name: "every console level, in call order",
    code: 'console.error("e"); console.warn("w"); console.info("i"); console.debug("d"); console.log("l")',
    expected: "e\nw\ni\nd\nl",
  },
  { name: "no print", code: "1 + 1", expected: RUN_CODE_NO_OUTPUT },
  {
    name: "only whitespace printed is no output",
    code: 'console.log("  "); console.log("")',
    expected: RUN_CODE_NO_OUTPUT,
  },
  {
    name: "arrays and objects format with String",
    code: 'console.log([1, 2], { a: 1 }, 7, "x", null, undefined)',
    expected: "1,2 [object Object] 7 x null undefined",
  },
  { name: "a trailing line comment", code: "console.log(1) // done", expected: "1" },
  {
    name: "a throw is the error's message",
    code: 'console.log("before"); throw new Error("boom")',
    expected: { error: "boom" },
  },
  {
    name: "a rejected await",
    code: 'await Promise.reject(new Error("later"))',
    expected: { error: "later" },
  },
  { name: "a thrown non-Error is String-ed", code: 'throw "plain"', expected: { error: "plain" } },
  {
    name: "a thrown value with no string form still answers",
    code: "throw Object.create(null)",
    expected: { error: "[object Object]" },
  },
  {
    name: "a static import is not a function body",
    code: 'import x from "node:fs"; console.log(x)',
    expected: { error: "Cannot use import statement outside a module" },
  },
  {
    name: "an endless loop stops at the deadline",
    code: "while (true) {}",
    timeoutMs: PARITY_TIMEOUT_MS,
    expected: { error: runCodeTimeoutMessage(PARITY_TIMEOUT_MS) },
  },
  {
    name: "a promise that never settles stops at the deadline",
    code: "await new Promise(() => {})",
    timeoutMs: PARITY_TIMEOUT_MS,
    expected: { error: runCodeTimeoutMessage(PARITY_TIMEOUT_MS) },
  },
  {
    name: "output past the cap is cut and ends with the note",
    code: `for (let i = 0; i < 2000; i++) console.log("x".repeat(${CAP_LINE.length}))`,
    expected: [
      ...Array.from({ length: CAP_KEPT }, () => CAP_LINE),
      CAP_LINE.slice(0, RUN_CODE_OUTPUT_MAX_CHARS - CAP_KEPT * (CAP_LINE.length + 1)),
      runCodeTruncationNote(RUN_CODE_OUTPUT_MAX_CHARS),
    ].join("\n"),
  },
];

/** The deadline a parity row runs under. */
export function parityTimeoutMs(row: RunCodeParityCase): number {
  return row.timeoutMs ?? RUN_CODE_TIMEOUT_MS;
}

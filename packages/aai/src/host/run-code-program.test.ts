// Copyright 2026 the AAI authors. MIT license.
/**
 * The shared `run_code` program, run in-process: the vm-context wrapper and
 * the Deno wrapper (under a fake `Deno` global), over every parity row whose
 * answer the PROGRAM decides. The deadline rows are each transport's to
 * enforce, so they run in the executors' own parity specs
 * (`aai-guest-core`'s `run-code-parity.test.ts`, and `aai-cli`'s
 * `_run-code-deno.scenario.test.ts` for a real `deno`).
 */
import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";
import {
  RUN_CODE_NO_OUTPUT,
  RUN_CODE_OUTPUT_MAX_CHARS,
  runCodeTruncationNote,
} from "./builtin-run-code.ts";
import {
  RUN_CODE_CONTEXT_INPUT,
  RUN_CODE_CONTEXT_PROGRAM,
  RUN_CODE_PARITY_CASES,
  RUN_CODE_RESULT_MARKER,
  readRunCodeResult,
  runCodeAnswer,
  runCodeDenoProgram,
  runCodeInput,
  runCodeTimeoutMessage,
} from "./run-code-program.ts";

const PROGRAM_ROWS = RUN_CODE_PARITY_CASES.filter((row) => row.timeoutMs === undefined);

async function inContext(code: string): Promise<string | { error: string }> {
  const done: unknown = runInNewContext(RUN_CODE_CONTEXT_PROGRAM, {
    [RUN_CODE_CONTEXT_INPUT]: runCodeInput(code),
  });
  return runCodeAnswer(await done);
}

/** Run the Deno program in a vm context with a fake `Deno`, and read its stdout. */
async function asDeno(
  code: string,
): Promise<{ answer: string | { error: string }; stdout: string }> {
  const chunks: Uint8Array[] = [];
  const exited = new Promise<number>((resolve) => {
    const Deno = {
      stdout: {
        writeSync(bytes: Uint8Array): number {
          // A short write, so the program's write loop is exercised.
          const n = Math.max(1, Math.min(bytes.length, 4096));
          chunks.push(bytes.slice(0, n));
          return n;
        },
      },
      exit: (exitCode: number) => resolve(exitCode),
    };
    runInNewContext(runCodeDenoProgram(code), { Deno, TextEncoder, setInterval, clearInterval });
  });
  const exitCode = await exited;
  if (exitCode !== 0) throw new Error(`the Deno program exited with ${exitCode}`);
  const stdout = Buffer.concat(chunks).toString("utf8");
  return { answer: runCodeAnswer(readRunCodeResult(stdout)), stdout };
}

describe("the shared run_code program", () => {
  test("the table has rows the program decides and rows the transports do", () => {
    expect(PROGRAM_ROWS.length).toBeGreaterThan(8);
    expect(RUN_CODE_PARITY_CASES.length).toBeGreaterThan(PROGRAM_ROWS.length);
  });

  test.each(PROGRAM_ROWS.map((row) => [row.name, row] as const))(
    "in a vm context: %s",
    async (_name, row) => {
      expect(await inContext(row.code)).toEqual(row.expected);
    },
  );

  test.each(PROGRAM_ROWS.map((row) => [row.name, row] as const))(
    "as the Deno program: %s",
    async (_name, row) => {
      expect((await asDeno(row.code)).answer).toEqual(row.expected);
    },
  );

  test("the code is data in the Deno program: a quote cannot end it", async () => {
    const code = 'console.log("` \\"\\u2028 */ \')"); // ")';
    const { answer } = await asDeno(code);
    expect(answer).toBe("` \"  */ ')");
    expect(runCodeDenoProgram(code)).toContain(JSON.stringify(code));
  });

  test("writes outside the capture precede the frame and are not the answer", async () => {
    const { answer, stdout } = await asDeno(
      'Deno.stdout.writeSync(new TextEncoder().encode("noise\\n")); console.log("kept")',
    );
    expect(stdout.startsWith("noise\n")).toBe(true);
    expect(answer).toBe("kept");
  });

  test("a snippet that reassigns Deno.stdout or JSON cannot break the frame", async () => {
    const { answer } = await asDeno(
      'Deno.stdout = null; Deno.exit = null; JSON.stringify = () => "x"; console.log("ok")',
    );
    expect(answer).toBe("ok");
  });

  test("the vm-context input is gone before the code runs", async () => {
    expect(await inContext(`console.log(typeof globalThis.${RUN_CODE_CONTEXT_INPUT})`)).toBe(
      "undefined",
    );
  });
});

describe("runCodeAnswer", () => {
  test("joins, trims, and answers the sentence for nothing", () => {
    expect(runCodeAnswer({ output: [" a", "b "] })).toBe("a\nb");
    expect(runCodeAnswer({ output: [] })).toBe(RUN_CODE_NO_OUTPUT);
    expect(runCodeAnswer({ output: ["x"], error: "boom" })).toEqual({ error: "boom" });
  });

  test("a shape that is not the capture's is an error, never a cast", () => {
    expect(runCodeAnswer(undefined)).toEqual({ error: "run_code answered nothing readable" });
    expect(runCodeAnswer("text")).toEqual({ error: "run_code answered nothing readable" });
    expect(runCodeAnswer({})).toBe(RUN_CODE_NO_OUTPUT);
  });
});

describe("readRunCodeResult", () => {
  test("reads the last frame, and nothing from stdout without one", () => {
    const frame = (v: unknown) => `\n${RUN_CODE_RESULT_MARKER}${JSON.stringify(v)}\n`;
    expect(readRunCodeResult(`x${frame({ output: ["1"] })}${frame({ output: ["2"] })}`)).toEqual({
      output: ["2"],
    });
    expect(readRunCodeResult("plain output\n")).toBeUndefined();
    expect(readRunCodeResult(`${RUN_CODE_RESULT_MARKER}{not json`)).toBeUndefined();
  });
});

test("the shared sentences", () => {
  expect(runCodeTimeoutMessage(5000)).toBe("run_code timed out after 5000ms");
  expect(runCodeInput("1")).toEqual({
    code: "1",
    maxChars: RUN_CODE_OUTPUT_MAX_CHARS,
    truncationNote: runCodeTruncationNote(RUN_CODE_OUTPUT_MAX_CHARS),
  });
});

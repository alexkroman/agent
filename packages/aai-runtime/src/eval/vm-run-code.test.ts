// Copyright 2026 the AAI authors. MIT license.
/**
 * Two kinds of property. The ones the hand-written copies got right and a fifth
 * copy would be free to get wrong: a throw comes back as `{ error }` for the
 * MODEL to read, and the timeout is not optional. And the guest's `run_code`
 * semantics, one test per row of the table in #1831 — every place the eval
 * executor used to answer differently from what a deployed agent reads.
 */
import {
  RUN_CODE_OUTPUT_MAX_CHARS,
  RUN_CODE_TIMEOUT_MS,
  runCodeTruncationNote,
  RUN_CODE_NO_OUTPUT as SHARED_NO_OUTPUT,
} from "@alexkroman1/aai/host-internal";
import { describe, expect, test } from "vitest";
import { createVmRunCode, RUN_CODE_NO_OUTPUT } from "./vm-run-code.ts";

describe("createVmRunCode", () => {
  test("answers with what the code printed, joined by newlines", async () => {
    const run = createVmRunCode();
    expect(await run("console.log('a'); console.log('b')")).toBe("a\nb");
  });

  test("a throw comes back as { error }, so the model can fix its own code", async () => {
    const answered = await createVmRunCode()("nope()");
    expect(answered).toEqual({ error: expect.stringContaining("nope") });
  });

  test("a rejected await comes back as { error } too", async () => {
    const answered = await createVmRunCode()("await Promise.reject(new Error('later'))");
    expect(answered).toEqual({ error: "later" });
  });

  test("a syntax error is an answer too, never a rejection of the executor", async () => {
    const run = createVmRunCode();
    await expect(run("const = ;")).resolves.toEqual({
      error: expect.stringContaining("Unexpected"),
    });
  });

  test("an infinite loop is bounded by the timeout and reported as an error", async () => {
    // The property that stops a model's `while (true) {}` from hanging the case
    // to the suite deadline, which reads as a broken harness rather than as a
    // finding. 5ms so the spec is fast; the default is the guest's 5000.
    const answered = await createVmRunCode({ timeoutMs: 5 })("while (true) {}");
    expect(answered).toEqual({ error: expect.stringContaining("imed out") });
  });

  test("a promise that never settles is bounded by the same timeout", async () => {
    const answered = await createVmRunCode({ timeoutMs: 5 })("await new Promise(() => {})");
    expect(answered).toEqual({ error: "run_code timed out after 5ms" });
  });

  test("each call gets a FRESH context, so one case cannot seed the next", async () => {
    const run = createVmRunCode();
    await run("globalThis.leaked = 1");
    expect(await run("console.log(typeof globalThis.leaked)")).toBe("undefined");
  });

  test("extra globals are visible, and console stays available beside them", async () => {
    const run = createVmRunCode({ globals: { rate: 1.25 } });
    expect(await run("console.log(2 * rate)")).toBe("2.5");
  });

  test("nothing but console is granted by default", async () => {
    expect(await createVmRunCode()("console.log(typeof process)")).toBe("undefined");
  });
});

describe("createVmRunCode matches the guest's run_code", () => {
  test("top-level await works, because the code is an async function body", async () => {
    const run = createVmRunCode();
    expect(await run("const x = await Promise.resolve(3); console.log(x)")).toBe("3");
  });

  test("the wrapper's promise is awaited, so a .then that logs is captured", async () => {
    const run = createVmRunCode();
    expect(await run("Promise.resolve().then(() => console.log('late'))")).toBe("late");
  });

  test("every console level is captured, in call order", async () => {
    const run = createVmRunCode();
    const code = "console.error('e'); console.warn('w'); console.info('i'); console.debug('d')";
    expect(await run(code)).toBe("e\nw\ni\nd");
  });

  test("a snippet that prints nothing answers the guest's sentence, not ''", async () => {
    expect(await createVmRunCode()("1 + 1")).toBe(RUN_CODE_NO_OUTPUT);
    expect(RUN_CODE_NO_OUTPUT).toBe("Code ran successfully (no output)");
    expect(RUN_CODE_NO_OUTPUT).toBe(SHARED_NO_OUTPUT);
  });

  test("printing only whitespace is no output too, because the output is trimmed", async () => {
    const run = createVmRunCode();
    expect(await run("console.log('  '); console.log('')")).toBe(RUN_CODE_NO_OUTPUT);
    expect(await run("console.log('\\n  x  \\n')")).toBe("x");
  });

  test("arguments format with String and join with a space, as deployed", async () => {
    const run = createVmRunCode();
    expect(await run("console.log([1, 2], { a: 1 }, 7, 'x')")).toBe("1,2 [object Object] 7 x");
  });

  test("the default timeout is the guest's 5000 ms", async () => {
    expect(RUN_CODE_TIMEOUT_MS).toBe(5000);
    // A loop that runs past the old one-second default and inside the guest's
    // budget finishes rather than timing out.
    const code = "const end = Date.now() + 1100; while (Date.now() < end) {} console.log('done')";
    expect(await createVmRunCode()(code)).toBe("done");
  });

  test("output past the guest's cap is cut, and ends with its truncation note", async () => {
    const run = createVmRunCode();
    const text = await run("for (let i = 0; i < 20000; i++) console.log('x'.repeat(10))");
    expect(typeof text).toBe("string");
    const out = text as string;
    expect(RUN_CODE_OUTPUT_MAX_CHARS).toBe(100_000);
    expect(out.endsWith(runCodeTruncationNote(RUN_CODE_OUTPUT_MAX_CHARS))).toBe(true);
    expect(out).toMatch(/\[output truncated at 100000 characters\]$/);
    expect(out.length).toBeLessThan(RUN_CODE_OUTPUT_MAX_CHARS + 200);
  });
});

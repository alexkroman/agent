// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  dialogResultSchema,
  expectDialogOk,
  expectDialogRefused,
  expectToolFailure,
  expectToolOk,
} from "./testing.ts";
import { isToolRefusal, toolFailure, toolRefusal } from "./utils.ts";

/** What a `dialog()` tool answers on success: the value, wrapped in the position. */
const answered = {
  result: { quoted: 42 },
  state: "quote.pending",
  done: false,
  instruction: "Read the quote back.",
};

describe("expectToolOk", () => {
  test("hands back the tool's own value from inside the envelope", () => {
    expect(expectToolOk(answered)).toEqual({ quoted: 42 });
  });

  test("throws NAMING the refusal, which is the whole reason it exists", () => {
    // The cast it replaces reads `.result` off the failure, gets `undefined`,
    // and fails several assertions later on a property of undefined — with the
    // sentence the dialog wrote about what has to happen first thrown away.
    expect(() => expectToolOk(toolFailure("Verify the caller first."))).toThrow(
      "tool refused: Verify the caller first.",
    );
  });

  test("passes a plain tool's own value through, since there is nothing to unwrap", () => {
    expect(expectToolOk({ quoted: 42 })).toEqual({ quoted: 42 });
    expect(expectToolOk(null)).toBeNull();
    expect(expectToolOk("done")).toBe("done");
    expect(expectToolOk([1, 2])).toEqual([1, 2]);
  });

  test("a record that only LOOKS like an envelope is a plain value", () => {
    // `state` and `done` must both be there, typed, before `.result` is read.
    expect(expectToolOk({ result: 1, state: "x" })).toEqual({ result: 1, state: "x" });
    expect(expectToolOk({ result: 1, state: 2, done: true })).toEqual({
      result: 1,
      state: 2,
      done: true,
    });
  });

  test("throws on a plain tool's refusal too", () => {
    expect(() => expectToolOk(toolFailure("No stock."))).toThrow("tool refused: No stock.");
  });

  test("a `result` of undefined is still a result", () => {
    // A gated tool whose execute returns nothing still lands somewhere, and the
    // envelope is what the model reads. `"result" in value` is the test, not
    // truthiness.
    expect(expectToolOk({ result: undefined, state: "done", done: true })).toBeUndefined();
  });
});

describe("expectDialogOk", () => {
  test("keeps where the dialog landed", () => {
    expect(expectDialogOk(answered)).toEqual({
      result: { quoted: 42 },
      state: "quote.pending",
      done: false,
      instruction: "Read the quote back.",
    });
  });

  test("omits the instruction rather than carrying an undefined one", () => {
    // `DialogPosition.instruction` is optional, and a state that declares none
    // must not read as one that declared `undefined`.
    expect(expectDialogOk({ result: 1, state: "start", done: false })).toEqual({
      result: 1,
      state: "start",
      done: false,
    });
  });

  test("refuses the same things `expectToolOk` refuses, since `expectToolOk` is this plus `.result`", () => {
    expect(() => expectDialogOk(toolFailure("No."))).toThrow("tool refused: No.");
    expect(() => expectDialogOk({ state: "start", done: true })).toThrow(
      /Expected a dialog tool result/,
    );
  });
});

describe("expectDialogRefused", () => {
  const refusal = toolFailure(
    'Not available yet: this conversation is at "identifying". Verify the caller first.',
  );

  test("hands back the refusal, so the spec can read the instruction off it", () => {
    expect(expectDialogRefused(refusal)).toBe(refusal);
    expect(expectDialogRefused(refusal, "identifying").error).toMatch(/Verify the caller/);
  });

  test("throws when the gate did NOT hold, naming where the dialog landed", () => {
    // The hand-rolled shape — `expect(isToolFailure(x)).toBe(true)` followed by
    // assertions inside `if (isToolFailure(x))` — passed a SUCCESS through with
    // every assertion after the guard skipped.
    expect(() => expectDialogRefused(answered)).toThrow(
      /Expected the dialog to refuse this call and it answered an object .* — the dialog is at "quote.pending"/,
    );
    expect(() => expectDialogRefused({ quoted: 42 })).toThrow(
      /it answered an object with keys: quoted\./,
    );
  });

  test("throws on a refusal at some OTHER state, quoting it", () => {
    expect(() => expectDialogRefused(refusal, "transferred")).toThrow(
      'Expected a dialog refusal at "transferred" and got: Not available yet',
    );
  });

  test("a failure that is not the gate's sentence is not a dialog refusal", () => {
    expect(() => expectDialogRefused(toolFailure("Order not found."))).toThrow(
      "Expected a dialog refusal and got: Order not found.",
    );
  });
});

describe("dialogResultSchema", () => {
  const Quote = dialogResultSchema(z.object({ quoted: z.number() }));

  test("parses the envelope a `dialog.tool` writes, the author's result inside it", () => {
    expect(Quote.parse(answered)).toEqual(answered);
  });

  test("the instruction is optional, since a state declares one or does not", () => {
    const { instruction: _omitted, ...bare } = answered;
    expect(Quote.parse(bare)).toEqual(bare);
  });

  test("names the envelope field that stopped matching", () => {
    // The whole reason to parse rather than cast: a template that stopped
    // carrying its position fails HERE, on `state`, not two assertions later on
    // a property of `undefined`.
    const noPosition = Quote.safeParse({ result: { quoted: 42 }, done: false });
    expect(noPosition.success).toBe(false);
    expect(noPosition.error?.issues.map((issue) => issue.path)).toEqual([["state"]]);
  });

  test("checks the author's own result through the schema it was handed", () => {
    const wrongShape = Quote.safeParse({ ...answered, result: { quoted: "forty-two" } });
    expect(wrongShape.success).toBe(false);
    expect(wrongShape.error?.issues.map((issue) => issue.path)).toEqual([["result", "quoted"]]);
  });

  test("a refusal is not an envelope, so it does not parse as one", () => {
    expect(Quote.safeParse(toolFailure("Verify the caller first.")).success).toBe(false);
  });
});

describe("expectToolFailure", () => {
  const gated = toolRefusal("persona", "That tool belongs to the billing persona.");

  test("returns the failure, and pins a refusal by its reason rather than its wording", () => {
    expect(expectToolFailure(toolFailure("Order 7 not found."))).toEqual({
      error: "Order 7 not found.",
    });
    expect(expectToolFailure(gated, { reason: "persona" }).reason).toBe("persona");
    expect(expectToolFailure(gated, { error: "billing" })).toBe(gated);
    expect(expectToolFailure(gated, { error: /billing persona\.$/ })).toBe(gated);
  });

  test("throws, naming what came back, when the call did not fail", () => {
    expect(() => expectToolFailure({ id: "ord_1" })).toThrow(
      "Expected a tool failure and got an object with keys: id.",
    );
  });

  test("throws on a different reason, a reasonless failure, or a sentence that does not match", () => {
    expect(() => expectToolFailure(gated, { reason: "dialog" })).toThrow(
      'reason "dialog" and got "persona"',
    );
    expect(() => expectToolFailure(toolFailure("no"), { reason: "persona" })).toThrow(
      "a failure with no reason",
    );
    expect(() => expectToolFailure(gated, { error: "support" })).toThrow(
      "Expected the failure to match support",
    );
  });
});

describe("isToolRefusal", () => {
  test("is true only for a failure carrying a string reason", () => {
    expect(isToolRefusal(toolRefusal("roster", "Nobody by that name."))).toBe(true);
    expect(isToolRefusal(toolFailure("no"))).toBe(false);
    expect(isToolRefusal({ error: "no", reason: 3 })).toBe(false);
    expect(isToolRefusal({ reason: "persona" })).toBe(false);
  });
});

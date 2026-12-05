// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { createMachine } from "xstate";
import { dialog } from "./dialog.ts";
import { expectDialogInstructed } from "./testing-dialog-instructed.ts";

describe("expectDialogInstructed", () => {
  test("passes when every non-final leaf has an effective instruction", () => {
    const call = dialog("call", {
      initial: "working",
      states: {
        working: {
          instruction: "Work the call.",
          initial: "triaging",
          on: { CLOSE: "closed" },
          states: { triaging: { on: { TRIAGED: "triaging" } } },
        },
        closed: { final: true },
      },
    });
    expect(() => expectDialogInstructed(call)).not.toThrow();
  });

  test("holds a machine-form dialog to the rule declaration lets it through", () => {
    const call = dialog(
      "call",
      createMachine({
        initial: "a",
        states: {
          a: { meta: { instruction: "Start." }, on: { GO: "b" } },
          b: { on: { GO: "a" } },
        },
      }),
    );
    expect(() => expectDialogInstructed(call)).toThrow(/Dialog "call" gives no instruction in b —/);
  });

  test("refuses a dialog that gives no instruction anywhere, naming every leaf", () => {
    const tracker = dialog("tracker", {
      initial: "a",
      states: { a: { on: { GO: "b" } }, b: { on: { GO: "a" } } },
    });
    expect(() => expectDialogInstructed(tracker)).toThrow(/gives no instruction in a, b —/);
  });
});

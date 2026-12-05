// Copyright 2026 the AAI authors. MIT license.
/**
 * `expectDialogInstructed`: every place a dialog can rest gives the model an
 * instruction.
 *
 * `dialog()` already refuses a spec-form dialog with a non-final leaf whose
 * effective instruction is `undefined`, once it declares an instruction
 * anywhere — its `instruction` is a typed field, so the check is free. A machine-form dialog's `meta` is free-form, so declaration
 * does not hold it to that rule; this helper does, from a spec, for either form.
 *
 * Framework-agnostic: a throw with the states in its message, like every reader
 * on `@alexkroman1/aai/testing`.
 *
 * @module testing-dialog-instructed
 */

import { assertDialogInstructed } from "./_dialog-graph.ts";
import type { AnyDialog } from "./dialog-handle.ts";

/**
 * Assert that every non-final leaf state of `dialog` has an effective
 * instruction — its own, or a containing state's.
 *
 * Reads `Dialog.states`, so it checks a machine-form dialog the same way
 * `dialog()` checks a spec at declaration, with the same message — and more
 * strictly: declaration lets through a dialog that declares no instruction
 * anywhere (a position tracker), and this does not.
 *
 * @throws Naming the dialog and every leaf left without an instruction.
 *
 * @example
 * ```ts
 * import { dialog } from "@alexkroman1/aai";
 * import { expectDialogInstructed } from "@alexkroman1/aai/testing";
 * import { setup } from "xstate";
 *
 * const claim = dialog(
 *   "claim",
 *   setup({ types: {} as { events: { type: "VERIFIED" } } }).createMachine({
 *     initial: "verifying",
 *     states: {
 *       verifying: {
 *         meta: { instruction: "Verify the policy number." },
 *         on: { VERIFIED: "done" },
 *       },
 *       done: { type: "final" },
 *     },
 *   }),
 * );
 *
 * expectDialogInstructed(claim);
 * ```
 *
 * @public
 */
export function expectDialogInstructed(dialog: AnyDialog): void {
  assertDialogInstructed(dialog.key, dialog.states, true);
}

// Copyright 2026 the AAI authors. MIT license.
/**
 * Read a `tool.completed` event: how the call ended, and what it answered.
 *
 * The event carries the result as a STRING, because it crosses the wire. A
 * hook or a page that wants "did this succeed, and with what" would otherwise
 * parse it, sniff for a failure, and unwrap a `dialog()` tool's envelope by
 * hand — three pieces of the framework's own knowledge restated per reader.
 *
 * @module
 */

import { classifyToolResult } from "./_tool-outcome.ts";
import { isRecord } from "./is-record.ts";
import { safeJsonParse } from "./safe-json-parse.ts";
import type { SessionEvent, ToolOutcome } from "./session-event-map.ts";
import { isToolFailure } from "./utils.ts";

/**
 * What {@link toolOutcomeOf} reads off a `tool.completed` event.
 *
 * @sealed
 * @public
 */
export interface ToolCompletedView {
  /** How the call ended — the event's own `outcome`, or derived for an older event. */
  readonly outcome: ToolOutcome;
  /**
   * The tool's own answer when `outcome` is `"ok"`: the parsed result, taken
   * out of a `dialog()` tool's `{ state, done, result }` envelope, or the
   * string itself when it is not JSON (a truncated result is not). `undefined`
   * for every other outcome.
   */
  readonly value: unknown;
  /**
   * The sentence the model was handed when `outcome` is not `"ok"` — a
   * failure's or refusal's `error`, else the raw result. `undefined` on `"ok"`.
   */
  readonly error: string | undefined;
}

/** A dialog tool's success envelope: its position plus the tool's own `result`. */
function isDialogEnvelope(value: unknown): value is { result: unknown } {
  return (
    isRecord(value) &&
    typeof value.state === "string" &&
    typeof value.done === "boolean" &&
    "result" in value
  );
}

/**
 * How a tool call ended, and what it answered — from its `tool.completed`.
 *
 * Reads the event's `outcome`; an event recorded before that field existed
 * (a resumed log, an older server) gets the same classification the runtime
 * stamps it with, from `result`.
 *
 * @example
 * ```ts
 * import { type SessionEvent, toolOutcomeOf } from "@alexkroman1/aai";
 *
 * function summarize(event: SessionEvent<"tool.completed">): string {
 *   const { outcome, value, error } = toolOutcomeOf(event);
 *   if (outcome !== "ok") return `${outcome}: ${error}`;
 *   return typeof value === "object" ? "done" : String(value);
 * }
 * ```
 *
 * @public
 */
export function toolOutcomeOf(
  event: Pick<SessionEvent<"tool.completed">, "result" | "outcome">,
): ToolCompletedView {
  const outcome = event.outcome ?? classifyToolResult(event.result);
  const parsed = safeJsonParse(event.result);
  if (outcome !== "ok") {
    const error = isToolFailure(parsed) ? parsed.error : event.result;
    return { outcome, value: undefined, error };
  }
  const value = parsed === undefined ? event.result : parsed;
  return { outcome, value: isDialogEnvelope(value) ? value.result : value, error: undefined };
}

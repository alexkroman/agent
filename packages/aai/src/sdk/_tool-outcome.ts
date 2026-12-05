// Copyright 2026 the AAI authors. MIT license.
/**
 * How a tool call ENDED, read off the string the call answered — the one rule
 * the runtime stamps `tool.completed`'s `outcome` with and `toolOutcomeOf`
 * falls back on for an event that carries none.
 *
 * The string is enough because every gate and dispatcher answers with a
 * {@link ToolRefusal}, whose `reason` says which: the dialog and persona gates,
 * the executor's unknown-tool, schema and cancellation refusals, and the
 * runtime's call guards. So no sentence is matched here. What the string can
 * NOT say is decided by the producer and passed in as `outcome`: a pipeline
 * call the AI SDK rejected before the executor saw it (`"invalid"`), a call a
 * cut reply left unanswered (`"cancelled"`), the S2S `maxSteps` refusal
 * (`"refused"`).
 *
 * An `_`-internal module: the runtime reaches it through `/host-internal`.
 */

import { capToolResult } from "./_wire-helpers.ts";
import { safeJsonParse } from "./safe-json-parse.ts";
import type { SessionEventBody, ToolOutcome } from "./session-event-map.ts";
import { isToolFailure, isToolRefusal } from "./utils.ts";

/** The refusal reasons that mean the CALL was malformed, not refused. */
const INVALID_REASONS: ReadonlySet<string> = new Set(["unknown_tool", "invalid_arguments"]);

/**
 * The outcome a tool result string reports.
 *
 * A {@link ToolRefusal} maps by `reason` (`"cancelled"`; `"unknown_tool"` and
 * `"invalid_arguments"` are `"invalid"`; any other reason is `"refused"`); any
 * other `ToolFailure`, or a plain string opening with `Error`, is `"failed"`;
 * everything else is `"ok"`.
 *
 * @internal
 */
export function classifyToolResult(result: string): ToolOutcome {
  const parsed = safeJsonParse(result);
  if (isToolRefusal(parsed)) {
    if (parsed.reason === "cancelled") return "cancelled";
    return INVALID_REASONS.has(parsed.reason) ? "invalid" : "refused";
  }
  if (isToolFailure(parsed)) return "failed";
  // A tool's own error text — the shape the runtime's tool-error budget counts.
  return result.trim().startsWith("Error") ? "failed" : "ok";
}

/** A `tool.completed` body as the runtime emits it: every field it owns present. */
export type ToolCompletedBody = SessionEventBody<"tool.completed"> & {
  toolName: string;
  outcome: ToolOutcome;
};

/**
 * Build one `tool.completed` body — the one spelling every emitter uses.
 *
 * `result` is the FULL string: it is classified whole (a capped one may not
 * parse) and then capped to the wire limit, with `truncated` set when the cap
 * cut it. `outcome`, when given, wins over the classification — see the module
 * doc for the producers that know more than the string says.
 *
 * @internal
 */
export function toolCompletedBody(call: {
  toolCallId: string;
  toolName: string;
  result: string;
  outcome?: ToolOutcome | undefined;
}): ToolCompletedBody {
  const capped = capToolResult(call.result);
  const body: ToolCompletedBody = {
    type: "tool.completed",
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    result: capped,
    outcome: call.outcome ?? classifyToolResult(call.result),
  };
  if (capped !== call.result) body.truncated = true;
  return body;
}

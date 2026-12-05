// Copyright 2026 the AAI authors. MIT license.
/**
 * `agent({ workflowKey })` resolved: the ONE key a session's runs are filed
 * and found under.
 *
 * A tool's `ctx.workflows.start` with no `key` (or the literal `"session"`)
 * and the three run builtins (`workflow_status`, `workflow_progress`,
 * `workflow_cancel`) all ask the same question — "whose runs are these?" —
 * and they must get the same answer, or a run started by one is invisible to
 * the other. Before this resolver both answered `ctx.sessionId`, so a run was
 * findable for the rest of the call and never from the next one: a phone call
 * that rings back is a NEW session. `resolveWorkflowKey` is that answer, read
 * by the runtime's session-scoped client (`aai-runtime`'s
 * `workflow/client-session.ts`) and by the builtins (`host/workflow-builtins.ts`).
 *
 * @module
 */

import type { ToolContext } from "./tool-context.ts";

/**
 * What a `workflowKey` resolver is handed — `ctx.sessionId` and `ctx.env`, so
 * `sessionCall(ctx)`, `sessionClientId(ctx)` and `sessionClientPhone(ctx)` all
 * read from it, and a `ToolContext` passes for one in a spec.
 *
 * @internal
 */
export type WorkflowKeyContext = {
  readonly sessionId: ToolContext["sessionId"];
  readonly env: ToolContext["env"];
};

/**
 * The key a session's runs are filed under: the agent's `workflowKey(ctx)`
 * when it answers a non-empty string, else the session id. A throw is NOT
 * absorbed — a resolver that fails would otherwise file the run under the
 * session id without a word, and the next call would not find it.
 *
 * @internal
 */
export function resolveWorkflowKey(
  resolver: ((ctx: WorkflowKeyContext) => string | undefined) | undefined,
  ctx: WorkflowKeyContext,
): string {
  const key = resolver?.({ sessionId: ctx.sessionId, env: ctx.env });
  return typeof key === "string" && key !== "" ? key : ctx.sessionId;
}

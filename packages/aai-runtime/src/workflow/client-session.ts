// Copyright 2026 the AAI authors. MIT license.
/**
 * `ctx.workflows` for ONE session: the runtime's client with `"session"`
 * resolved to the session id — `StartOptions.key`'s default.
 *
 * The client is per-RUNTIME, and a run outlives the session that started it,
 * so nothing about reading a run is session-scoped — except the one thing
 * every voice tool was told to write by hand: `{ key: ctx.sessionId }` on the
 * start, and `ctx.sessionId` again on the `find` that reads it back. The key
 * is what makes the run reachable from the caller's next turn and next call,
 * and a tool that forgot it started a run nobody could find. So the session
 * id is the DEFAULT here, where it is known: a start with no key, or with the
 * literal `"session"`, is keyed by the session, and every keyed read accepts
 * the same literal.
 *
 * "The session" means the session's WORKFLOW KEY: `agent({ workflowKey })`
 * resolved against the session (`resolveWorkflowKey`), read per call through
 * `sessionKey`, the session id when the agent declares none. The run builtins
 * resolve the same function, so what a keyless start files is what they read.
 *
 * Only the keyed methods are wrapped; everything else is the client's own.
 * The notifier's wrapper (`withNotify`, `workflow/notify.ts`) composes over
 * this, so a tool's client is session-scoped whether or not it can be
 * notified.
 *
 * @internal
 */

import { type AgentDef, sessionClientId } from "@alexkroman1/aai";
import { resolveWorkflowKey, SESSION_KEY } from "@alexkroman1/aai/host-internal";
import type { WorkflowClient } from "@alexkroman1/aai/workflow-api";
import { mapArgument, wrapStart } from "./_client-wrap.ts";

/**
 * `workflows`, with a start that names no `client` working for `clientOf()` —
 * `StartOptions.client`'s default where the caller knows who is signed in: a
 * session (its `clientId`, read when the start is made, as the socket recorded
 * it), a gated route (`req.clientId`). An explicit `client` wins; an answer of
 * `undefined` leaves the start as it was.
 *
 * @internal
 */
export function forClient(
  workflows: WorkflowClient,
  clientOf: () => string | undefined,
): WorkflowClient {
  return wrapStart(workflows, (start, workflow, input, options) => {
    const client = options?.client ?? clientOf();
    return start(workflow, input, client === undefined ? options : { ...options, client });
  });
}

/**
 * `workflows`, with `"session"` (and an absent start key) meaning the session's
 * key — `sessionKey()`, asked per call, or `sessionId` without one — and its
 * starts working for the session's client.
 *
 * @internal
 */
export function forSession(
  workflows: WorkflowClient,
  sessionId: string,
  sessionKey?: () => string,
): WorkflowClient {
  const keyOf = (key: string | undefined): string =>
    key === undefined || key === SESSION_KEY ? (sessionKey?.() ?? sessionId) : key;
  // The key is the second argument of every keyed method but two: `start`
  // carries it in its options, `findByKey` first.
  const keyed = <F extends (...args: never[]) => unknown>(method: F, at = 1): F =>
    mapArgument(method, at, keyOf);
  return {
    // The session's client is the run's (`StartOptions.client`), read per
    // start: the socket records it before the session is built.
    ...wrapStart(
      forClient(workflows, () => sessionClientId({ sessionId })),
      (start, workflow, input, options) =>
        start(workflow, input, { ...options, key: keyOf(options?.key) }),
    ),
    find: keyed(workflows.find),
    latest: keyed(workflows.latest),
    live: keyed(workflows.live),
    findByKey: keyed(workflows.findByKey, 0),
    cancelAll: keyed(workflows.cancelAll),
    signalRun: keyed(workflows.signalRun),
  };
}

/**
 * `agent({ workflowKey })` as `withNotify`'s `sessionKey`: the session's run
 * key, resolved against the session id and the agent env a tool's `ctx.env`
 * is — or `undefined` when the agent declares none, so the session id stands.
 *
 * @internal
 */
export function sessionKeyResolver(
  agent: Pick<AgentDef, "workflowKey">,
  env: Readonly<Partial<Record<string, string>>>,
): ((sessionId: string) => string) | undefined {
  const { workflowKey } = agent;
  if (workflowKey === undefined) return;
  return (sessionId) => resolveWorkflowKey(workflowKey, { sessionId, env });
}

// Copyright 2026 the AAI authors. MIT license.
/**
 * Running an agent's two session hooks in a spec: `sessionContext` (once, as a
 * session connects) and `onSessionEnd` (each time one stops).
 *
 * Both are optional members of the definition `agent()` returns, so a spec
 * reaching for `agentDef.onSessionEnd` has a `| undefined` to cast away before
 * it can call it, and then a context to build whose every field is required —
 * a slot store, a transcript, a workflow client, a cursor — of which the spec
 * usually cares about two. {@link runSessionContext} and {@link runSessionEnd}
 * take the definition and the fields that matter, fill the rest inertly, and
 * refuse a definition that declares no such hook (a spec that ran nothing would
 * pass against nothing), as `fireEvent` does for `events`.
 *
 * @module testing-session-hooks
 */

import {
  createSlotStore,
  nextTestSessionId,
  recordTestSessionIdentity,
} from "./_testing-context.ts";
import type {
  AgentSessionLifecycle,
  SessionContext,
  SessionContextArgs,
  SessionEndContext,
} from "./agent-session-lifecycle.ts";
import { omitUndefined } from "./omit-undefined.ts";
import { createStubWorkflows } from "./testing-workflows.ts";

/**
 * What {@link runSessionContext} accepts: any {@link SessionContextArgs} field,
 * each also taking `undefined` for one the spec does not have, plus what the
 * client's connection reported about itself — recorded under the session's id
 * the way `createToolContext` records them, so the hook's own
 * `sessionClientPhone`/`sessionClientLocation`/`sessionClientTimeZone` read
 * them back.
 *
 * @input
 * @public
 */
export type SessionContextOverrides = {
  [K in keyof SessionContextArgs]?: SessionContextArgs[K] | undefined;
} & {
  /**
   * The phone number the client reported, as `sessionClientPhone(args)` will
   * read it — recorded the way the runtime records `?phone=`, in E.164.
   * Omitted, or not an E.164 number at all, the reader answers `undefined`.
   */
  clientPhone?: string | undefined;
  /**
   * Where the client is, as `sessionClientLocation(args)` will read it, cleaned
   * by the `?location=` rule. Omitted, or refused by it, the reader answers
   * `undefined`.
   */
  clientLocation?: string | undefined;
  /**
   * The IANA time zone the client reported, as `sessionClientTimeZone(args)`
   * will read it — checked and canonicalized by the `?tz=` rule. Omitted, or
   * not a zone this runtime knows, the reader answers `undefined`.
   */
  clientTimeZone?: string | undefined;
};

/**
 * What {@link runSessionEnd} accepts: any {@link SessionEndContext} field, each
 * also taking `undefined` for one the spec does not have.
 *
 * @input
 * @public
 */
export type SessionEndOverrides = {
  [K in keyof SessionEndContext]?: SessionEndContext[K] | undefined;
};

function refuse(agent: { readonly name?: string | undefined }, hook: string): Error {
  return new Error(
    `the agent${agent.name ? ` "${agent.name}"` : ""} declares no \`${hook}\`, so there is ` +
      `nothing to run. Declare one with agent({ ${hook} }), or test the function directly.`,
  );
}

/**
 * Call an agent's `sessionContext` hook as a connecting session would, and
 * return what it answered.
 *
 * Defaults: a fresh `sessionId` per call, an empty `env`, no `clientId` and no
 * `call`, no client phone, location or time zone, and a `signal` that never
 * aborts. The client's identity (`clientId`, `call`, `clientPhone`,
 * `clientLocation`, `clientTimeZone`) is recorded under the session's id before
 * the hook runs, so `sessionClientTimeZone(args)` and its siblings read it as
 * they would on a live socket. The hook's own timeout
 * (`SESSION_CONTEXT_TIMEOUT_MS`) is the runtime's and is not applied here; a
 * throw propagates, where the runtime would log it and start without context.
 *
 * @throws When `agent` declares no `sessionContext`.
 *
 * @example
 * ```ts
 * import { agent } from "@alexkroman1/aai";
 * import { runSessionContext } from "@alexkroman1/aai/testing";
 *
 * const def = agent({
 *   name: "Kitchen speaker",
 *   sessionContext: ({ clientId }) => (clientId ? { instructions: `Speaker ${clientId}.` } : undefined),
 * });
 *
 * await runSessionContext(def, { clientId: "spk-1" }); // { instructions: "Speaker spk-1." }
 * await runSessionContext(def); // undefined
 *
 * // The client's reported zone, read back by the real `sessionClientTimeZone(args)`:
 * await runSessionContext(def, { clientId: "spk-1", clientTimeZone: "Europe/Paris" });
 * ```
 *
 * @public
 */
export async function runSessionContext(
  agent: {
    readonly name?: string | undefined;
    readonly sessionContext?: AgentSessionLifecycle["sessionContext"] | undefined;
  },
  overrides: SessionContextOverrides = {},
): Promise<SessionContext | undefined> {
  const hook = agent.sessionContext;
  if (hook === undefined) throw refuse(agent, "sessionContext");
  const { clientPhone, clientLocation, clientTimeZone, ...rest } = overrides;
  const args: SessionContextArgs = {
    sessionId: nextTestSessionId(),
    env: {},
    signal: new AbortController().signal,
    ...omitUndefined(rest),
  };
  recordTestSessionIdentity(args.sessionId, {
    clientId: args.clientId,
    call: args.call,
    clientPhone,
    clientLocation,
    clientTimeZone,
  });
  return await hook(args);
}

/**
 * Call an agent's `onSessionEnd` hook as a stopping session would, await it,
 * and return the context it was called with — so a spec reads back through it
 * (`slot.get(ctx)`, the `workflows` fake it passed).
 *
 * Defaults: a fresh `sessionId` per call, an empty `env`, a fresh real slot
 * store, an empty `transcript`, a `workflows` client whose every method
 * rejects as unstubbed (`createStubWorkflows`), and `lastEventIndex` one less
 * than the transcript's length (`-1` when it is empty) — a lower bound of what
 * a real log holds, so pass it where the hook keys work by it. `startedAt` and
 * `endedAt` default to the test clock (`Date.now()`, which fake timers pin) —
 * a zero-length session unless the spec pins one end or both; an unpinned
 * `endedAt` is never before a pinned `startedAt`. Unlike the
 * runtime, which discards it, a throw propagates.
 *
 * @throws When `agent` declares no `onSessionEnd`.
 *
 * @example
 * ```ts
 * import { agent } from "@alexkroman1/aai";
 * import { createRecordingWorkflows, runSessionEnd } from "@alexkroman1/aai/testing";
 *
 * const def = agent({
 *   name: "Diary",
 *   onSessionEnd: ({ sessionId, lastEventIndex, workflows }) =>
 *     workflows.start("digest", { sessionId }, { key: `${sessionId}:${lastEventIndex}` }),
 * });
 *
 * const workflows = createRecordingWorkflows();
 * await runSessionEnd(def, { sessionId: "s1", lastEventIndex: 41, workflows });
 * workflows.started("digest").length; // 1
 * ```
 *
 * @public
 */
export async function runSessionEnd(
  agent: {
    readonly name?: string | undefined;
    readonly onSessionEnd?: AgentSessionLifecycle["onSessionEnd"] | undefined;
  },
  overrides: SessionEndOverrides = {},
): Promise<SessionEndContext> {
  const hook = agent.onSessionEnd;
  if (hook === undefined) throw refuse(agent, "onSessionEnd");
  const transcript = overrides.transcript ?? [];
  // The test clock: `Date.now()`, which a spec's fake timers pin. An unpinned
  // end defaults to the later of now and a pinned start, so a spec passing a
  // start alone never builds a session that ended before it began.
  const startedAt = overrides.startedAt ?? overrides.endedAt ?? Date.now();
  const endedAt = overrides.endedAt ?? Math.max(Date.now(), startedAt);
  const ctx: SessionEndContext = {
    sessionId: nextTestSessionId(),
    env: {},
    slots: createSlotStore(),
    transcript,
    workflows: createStubWorkflows(),
    lastEventIndex: transcript.length - 1,
    ...omitUndefined(overrides),
    startedAt,
    endedAt,
  };
  await hook(ctx);
  return ctx;
}

// Copyright 2026 the AAI authors. MIT license.
/**
 * One session's MEMORY wiring: what it is told at connect, what it remembers of
 * its client, and who is told when it stops.
 *
 * Three agent-facing features meet here because they share one lifetime — the
 * session's `start()` and `stop()` — and one key, the client the socket named:
 *
 * - **Bind** the session to its client (`session-state/clients.ts`), so its
 *   events outlive the grace sweep and its client's next session can read them.
 * - **Ask `sessionContext`** (`session/context.ts`) once, bounded, and install
 *   its `instructions` as the prompt's stable context block and its `location`
 *   as the session's (over the socket's `?location=`). Concurrently with
 *   the bind: neither needs the other, and both are on the start path. A
 *   `refuse` installs nothing and is left on {@link SessionMemory.refused} for
 *   the stream to act on; a `greeting` is left on {@link SessionMemory.greeting}
 *   for the transport, which reads it when the greeting fires.
 * - **Load the client's prior sessions** (`session/client-history.ts`), narrowed
 *   by the context's `historySince`, and hand them to
 *   `session-stream.ts`, which restores them together with a resume's
 *   own log in ONE `restoreHistory` — so a connect produces one
 *   `history.restored` frame and one seed, never two that could overlap.
 *
 * And on the way out, **`onSessionEnd`**, after the stream has flushed, so a run
 * it starts reads the session's last words rather than racing their write — and
 * handed those words by the stream wrapper (`session-stream.ts`), which holds
 * them in memory, so the hook costs the stop no backend read.
 *
 * The client id is read from `sessionClientId` rather than passed down, because
 * that is where the socket recorded it (`session/ws-handler.ts`, before the session
 * was built) and where a resume that named no client keeps the one it had. A
 * direct `runtime.createSession()` caller that recorded none gets no client
 * memory, and `sessionContext` without a `clientId` — which is the honest answer.
 */

import {
  type AgentDef,
  type SessionCall,
  type SessionEndContext,
  type SessionEvent,
  type SlotStore,
  sessionCall,
  sessionClientId,
} from "@alexkroman1/aai";
import { recordSessionIdentity } from "@alexkroman1/aai/host-internal";
import { rejectingWorkflows, WORKFLOWS_UNAVAILABLE_MESSAGE } from "@alexkroman1/aai/internal";
import type { ClientTranscriptMessage } from "@alexkroman1/aai/step";
import { errorMessage, omitUndefined } from "@alexkroman1/aai/utils";
import type { WorkflowClient } from "@alexkroman1/aai/workflow-api";
import { feedClientSessionEnd } from "../inbox/index.ts";
import type { Logger } from "../logger.ts";
import {
  bindClientSession,
  type ClientHistoryDeps,
  loadClientHistory,
  resolveSessionContext,
  unboundSessionError,
} from "../session/index.ts";
import { forClient } from "../workflow/client-session.ts";
import type { SessionSystemPrompt } from "./system-prompt.ts";

/** What `attachSessionStream` calls on the way in and on the way out. */
export type SessionMemory = {
  /**
   * Bind, ask for context, and answer the client's prior events (oldest first;
   * empty for a session that named no client). Never rejects.
   */
  open(): Promise<readonly SessionEvent[]>;
  /**
   * The reason `sessionContext` answered with `refuse`, once `open()` has
   * settled — `undefined` for a session it let through. Acting on it is the
   * stream's (`session-stream.ts`), which is what wraps `start()`.
   */
  readonly refused: string | undefined;
  /**
   * The session named a client and could not be bound to it, once `open()` has
   * settled: the error to fail the start with, its `cause` the backend's own
   * (`unboundSessionError`); `undefined` for a bound or client-less session. The
   * stream FAILS the start on it (`session-stream.ts`): an unbound client
   * session would be resumable by a connection naming no client — see
   * `bindClientSession`.
   */
  readonly unbound: Error | undefined;
  /**
   * The greeting `sessionContext` answered, once `open()` has settled — `""`
   * for "none this session", `undefined` for "the agent's" (no answer, no
   * field, a timeout, or a refusal).
   *
   * A getter the transport reads LATE rather than a value handed to it: the
   * transport is built before `open()` runs, and every transport speaks (or
   * sends) its greeting only after `start()`, which `open()` precedes — see
   * `session-stream.ts`. So the answer is in time without the session
   * waiting any longer than it already waits for the hook.
   */
  readonly greeting: string | undefined;
  /**
   * The session stopped and its log is flushed through `lastEventIndex`;
   * `transcript` is what that log says was said — read off memory by the
   * caller (`session-stream.ts`), never re-read from the backend here.
   * Resolves once the hook has been CALLED (its own settlement is nobody's to
   * wait on), so a stop that awaits this has fired it; never rejects. A no-op
   * for a REFUSED session: it never began, and a summarizer started for it
   * would digest a conversation a stranger was denied.
   */
  ended(lastEventIndex: number, transcript: readonly ClientTranscriptMessage[]): Promise<void>;
};

/**
 * Build one session's memory wiring.
 *
 * @internal
 */
export function openSessionMemory(deps: {
  agent: Pick<AgentDef, "sessionContext" | "onSessionEnd">;
  /** The AGENT's env — what a tool reads as `ctx.env`, never the provider env. */
  env: Readonly<Partial<Record<string, string>>>;
  workflows: WorkflowClient | undefined;
  history: ClientHistoryDeps;
  prompt: Pick<SessionSystemPrompt, "setContext">;
  /** The session's slot view, so `onSessionEnd` reads what the session wrote. */
  slots: SlotStore;
  sessionId: string;
  logger: Logger;
  /**
   * A floor under the client history a session loads, in epoch ms: the later
   * of this and the context's `historySince` wins. Set only by an eval repeat
   * (`HostRuntimeOptions.clientHistorySince`), so it sees no history an
   * earlier repeat of its case wrote.
   */
  historySince?: number | undefined;
  /**
   * The clock `onSessionEnd`'s `startedAt`/`endedAt` are read from, in epoch
   * ms. Defaults to `Date.now`; a spec passes its own.
   */
  now?: (() => number) | undefined;
}): SessionMemory {
  const { agent, env, sessionId, logger } = deps;
  const now = deps.now ?? Date.now;
  // Read as the session is BUILT, which is when its socket opened (or, for a
  // phone call, the carrier's stream started) — not when `open()` runs, which
  // waits on the event-log hydrate.
  const startedAt = now();
  const sid = sessionId.slice(0, 8);
  const clientOf = (): string | undefined => sessionClientId({ sessionId });
  // Read where the socket recorded it, like the client id: `session/ws-handler.ts` sets
  // it before the session is built, from the carrier's `start` frame.
  const callOf = (): SessionCall | undefined => sessionCall({ sessionId });
  let refused: string | undefined;
  let unbound: Error | undefined;
  let greeting: string | undefined;
  return {
    get refused() {
      return refused;
    },
    get unbound() {
      return unbound;
    },
    get greeting() {
      return greeting;
    },
    async open() {
      const clientId = clientOf();
      const call = callOf();
      const [context, bound] = await Promise.all([
        resolveSessionContext({
          hook: agent.sessionContext,
          args: { sessionId, env, ...omitUndefined({ clientId, call }) },
          logger,
        }),
        clientId === undefined
          ? { bound: true as const }
          : bindClientSession(deps.history, sessionId, clientId),
      ]);
      if (!bound.bound) {
        // Nothing else is installed: the stream fails the start on it, naming
        // the backend's error rather than only its consequence.
        unbound = unboundSessionError(bound.cause);
        return [];
      }
      if (context?.refuse !== undefined) {
        // Nothing else is installed: the session is about to be closed, and a
        // refused stranger's connect must not load the client's history either.
        refused = context.refuse;
        return [];
      }
      if (context?.instructions) deps.prompt.setContext(context.instructions);
      greeting = context?.greeting;
      // AFTER the socket's `?location=` (recorded before the session was built),
      // so the app's answer is the one the builtins and `sessionClientLocation` read.
      if (context?.location) recordSessionIdentity(sessionId, { location: context.location });
      if (clientId === undefined) return [];
      return await loadClientHistory(deps.history, {
        clientId,
        excludeSessionId: sessionId,
        since: laterOf(context?.historySince, deps.historySince),
      });
    },
    async ended(lastEventIndex, transcript) {
      // The client's live feed hears it first: its log is flushed, which is what
      // a page reacting to it (reading the transcript back) relies on.
      feedClientSessionEnd(sessionId);
      const hook = agent.onSessionEnd;
      if (!hook || refused !== undefined || unbound !== undefined) return;
      const report = (err: unknown): void => {
        logger.warn("onSessionEnd failed", { sid, error: errorMessage(err) });
      };
      const context: SessionEndContext = {
        sessionId,
        env,
        lastEventIndex,
        transcript,
        // The surface a tool's `ctx.workflows` is, minus `notify`: there is no
        // session left to announce a result to.
        // A run started here works for the session's client.
        workflows: deps.workflows
          ? forClient(deps.workflows, clientOf)
          : rejectingWorkflows(WORKFLOWS_UNAVAILABLE_MESSAGE),
        // The session's own slot view, so a fact a tool or a hook wrote is
        // readable at the end — the same view they wrote through.
        slots: deps.slots,
        startedAt,
        // Never before the start, whatever a stepped clock answers.
        endedAt: Math.max(startedAt, now()),
        ...omitUndefined({ clientId: clientOf(), call: callOf() }),
      };
      // Fired inside the stop that called this, which is what an eval's
      // `watchSessionEndHook` and a page's "the end was reported" both rely on.
      try {
        const result: unknown = hook(context);
        // Not awaited by anything the caller waits on — but a rejection is
        // still this hook's failure, and an unhandled one would take the process.
        // `Promise.resolve` so any thenable is covered, and a plain value is a no-op.
        Promise.resolve(result).catch(report);
      } catch (err: unknown) {
        report(err);
      }
    },
  };
}

/** The later of two optional `since` bounds — `undefined` only when both are. */
function laterOf(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

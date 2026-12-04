// Copyright 2026 the AAI authors. MIT license.
/**
 * The runtime's event-stream wiring: where a session's log is picked up, put
 * down, and read back as a conversation.
 *
 * The sibling of `session-state.ts`, split on the same seam and for the
 * same reason — that file is about the lifetime of a session's SLOT VALUES, this
 * one about the lifetime of its EVENT LOG, and `runtime.ts` is about transports
 * and sinks. They share a backend on purpose (see `session-state-store.ts`), so
 * a session's durable footprint has one selection rule and one reclaim.
 *
 * ## The three orderings here are the whole content of the module
 *
 * - **Hydrate before the log is written to.** A session resuming onto a
 *   replacement process has to learn where its log ENDS before it appends, or it
 *   restarts at index 0 and overwrites its own history — with the client already
 *   told, by the `session.configured` frame, that it may read from a position.
 * - **Restore history before the session is ready**, inside the
 *   `session.start()` window, for exactly the reasons `attachSessionState`'s doc
 *   gives for hydration: the window is after the client's handshake guard and
 *   before any tool can observe the session, and a rejection takes the existing
 *   failure path.
 * - **Flush on the way out.** The batch that has not been written yet is the
 *   part a crash costs, and a clean stop is the one time it costs nothing.
 *   Only THEN is `onSessionEnd` told (`session-memory.ts`), so a run it
 *   starts reads a log that already holds the session's last words — handed
 *   the transcript from MEMORY: the resume's own log read at start, plus the
 *   lines the stream retained as this process appended them
 *   (`SessionEventLog.transcript`), so the hook costs the stop no backend read.
 *
 * ## A client's prior sessions restore in the SAME call as a resume's own log
 *
 * A connect that names a client (`?client=`) is seeded with that client's recent
 * prior sessions whether or not it resumed — `SessionMemory.open` answers them,
 * never including this session's own id. They are concatenated BEFORE this
 * session's own events and walked once, so there is one `history.restored`
 * frame, one seed, one 200-message cap, and tool-call anchors counted over the
 * whole list. Two calls would restore two overlapping windows, and a resume of
 * the same live session would double its own turns.
 *
 * Only this session's OWN log counts as a resume "finding" something: the
 * greeting decision (`session/resume-found.ts`) is about whether `?sessionId=`
 * named a real conversation, and a client's history does not answer that.
 */

import type { SessionEvent } from "@alexkroman1/aai";
import type { ResumeFindings, ServerSession } from "../session/index.ts";
import {
  historyFromEvents,
  SESSION_EVENT_READ_LIMIT,
  type SessionEventLog,
  SessionRefusedError,
  transcriptLinesOf,
} from "../session/index.ts";
import type { SessionMemory } from "./session-memory.ts";

/**
 * Read a session's whole log, one page at a time.
 *
 * Paged rather than one unbounded read because the page size is what bounds a
 * response's memory, and this is the one caller that legitimately wants all of
 * it — so it asks repeatedly instead of raising the limit for everybody.
 *
 * @internal
 */
export async function readAllEvents(
  stream: SessionEventLog,
  sessionId: string,
): Promise<SessionEvent[]> {
  const all: SessionEvent[] = [];
  let from = 0;
  // Bounded by the tail the first read reports: a session that is emitting while
  // this runs must not be able to keep the loop going. Anything appended after
  // is by definition not part of the conversation being restored.
  while (true) {
    const page = await stream.read(sessionId, from, SESSION_EVENT_READ_LIMIT);
    all.push(...page.events);
    from += page.events.length;
    if (page.events.length < SESSION_EVENT_READ_LIMIT || from >= page.tail) break;
  }
  return all;
}

/** Whether these events restore anything at all — a turn, or a tool call. */
function holdsConversation(events: readonly SessionEvent[]): boolean {
  const { messages, toolCalls } = historyFromEvents(events);
  return messages.length > 0 || toolCalls.length > 0;
}

/**
 * Wrap one session's `start` and `stop` so its event log continues on the way in
 * and is written out on the way out.
 *
 * @internal
 */
export function attachSessionStream(
  core: ServerSession,
  opts: {
    stream: SessionEventLog;
    sessionId: string;
    resumed: boolean;
    /**
     * Where "this resume restored a conversation" is recorded, so the greeting
     * can tell a real resume from an id that named nothing — see
     * `session/resume-found.ts`.
     */
    findings?: ResumeFindings | undefined;
    /** Client binding, `sessionContext`, prior sessions and `onSessionEnd`. */
    memory?: SessionMemory | undefined;
    /**
     * Why the client's provider keys refuse this session (`{ refuse }` from
     * `RuntimeOptions.credentials`), refused exactly as `sessionContext`'s own.
     */
    refused?: string | undefined;
  },
): void {
  const { stream, sessionId, resumed, findings, memory } = opts;
  // This session's OWN log as read at start — a resume's earlier events, the
  // half of the transcript the stream did not see appended.
  let earlier: readonly SessionEvent[] = [];
  const startCore = core.start.bind(core);
  core.start = async () => {
    await stream.hydrate(sessionId);
    // Only on a RESUME is the own log read. A fresh session's log is empty, so
    // the read would be a round trip that can only answer nothing — and
    // `resumed` is known from the socket's own `?sessionId=`, which is cheaper
    // and more honest than inferring it from a count. It does not depend on
    // `memory.open()`, so the two reads run together.
    const [opened, own] = await Promise.all([
      memory?.open(),
      resumed ? readAllEvents(stream, sessionId) : [],
    ]);
    const prior = opened ?? [];
    earlier = own;
    // BEFORE the history restore and `startCore()`: the core's own start is what
    // connects the providers and, once the client is ready, speaks the greeting,
    // so a refused session reaches neither a model nor the caller's ear.
    // `attachSession` recognizes the rejection and closes the connection as a
    // refusal rather than as a failed start.
    // A session that named a client and could not be bound to it must not hold
    // a conversation: unbound, it would be resumable by a connection naming no
    // client (`bindClientSession`). A failed start is retryable. The error
    // carries the backend's own as its `cause` and names it in its message.
    if (memory?.unbound !== undefined) throw memory.unbound;
    const refused = opts.refused ?? memory?.refused;
    if (refused !== undefined) throw new SessionRefusedError(refused);
    // Recorded only when the session's OWN log had something to restore: an
    // EMPTY log is exactly the case that must fall through to a greeting.
    if (own.length > 0 && holdsConversation(own)) findings?.record();
    // ONE walk for both, so a tool call's anchor and the message it points at
    // cannot disagree — see `historyFromEvents`.
    const { messages, toolCalls } = historyFromEvents([...prior, ...own]);
    if (messages.length > 0 || toolCalls.length > 0) core.restoreHistory(messages, toolCalls);
    await startCore();
  };

  const stopCore = core.stop.bind(core);
  // The core's own `stop()` is idempotent, and a session can be stopped twice —
  // a reconnect that supersedes it AND its old socket closing — so the memory
  // is told once: `onSessionEnd` fires once per session, not once per stop.
  let ended = false;
  core.stop = async () => {
    try {
      await stopCore();
    } finally {
      // In a `finally`, so a session that stopped by failing still writes out
      // what it recorded — the events leading up to a failure are the ones most
      // worth having. `flush` never rejects. `final`, so a throttled client-log
      // touch is written now rather than never (`backends/postgres.ts`).
      await stream.flush(sessionId, { final: true });
      if (!ended) {
        ended = true;
        // `tail` is one past the last index assigned, so an empty log answers -1.
        // Awaited: the hook is CALLED before the stop resolves, which is the
        // contract an eval's turn and a page reading "the end was reported" both
        // hold. The transcript is in hand already: nothing was appended before
        // `start` read the own log, so the two halves do not overlap.
        await memory?.ended(stream.tail(sessionId) - 1, [
          ...transcriptLinesOf(earlier),
          ...stream.transcript(sessionId),
        ]);
      }
    }
  };
}

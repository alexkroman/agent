// Copyright 2026 the AAI authors. MIT license.
/**
 * `stubClientTranscript()` — a client's durable conversation, for a spec of the
 * step that reads it with `stepClientTranscript`.
 *
 * Published into the same slot `createRuntime` fills, so a step under test
 * takes the path production does — including the client-id check, which runs
 * before the slot is read. The sibling of `stubClientInbox`, and shaped like it.
 *
 * @module
 */

import { recordingSlot } from "./_testing-slot.ts";
import {
  type ClientTranscript,
  type ClientTranscriptMessage,
  type ClientTranscriptSession,
  type ClientTranscriptTool,
  publishClientTranscriptReader,
  type StepClientTranscriptOptions,
} from "./step-client-transcript.ts";

/**
 * One read, as {@link stubClientTranscript} records it.
 *
 * @sealed
 */
export type StubClientTranscriptCall = { clientId: string; options: StepClientTranscriptOptions };

/**
 * One staged read: a {@link ClientTranscript} whose `supported` defaults to
 * `true` — pass `supported: false` to stand in for a backend that keeps no
 * client log (the platform's).
 *
 * @input
 */
export type StubClientTranscriptReply = Omit<ClientTranscript, "supported"> & {
  supported?: boolean | undefined;
};

/** What {@link stubClientTranscript} answers each read with. */
export type StubClientTranscriptAnswer =
  | StubClientTranscriptReply
  | ((call: StubClientTranscriptCall) => StubClientTranscriptReply);

/**
 * What {@link stubClientTranscript} returns: the call log, and how to put the slot back.
 *
 * @sealed
 */
export type StubClientTranscript = {
  /** Every read, in order. */
  calls: StubClientTranscriptCall[];
  /** Unpublish the reader. Call it in an `afterEach`, like `stubClientInbox`'s. */
  restore(): void;
};

/**
 * Publish a reader that answers every `stepClientTranscript` with `answer` —
 * a fixed transcript, or one computed per call (e.g. honouring the cursor).
 * Omitted, every client has said nothing. `supported` defaults to `true`;
 * `{ sessions: [], supported: false }` pins the deployed platform, which keeps
 * no client log.
 *
 * @public
 */
export function stubClientTranscript(
  answer: StubClientTranscriptAnswer = { sessions: [] },
): StubClientTranscript {
  return recordingSlot(
    publishClientTranscriptReader,
    (clientId, options): StubClientTranscriptCall => ({ clientId, options }),
    (call) => {
      const reply = typeof answer === "function" ? answer(call) : answer;
      return Promise.resolve({ ...reply, supported: reply.supported ?? true });
    },
  );
}

/** The instant a session with no timed line starts at, so a fixture replays. */
const DEFAULT_STARTED_AT = Date.UTC(2026, 0, 1);

/**
 * What {@link createTranscriptSession} takes: the session's id, and whatever
 * else the spec cares about.
 *
 * @input
 * @public
 */
export type TranscriptSessionInput = {
  /** The session's id — what a reader finds it by. */
  sessionId: string;
  /**
   * Its lines, oldest first. A line without `at` is placed one second after
   * the one before it, the first at `startedAt`.
   */
  messages?:
    | readonly (Omit<ClientTranscriptMessage, "at"> & { at?: number | undefined })[]
    | undefined;
  /** Its settled tool calls. Defaults to none. */
  tools?: readonly ClientTranscriptTool[] | undefined;
  /** Epoch ms. Defaults to the first line's `at`, else 2026-01-01T00:00:00Z. */
  startedAt?: number | undefined;
  /**
   * The cursor a reader resumes from. Defaults to one event per line and per
   * tool call, less one (`-1` for an empty session) — a LOWER bound of what a
   * real log holds, so pass it explicitly where a spec reads it back as a
   * cursor (`afterEventIndex`, a `${sessionId}:${lastEventIndex}` key).
   */
  lastEventIndex?: number | undefined;
};

/**
 * One {@link ClientTranscriptSession}, for a `stubClientTranscript` answer or a
 * route context's `clientTranscript`, with the bookkeeping fields filled in.
 *
 * A hand-built session restates `lastEventIndex` and `tools` on every fixture,
 * and the index is the one each spec guesses differently.
 *
 * @example
 * ```ts
 * import { createTranscriptSession, stubClientTranscript } from "@alexkroman1/aai/testing";
 *
 * const transcript = stubClientTranscript({
 *   sessions: [
 *     createTranscriptSession({
 *       sessionId: "s1",
 *       messages: [
 *         { role: "user", text: "Remind me to call Sam." },
 *         { role: "assistant", text: "Done — at 5." },
 *       ],
 *     }),
 *   ],
 * });
 * transcript.restore();
 * ```
 *
 * @public
 */
export function createTranscriptSession(input: TranscriptSessionInput): ClientTranscriptSession {
  const lines = input.messages ?? [];
  const startedAt = input.startedAt ?? lines[0]?.at ?? DEFAULT_STARTED_AT;
  let last = startedAt - 1000;
  const messages = lines.map((line) => {
    last = line.at ?? last + 1000;
    return { role: line.role, text: line.text, at: last };
  });
  const tools = [...(input.tools ?? [])];
  return {
    sessionId: input.sessionId,
    startedAt,
    lastEventIndex: input.lastEventIndex ?? messages.length + tools.length - 1,
    messages,
    tools,
  };
}

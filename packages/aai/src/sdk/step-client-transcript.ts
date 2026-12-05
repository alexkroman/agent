// Copyright 2026 the AAI authors. MIT license.
/**
 * `stepClientTranscript()` — read back what a client's sessions SAID, from a
 * workflow step.
 *
 * A device that connects with `?client=<id>` has one conversation across many
 * sessions, and the runtime keeps every session's raw event log for it rather
 * than reclaiming it when the session ends (see `aai-runtime`'s
 * `aai-runtime/src/session/client-history.ts`). This is how the app's own summarizer reads that
 * log: `onSessionEnd` starts a run, and the run's step calls this with the
 * client id and a cursor, then writes whatever digest it likes somewhere its
 * `sessionContext` can find it next time.
 *
 * ## What comes back
 *
 * The conversation, not the log: committed user and agent transcripts (the
 * words the session recorded as SAID — an interrupted reply's unheard tail is
 * not here, exactly as it is not in the model's own history) and each settled
 * tool call with its arguments and result. Sessions oldest first, each with the
 * index of its last event so a caller can advance its cursor.
 *
 * ## Why a global slot
 *
 * The log lives in the runtime's session-state backend and the step runs from
 * the agent bundle's own copy of this module, so the reader hangs off
 * `globalThis` under a `Symbol.for` key both copies agree on — the same shape
 * as {@link stepNotifyClient}'s. An unpublished slot THROWS a `FatalError`:
 * there is no log to wait for, and retrying would only wait longer to say so.
 *
 * @module
 */

import { globalSlot } from "./_boundary.ts";
import { FatalError } from "./step-error-classes.ts";
import { CLIENT_ID_RE } from "./step-notify-client.ts";

const CLIENT_TRANSCRIPT_SLOT = globalSlot<ClientTranscriptReader>("clientTranscriptReader");
const CLIENT_TRANSCRIPT_ERASER_SLOT = globalSlot<ClientTranscriptEraser>("clientTranscriptEraser");

/**
 * One committed line of a client's conversation.
 *
 * @sealed
 */
export type ClientTranscriptMessage = {
  role: "user" | "assistant" | (string & {});
  text: string;
  /** Epoch ms the line was recorded. */
  at: number;
};

/**
 * One settled tool call in a client's conversation.
 *
 * @sealed
 */
export type ClientTranscriptTool = {
  /** The tool's name, or `undefined` when the log's front no longer holds the call. */
  name: string | undefined;
  /** The arguments it was called with, when the call is still in the log. */
  args: Readonly<Record<string, unknown>> | undefined;
  /** What it returned, serialized and capped as the client's own frame carries it. */
  result: string;
  /** Epoch ms the result was recorded. */
  at: number;
};

/**
 * One of a client's sessions, as {@link stepClientTranscript} reads it.
 *
 * @sealed
 */
export type ClientTranscriptSession = {
  sessionId: string;
  /** Epoch ms the session was first bound to the client. */
  startedAt: number;
  /**
   * The index of the last event read for this session (`-1` when none) — the
   * `index` half of the next call's `afterEventIndex`.
   */
  lastEventIndex: number;
  messages: ClientTranscriptMessage[];
  tools: ClientTranscriptTool[];
};

/**
 * What {@link stepClientTranscript} returns.
 *
 * @sealed
 */
export type ClientTranscript = {
  /** Oldest session first. */
  sessions: ClientTranscriptSession[];
  /**
   * `false` when this process keeps no client log at all (the platform's
   * session-state backend keeps none), so `sessions` is empty because nothing
   * is RECORDED, not because the client has said nothing yet. A page shows
   * "history isn't kept for this agent" on `false` rather than an empty list.
   */
  supported: boolean;
};

/**
 * Options for {@link stepClientTranscript}.
 *
 * @input
 */
export type StepClientTranscriptOptions = {
  /** Epoch ms: only sessions active, and events recorded, at or after it. */
  since?: number | undefined;
  /**
   * A cursor: only what came AFTER event `index` of session `sessionId` — the
   * rest of that session, and every session that started after it. An unknown
   * session id reads from the beginning, which is the safe way to be wrong for a
   * summarizer that keys its own writes.
   */
  afterEventIndex?: { sessionId: string; index: number } | undefined;
};

/**
 * What the runtime publishes: read a client's durable log.
 *
 * @internal
 */
export type ClientTranscriptReader = (
  clientId: string,
  options: StepClientTranscriptOptions,
) => Promise<ClientTranscript>;

/**
 * What {@link stepClientTranscript} throws when no runtime published a reader.
 *
 * @internal
 */
export const CLIENT_TRANSCRIPT_UNAVAILABLE_MESSAGE: string =
  "This process has no session log to read, so a step cannot read a client's transcript. " +
  "It is published by createRuntime (aai dev, aai start, a self-hosted server). " +
  "In a test, use `stubClientTranscript` from @alexkroman1/aai/testing.";

/**
 * Publish how this process reads a client's log. `undefined` unpublishes.
 *
 * @internal — a host concern. A step author calls {@link stepClientTranscript}.
 */
export function publishClientTranscriptReader(reader: ClientTranscriptReader | undefined): void {
  CLIENT_TRANSCRIPT_SLOT.set(reader);
}

/**
 * The reader currently published, for a host that must only unpublish its own.
 *
 * @internal
 */
export function publishedClientTranscriptReader(): ClientTranscriptReader | undefined {
  return CLIENT_TRANSCRIPT_SLOT.get();
}

/**
 * Read what `clientId`'s sessions said — the durable log behind `?client=`.
 *
 * ```ts
 * import type { WorkflowContext } from "@alexkroman1/aai";
 * import { stepClientTranscript } from "@alexkroman1/aai/step";
 *
 * export async function memorize(
 *   input: { clientId: string; after?: { sessionId: string; index: number } },
 *   ctx: WorkflowContext,
 * ) {
 *   // Everything said since the last digest this run's caller recorded.
 *   const { sessions } = await ctx.step("read", () =>
 *     stepClientTranscript(input.clientId, { afterEventIndex: input.after }),
 *   );
 *   return { lines: sessions.reduce((n, s) => n + s.messages.length, 0) };
 * }
 * ```
 */
export async function stepClientTranscript(
  clientId: string,
  options: StepClientTranscriptOptions = {},
): Promise<ClientTranscript> {
  if (!CLIENT_ID_RE.test(clientId)) {
    throw new FatalError(
      `stepClientTranscript: "${clientId}" is not a client id (${CLIENT_ID_RE})`,
    );
  }
  const reader = publishedClientTranscriptReader();
  if (!reader) throw new FatalError(CLIENT_TRANSCRIPT_UNAVAILABLE_MESSAGE);
  return await reader(clientId, options);
}

/**
 * What {@link stepEraseFromClientTranscript} blanks each phrase with.
 *
 * @internal
 */
export const ERASED_TEXT = "[forgotten]";

/**
 * The shortest phrase {@link stepEraseFromClientTranscript} takes, in
 * characters once trimmed: a two-letter phrase is inside half the words of
 * every line, and erasing it would blank the conversation, not the fact.
 *
 * @internal
 */
export const MIN_ERASE_PHRASE_CHARS = 3;

/**
 * What {@link stepEraseFromClientTranscript} takes.
 *
 * @input
 */
export type EraseFromClientTranscriptOptions = {
  /**
   * The phrases to blank, matched case-insensitively wherever they occur: in
   * what either side said, in a tool call's arguments and result, in a state
   * frame. Each must be at least {@link MIN_ERASE_PHRASE_CHARS} characters.
   */
  contains: readonly string[];
};

/**
 * What {@link stepEraseFromClientTranscript} answers.
 *
 * @sealed
 */
export type EraseFromClientTranscriptResult = {
  /** How many stored events had a phrase blanked (`0` when none held one). */
  events: number;
  /**
   * `false` when this process keeps no client log it can edit (the platform's
   * session-state backend keeps none at all), so there was nothing to erase.
   */
  supported: boolean;
};

/**
 * What the runtime publishes: blank phrases in a client's durable log.
 *
 * @internal
 */
export type ClientTranscriptEraser = (
  clientId: string,
  phrases: readonly string[],
) => Promise<EraseFromClientTranscriptResult>;

/**
 * Publish how this process erases from a client's log. `undefined` unpublishes.
 *
 * @internal — a host concern. A step author calls {@link stepEraseFromClientTranscript}.
 */
export function publishClientTranscriptEraser(eraser: ClientTranscriptEraser | undefined): void {
  CLIENT_TRANSCRIPT_ERASER_SLOT.set(eraser);
}

/**
 * The eraser currently published, for a host that must only unpublish its own.
 *
 * @internal
 */
export function publishedClientTranscriptEraser(): ClientTranscriptEraser | undefined {
  return CLIENT_TRANSCRIPT_ERASER_SLOT.get();
}

/**
 * Blank `contains`' phrases everywhere in `clientId`'s durable log — the half
 * of "forget that" an app's own memory cannot reach.
 *
 * The runtime keeps a client's raw session log for as long as its database
 * does, replays its recent sessions into every new one, and answers it to
 * {@link stepClientTranscript}. So an app that deletes a fact from its own
 * store, and not from this log, has the next session told the fact again,
 * word for word. This rewrites every stored event holding a phrase (what
 * either side said, tool arguments and results, state frames) with the phrase
 * replaced by `[forgotten]`. The events themselves stay, so a replayed tool
 * call keeps its result and a turn keeps its shape.
 *
 * What it cannot reach: a session LIVE in another process keeps what its model
 * already heard until it ends (its stored log is still blanked), and a session
 * live here keeps its model's history too. Call it from the step a forget
 * starts, or from the forget tool itself — it works anywhere the runtime runs.
 *
 * ```ts
 * import type { WorkflowContext } from "@alexkroman1/aai";
 * import { stepEraseFromClientTranscript } from "@alexkroman1/aai/experimental";
 *
 * export async function forget(input: { clientId: string; phrase: string }, ctx: WorkflowContext) {
 *   return await ctx.step("erase", () =>
 *     stepEraseFromClientTranscript(input.clientId, { contains: [input.phrase] }),
 *   );
 * }
 * ```
 *
 * Throws a `FatalError` for a malformed client id, a phrase shorter than
 * {@link MIN_ERASE_PHRASE_CHARS}, or a process with no runtime published.
 */
export async function stepEraseFromClientTranscript(
  clientId: string,
  options: EraseFromClientTranscriptOptions,
): Promise<EraseFromClientTranscriptResult> {
  if (!CLIENT_ID_RE.test(clientId)) {
    throw new FatalError(
      `stepEraseFromClientTranscript: "${clientId}" is not a client id (${CLIENT_ID_RE})`,
    );
  }
  const phrases = options.contains.map((phrase) => phrase.trim());
  const short = phrases.find((phrase) => phrase.length < MIN_ERASE_PHRASE_CHARS);
  if (short !== undefined || phrases.length === 0) {
    throw new FatalError(
      `stepEraseFromClientTranscript: each phrase needs at least ${MIN_ERASE_PHRASE_CHARS} ` +
        `characters${short === undefined ? ", and at least one is needed" : ` ("${short}" has fewer)`}.`,
    );
  }
  const eraser = publishedClientTranscriptEraser();
  if (!eraser) throw new FatalError(CLIENT_TRANSCRIPT_UNAVAILABLE_MESSAGE);
  return await eraser(clientId, phrases);
}

/**
 * One committed line a {@link stepSearchClientTranscript} matched.
 *
 * @sealed
 */
export type ClientTranscriptHit = ClientTranscriptMessage & { sessionId: string };

/**
 * What {@link stepSearchClientTranscript} takes.
 *
 * @input
 */
export type SearchClientTranscriptOptions = {
  /** At most this many hits, newest first. Default 20. */
  limit?: number | undefined;
  /** Only lines recorded at or after this epoch ms. */
  since?: number | undefined;
};

/**
 * The committed lines of `clientId`'s conversation that contain `query`
 * (case-insensitive, every word anywhere in the line), newest first.
 *
 * A substring search over {@link stepClientTranscript}'s answer — so it reads
 * the client's whole log on every call (bounded by `since` and the reader's own
 * session cap), and a word matches only as spelled. Enough for "what did I say
 * about the plumber"; an app that searches often or needs stemming keeps its
 * own index.
 */
export async function stepSearchClientTranscript(
  clientId: string,
  query: string,
  options: SearchClientTranscriptOptions = {},
): Promise<ClientTranscriptHit[]> {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "");
  if (words.length === 0) return [];
  const { sessions } = await stepClientTranscript(clientId, { since: options.since });
  const hits: ClientTranscriptHit[] = [];
  for (const session of sessions) {
    for (const message of session.messages) {
      const text = message.text.toLowerCase();
      if (words.every((word) => text.includes(word))) {
        hits.push({ ...message, sessionId: session.sessionId });
      }
    }
  }
  return hits.sort((a, b) => b.at - a.at).slice(0, options.limit ?? 20);
}

/**
 * A fake {@link stepEraseFromClientTranscript} for a spec of a forget tool or
 * step: records each call's client id and phrases, and answers `events` (default
 * `0`) as erased. Pair with `onTestFinished(stub.restore)`.
 */
export function stubClientTranscriptEraser(answer: { events?: number } = {}): {
  /** Each call, in order. */
  readonly calls: readonly { readonly clientId: string; readonly phrases: readonly string[] }[];
  /** Put back whatever eraser was published before. */
  restore(): void;
} {
  const calls: { clientId: string; phrases: readonly string[] }[] = [];
  const previous = publishedClientTranscriptEraser();
  publishClientTranscriptEraser(async (clientId, phrases) => {
    calls.push({ clientId, phrases });
    return { events: answer.events ?? 0, supported: true };
  });
  return { calls, restore: () => publishClientTranscriptEraser(previous) };
}

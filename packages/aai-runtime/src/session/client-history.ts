// Copyright 2026 the AAI authors. MIT license.
/**
 * A client's conversation, read back across its sessions — what makes a device
 * that connects with `?client=<id>` have ONE conversation rather than one per
 * wake word.
 *
 * Two readers over one durable index (`session-state/clients.ts`):
 *
 * - {@link loadClientHistory}, at every connect that names a client: the
 *   client's recent prior sessions, newest first until a budget is spent,
 *   handed back OLDEST first as one event list for `historyFromEvents` — so the
 *   model's view and the client's `history.restored` are built by the same walk
 *   a same-session resume uses, and cannot disagree about what a turn is.
 * - {@link readClientTranscript}, behind `stepClientTranscript`: the same log as
 *   a plain transcript, for the app's own summarizer.
 *
 * ## The budget, and why it is characters
 *
 * {@link CLIENT_HISTORY_TOKEN_BUDGET} tokens, estimated at
 * {@link CHARS_PER_TOKEN} characters each, counted over what the model would
 * READ (transcript text, and each prior tool result as it is seeded again) rather
 * than over events. A tokenizer here would be a provider dependency for a number
 * whose job is "bounded", not "exact"; chars/4 is the usual English estimate
 * and errs a little high for speech. The budget is spent newest-first and the session it
 * runs out in contributes its most recent events, so what is dropped is always
 * the oldest. The record's own memory bound (`HISTORY_RETAIN_TOKENS`, applied
 * by `historyFromEvents`) is far larger and only ever applies after this one.
 *
 * The APP narrows further with `sessionContext`'s `historySince`: a session
 * whose last event is older is not read at all, and older events of one that
 * straddles it are dropped — the part its summary already covers.
 *
 * ## Resets
 *
 * A `session.reset` in a prior session clears what came before it, exactly as it
 * does within one: the walk is the same walk. The raw events are still kept,
 * and {@link readClientTranscript} ignores resets — a summarizer reads what was
 * said, whatever the caller asked the agent to forget in the moment.
 */

import { type SessionEvent, sessionClientId } from "@alexkroman1/aai";
import type {
  ClientTranscriptEraser,
  ClientTranscriptReader,
} from "@alexkroman1/aai/host-internal";
import {
  ERASED_TEXT,
  publishClientTranscriptEraser,
  publishClientTranscriptReader,
  publishedClientTranscriptEraser,
  publishedClientTranscriptReader,
} from "@alexkroman1/aai/host-internal";
import { sleep } from "@alexkroman1/aai/internal";
import { SessionEventSchema } from "@alexkroman1/aai/protocol";
import {
  type ClientTranscript,
  type ClientTranscriptMessage,
  type ClientTranscriptSession,
  mapConcurrent,
  type StepClientTranscriptOptions,
} from "@alexkroman1/aai/step";
import { errorMessage, isRecord, omitUndefined } from "@alexkroman1/aai/utils";
import type { Logger } from "../logger.ts";
import type { ClientSessionRecord } from "../session-state/clients.ts";
import type { SessionStateBackend } from "../session-state/store.ts";
import {
  historyMessageOf,
  seededToolResult,
  transcriptLineOf,
  transcriptLinesOf,
} from "./event-history.ts";
import { SESSION_EVENT_READ_LIMIT, type SessionEventLog } from "./event-stream.ts";

/** The default size of a client's prior history in a new session, in (estimated) tokens. */
export const CLIENT_HISTORY_TOKEN_BUDGET = 8000;

/** The characters-per-token estimate {@link CLIENT_HISTORY_TOKEN_BUDGET} is spent at. */
export const CHARS_PER_TOKEN = 4;

/**
 * How many prior sessions one connect may read. The budget normally stops the
 * walk long before this; the cap is for a client with hundreds of empty
 * sessions (a speaker woken by the TV), where the budget never would.
 */
export const MAX_CLIENT_HISTORY_SESSIONS = 50;

/** How many sessions one `stepClientTranscript` may list. */
export const MAX_CLIENT_TRANSCRIPT_SESSIONS = 500;

/** How many of a transcript's sessions are read at once. */
const TRANSCRIPT_READ_CONCURRENCY = 4;

/** The backend and stream a client's log is read through. */
export type ClientHistoryDeps = {
  backend: SessionStateBackend;
  stream: SessionEventLog;
  logger?: Logger | undefined;
};

/** One stored event, parsed, with the index it is stored at. */
type IndexedEvent = { index: number; event: SessionEvent };

/**
 * Every stored event of `sessionId`, WITH its index — a cursor needs the index,
 * which `stream.read` does not hand back, and the log need not be dense.
 * Flushed first, so a session still live in this process is read whole.
 */
async function readIndexed(deps: ClientHistoryDeps, sessionId: string): Promise<IndexedEvent[]> {
  await deps.stream.flush(sessionId);
  const out: IndexedEvent[] = [];
  let from = 0;
  while (true) {
    const page = await deps.backend.readEvents(sessionId, from, SESSION_EVENT_READ_LIMIT);
    for (const row of page) {
      try {
        out.push({ index: row.index, event: SessionEventSchema.parse(JSON.parse(row.json)) });
      } catch (err: unknown) {
        // The same fail-open the stream's own reader takes for a row this code
        // cannot parse (an older SDK's shape): dropped, and said so.
        deps.logger?.warn?.("Stored session event dropped", {
          sessionId,
          index: row.index,
          error: errorMessage(err),
        });
      }
    }
    const last = page.at(-1);
    if (page.length < SESSION_EVENT_READ_LIMIT || last === undefined) break;
    from = last.index + 1;
  }
  return out;
}

/** What one event costs the model to read, in characters — 0 for events it never sees. */
function costOf(event: SessionEvent): number {
  const message = historyMessageOf(event);
  if (message) return message.content.length;
  // What the model reads of a result again, which is capped — see `modelHistoryOf`.
  // The call half (a name and capped arguments) is small and uncharged.
  if (event.type === "tool.completed") return seededToolResult(event.result).length;
  return 0;
}

/**
 * Where the longest tail of `events` that costs at most `budget` starts, and
 * what it costs — walked newest first, so the session a budget runs out in
 * keeps its END.
 */
function tailWithin(
  events: readonly SessionEvent[],
  budget: number,
): { start: number; spent: number } {
  let start = events.length;
  let spent = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event === undefined) break;
    const cost = costOf(event);
    if (spent + cost > budget) break;
    spent += cost;
    start = i;
  }
  return { start, spent };
}

/**
 * The error codes of a CONNECTION that was DROPPED rather than a statement that
 * failed: postgres.js's `CONNECTION_CLOSED` and Node's `ECONNRESET`. A pooler
 * (Supavisor) drops a connection now and then, and the same statement on a
 * fresh one succeeds — so these, and only these, are retried.
 *
 * Never a TIMEOUT (`CONNECT_TIMEOUT`, `ETIMEDOUT`): that attempt has already
 * spent a whole connect or statement timeout (postgres.js's default connect
 * timeout is 30 s), so retrying it would run far past the start budget while a
 * bind kept going behind a start that had already failed.
 */
const TRANSIENT_CONNECTION_CODES: ReadonlySet<string> = new Set([
  "CONNECTION_CLOSED",
  "ECONNRESET",
]);

/**
 * The wait before each retry of a session-start read on a dropped connection:
 * two retries. Only fast-failing codes are retried
 * ({@link TRANSIENT_CONNECTION_CODES}), so the retries add these waits and two
 * quick round trips to the start (`DEFAULT_SESSION_START_TIMEOUT_MS`), never
 * another timeout.
 */
export const SESSION_START_RETRY_DELAYS_MS: readonly number[] = [50, 200];

/** `err.code` when it is a string — postgres.js and Node both put it there. */
function errorCodeOf(err: unknown): string | undefined {
  if (!isRecord(err)) return undefined;
  const code = err.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Run `op`, again after each of {@link SESSION_START_RETRY_DELAYS_MS} while it
 * fails with a dropped connection. Any other error, or the last
 * transient one, is thrown as is. Only for IDEMPOTENT operations.
 */
async function withTransientRetries<T>(op: () => Promise<T>): Promise<T> {
  for (const delayMs of SESSION_START_RETRY_DELAYS_MS) {
    try {
      return await op();
    } catch (err: unknown) {
      const code = errorCodeOf(err);
      if (code === undefined || !TRANSIENT_CONNECTION_CODES.has(code)) throw err;
      await sleep(delayMs);
    }
  }
  return await op();
}

/** What {@link bindClientSession} answers: bound, or the error that left it unbound. */
export type ClientBindOutcome = { bound: true } | { bound: false; cause: unknown };

/**
 * Record that `sessionId` belongs to `clientId`; answers whether it is bound,
 * and why not when it is not.
 *
 * A transient connection error is retried ({@link SESSION_START_RETRY_DELAYS_MS})
 * — the bind is idempotent: the first client to bind owns the session. A failure
 * that outlasts the retries is logged here and answered with its `cause`, and
 * the caller FAILS THE START naming it (`runtime/session-stream.ts`): a
 * client-naming session left unbound would be indistinguishable, from another
 * process, from an anonymous one, and so resumable by a connection naming no
 * client (`mayResumeSession`). A failed start is retryable; a conversation
 * leaked through a resume is not. Bound for a backend with no client log (the
 * platform's): nothing to bind.
 *
 * @internal
 */
export async function bindClientSession(
  deps: ClientHistoryDeps,
  sessionId: string,
  clientId: string,
): Promise<ClientBindOutcome> {
  const { backend } = deps;
  const { bindClient } = backend;
  if (!bindClient) return { bound: true };
  try {
    await withTransientRetries(() => bindClient.call(backend, sessionId, clientId));
    return { bound: true };
  } catch (err: unknown) {
    deps.logger?.warn?.("Session not bound to its client", {
      sid: sessionId.slice(0, 8),
      error: errorMessage(err),
      ...omitUndefined({ code: errorCodeOf(err) }),
    });
    return { bound: false, cause: err };
  }
}

/**
 * The error a start fails with when its session could not be bound: the cause
 * attached, and its code and message in the message, so an eval or a deploy log
 * names the real failure rather than only the consequence.
 *
 * @internal
 */
export function unboundSessionError(cause: unknown): Error {
  const code = errorCodeOf(cause);
  const message = errorMessage(cause);
  const detail = code === undefined || message.includes(code) ? message : `${code}: ${message}`;
  return new Error(`the session could not be bound to its client (${detail})`, { cause });
}

/**
 * Whether a connection naming `clientId` (or no client) may RESUME `sessionId`.
 *
 * The first client to bind a session owns it (`session-state/clients.ts`). In
 * order, the owner is read from:
 *
 * 1. **This process's identity record** (`sessionClientId`), written
 *    synchronously when the socket that opened the session named a client —
 *    before the session is built, so before its (async) durable bind lands. A
 *    resume racing that bind, or of a session whose bind FAILED, is still
 *    checked while this process remembers it.
 * 2. **The durable binding** (`backend.sessionClient`), which is what survives
 *    a restart.
 * 3. **Neither.** The session was opened ANONYMOUSLY (no client), or is an id
 *    nothing ever opened: it resumes as it always did, by whoever names it.
 *    A client-naming session cannot be in this state — a failed bind fails its
 *    start ({@link bindClientSession}), so it never holds a conversation — and
 *    every id on a backend with no client log (the platform's) is here too.
 *
 * Fails CLOSED: a read that throws answers false. The caller's answer to false
 * is a fresh session, which costs a legitimate client its conversation for one
 * connect, where answering true would hand a stranger someone else's.
 *
 * @internal
 */
export async function mayResumeSession(
  deps: Pick<ClientHistoryDeps, "backend" | "logger">,
  sessionId: string,
  clientId: string | undefined,
): Promise<boolean> {
  const local = sessionClientId({ sessionId });
  if (local !== undefined) return local === clientId;
  const { backend } = deps;
  if (!backend.bindClient) return true;
  try {
    // A backend that binds but cannot say to whom cannot vouch for a resume.
    if (!backend.sessionClient) return false;
    const { sessionClient } = backend;
    const owner = await withTransientRetries(() => sessionClient.call(backend, sessionId));
    return owner === undefined || owner === clientId;
  } catch (err: unknown) {
    deps.logger?.warn?.("Session owner not read; not resuming", {
      sid: sessionId.slice(0, 8),
      error: errorMessage(err),
    });
    return false;
  }
}

/**
 * `clientId`'s recent prior sessions as one event list, oldest first, spent
 * against the budget newest first — see the module doc.
 *
 * `excludeSessionId` is the session being started: a resume restores its OWN
 * log separately, and reading it here too would double every turn it had.
 * Never rejects; a read failure is logged and answers what was read so far.
 *
 * @internal
 */
export async function loadClientHistory(
  deps: ClientHistoryDeps,
  options: {
    clientId: string;
    excludeSessionId: string;
    since?: number | undefined;
    budgetChars?: number | undefined;
  },
): Promise<SessionEvent[]> {
  const { backend } = deps;
  if (!backend.clientSessions) return [];
  const { since } = options;
  let remaining = options.budgetChars ?? CLIENT_HISTORY_TOKEN_BUDGET * CHARS_PER_TOKEN;
  const chunks: SessionEvent[][] = [];
  try {
    const sessions = await backend.clientSessions(options.clientId, {
      since,
      limit: MAX_CLIENT_HISTORY_SESSIONS + 1,
    });
    for (const session of sessions) {
      if (session.sessionId === options.excludeSessionId) continue;
      if (remaining <= 0) break;
      const events = (await readIndexed(deps, session.sessionId))
        .map((e) => e.event)
        .filter((e) => since === undefined || e.meta.at >= since);
      const { start, spent } = tailWithin(events, remaining);
      remaining -= spent;
      if (start < events.length) chunks.unshift(events.slice(start));
      if (start > 0) break;
    }
  } catch (err: unknown) {
    deps.logger?.warn?.("Client history not loaded", { error: errorMessage(err) });
  }
  return chunks.flat();
}

/**
 * The committed lines of `events`, oldest first — `transcriptLineOf`'s rule,
 * so a recovery phrase and a `record: false` line are absent here exactly as
 * they are from the model's own history.
 */
function linesOf(events: readonly IndexedEvent[]): ClientTranscriptMessage[] {
  return transcriptLinesOf(events.map((indexed) => indexed.event));
}

/**
 * What ONE session has said: its committed lines, oldest first, flushed
 * first so a live session is read whole. `SessionEndContext.transcript` and
 * `RouteContext.sessionTranscript` are both this — a session that named no
 * client (a phone call) has a log all the same, which is why it is keyed by
 * session rather than going through `readClientTranscript`.
 *
 * @internal
 */
export async function readSessionTranscript(
  deps: ClientHistoryDeps,
  sessionId: string,
): Promise<ClientTranscriptMessage[]> {
  return linesOf(await readIndexed(deps, sessionId));
}

/** One session's transcript, from its indexed events — lines and settled tool calls in ONE pass. */
function transcriptOf(
  record: ClientSessionRecord,
  events: readonly IndexedEvent[],
): ClientTranscriptSession {
  const session: ClientTranscriptSession = {
    sessionId: record.sessionId,
    startedAt: record.startedAt,
    lastEventIndex: events.at(-1)?.index ?? -1,
    messages: [],
    tools: [],
  };
  const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
  for (const { event } of events) {
    const line = transcriptLineOf(event);
    if (line !== undefined) {
      session.messages.push(line);
    } else if (event.type === "tool.called") {
      calls.set(event.toolCallId, { name: event.toolName, args: event.args });
    } else if (event.type === "tool.completed") {
      const call = calls.get(event.toolCallId);
      session.tools.push({
        name: call?.name ?? event.toolName,
        args: call?.args,
        result: event.result,
        at: event.meta.at,
      });
    }
  }
  return session;
}

/**
 * `clientId`'s log as a transcript — what `stepClientTranscript` answers.
 * Oldest session first; see `StepClientTranscriptOptions` for the two filters.
 *
 * @internal
 */
export async function readClientTranscript(
  deps: ClientHistoryDeps,
  clientId: string,
  options: StepClientTranscriptOptions = {},
): Promise<ClientTranscript> {
  if (!deps.backend.clientSessions) return { sessions: [], supported: false };
  const { since, afterEventIndex: cursor } = options;
  const records = [
    ...(await deps.backend.clientSessions(clientId, {
      since,
      limit: MAX_CLIENT_TRANSCRIPT_SESSIONS,
    })),
  ].reverse();
  // Everything from the cursor's session on; an unknown cursor reads it all.
  const at = cursor ? records.findIndex((r) => r.sessionId === cursor.sessionId) : -1;
  // Each session's read is independent, so a few run at once; order is kept.
  const read = await mapConcurrent(
    at >= 0 ? records.slice(at) : records,
    TRANSCRIPT_READ_CONCURRENCY,
    async (record) => {
      const events = (await readIndexed(deps, record.sessionId)).filter(
        (e) =>
          (since === undefined || e.event.meta.at >= since) &&
          !(cursor && at >= 0 && record.sessionId === cursor.sessionId && e.index <= cursor.index),
      );
      return events.length > 0 ? transcriptOf(record, events) : undefined;
    },
  );
  const sessions = read.filter((s): s is ClientTranscriptSession => s !== undefined);
  return { sessions, supported: true };
}

/**
 * Keys whose string values are STRUCTURE, never something a person said: an
 * event's own tag, its envelope, a message's role, a tool's name and call id.
 * A phrase that happens to spell one ("user") must not break the event.
 */
const STRUCTURAL_KEYS: ReadonlySet<string> = new Set([
  "type",
  "meta",
  "role",
  "toolName",
  "toolCallId",
  "sessionId",
]);

/** `items` mapped by `next`, or the SAME array when no item changed. */
function mapIfChanged(items: readonly unknown[], next: (item: unknown) => unknown): unknown {
  let changed = false;
  const out = items.map((item) => {
    const mapped = next(item);
    if (mapped !== item) changed = true;
    return mapped;
  });
  return changed ? out : items;
}

/**
 * `value` with every phrase replaced by {@link ERASED_TEXT} in each string it
 * holds, at any depth, except under {@link STRUCTURAL_KEYS}; object keys are
 * never touched. Answers the SAME value when nothing matched, so the caller
 * can skip an unchanged row.
 */
function eraseDeep(value: unknown, pattern: RegExp): unknown {
  if (typeof value === "string") {
    const erased = value.replace(pattern, ERASED_TEXT);
    return erased === value ? value : erased;
  }
  if (Array.isArray(value)) return mapIfChanged(value, (item) => eraseDeep(item, pattern));
  if (!isRecord(value)) return value;
  const entries = Object.entries(value);
  const next = mapIfChanged(entries, (entry) => {
    const [key, item] = entry as [string, unknown];
    if (STRUCTURAL_KEYS.has(key)) return entry;
    const erased = eraseDeep(item, pattern);
    return erased === item ? entry : [key, erased];
  });
  return next === entries ? value : Object.fromEntries(next as [string, unknown][]);
}

/** One case-insensitive alternation of `phrases`, each matched literally. */
function phrasePattern(phrases: readonly string[]): RegExp {
  const escaped = phrases.map((phrase) => phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(escaped.join("|"), "gi");
}

/** Every stored row of `sessionId`, raw — flushed first, so a live session's buffer is included. */
async function readRaw(
  deps: ClientHistoryDeps,
  sessionId: string,
): Promise<{ index: number; json: string }[]> {
  await deps.stream.flush(sessionId);
  const out: { index: number; json: string }[] = [];
  let from = 0;
  while (true) {
    const page = await deps.backend.readEvents(sessionId, from, SESSION_EVENT_READ_LIMIT);
    out.push(...page);
    const last = page.at(-1);
    if (page.length < SESSION_EVENT_READ_LIMIT || last === undefined) break;
    from = last.index + 1;
  }
  return out;
}

/**
 * Blank `phrases` in every stored event of `clientId`'s sessions — what
 * `stepEraseFromClientTranscript` does. Each matching row is rewritten in place
 * (`ClientSessionLog.rewriteEvents`), keeping its index and its shape; a row
 * this code cannot parse is left alone, as every reader here leaves it. A
 * backend with no editable client log answers `supported: false`.
 *
 * @internal
 */
export async function eraseFromClientTranscript(
  deps: ClientHistoryDeps,
  clientId: string,
  phrases: readonly string[],
): Promise<{ events: number; supported: boolean }> {
  const { backend } = deps;
  if (!(backend.clientSessions && backend.rewriteEvents)) return { events: 0, supported: false };
  const pattern = phrasePattern(phrases);
  const records = await backend.clientSessions(clientId, {
    limit: MAX_CLIENT_TRANSCRIPT_SESSIONS,
  });
  let events = 0;
  for (const record of records) {
    const rewritten: { index: number; json: string }[] = [];
    for (const row of await readRaw(deps, record.sessionId)) {
      // Parsed, never matched against the raw JSON: a phrase holding a quote or
      // a backslash is spelled differently there, and a pre-filter would miss it.
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.json);
      } catch {
        continue;
      }
      const erased = eraseDeep(parsed, pattern);
      if (erased !== parsed) rewritten.push({ index: row.index, json: JSON.stringify(erased) });
    }
    if (rewritten.length === 0) continue;
    await backend.rewriteEvents(record.sessionId, rewritten);
    events += rewritten.length;
  }
  return { events, supported: true };
}

/**
 * Publish {@link readClientTranscript} over this runtime's log as
 * `stepClientTranscript`'s reader (and {@link eraseFromClientTranscript} as
 * `stepEraseFromClientTranscript`'s eraser), and return how to take both down —
 * which only unpublishes if the slot still holds THIS reader: one process can
 * hold several runtimes (a rebuild, a spec), the last one built is the one a
 * step reads through, and disposing an older one must not unpublish it.
 *
 * @internal
 */
export function publishClientTranscripts(deps: ClientHistoryDeps): () => void {
  const reader: ClientTranscriptReader = (clientId, options) =>
    readClientTranscript(deps, clientId, options);
  const eraser: ClientTranscriptEraser = (clientId, phrases) =>
    eraseFromClientTranscript(deps, clientId, phrases);
  publishClientTranscriptReader(reader);
  publishClientTranscriptEraser(eraser);
  return () => {
    if (publishedClientTranscriptReader() === reader) publishClientTranscriptReader(undefined);
    if (publishedClientTranscriptEraser() === eraser) publishClientTranscriptEraser(undefined);
  };
}

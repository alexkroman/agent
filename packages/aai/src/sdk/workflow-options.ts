// Copyright 2026 the AAI authors. MIT license.
/**
 * The per-call option bags `ctx.workflows` takes.
 *
 * Split from `workflow.ts` on the seam that is already there — these describe
 * one CALL, while what stays behind describes a declaration and the client that
 * serves it — and re-exported from it, so an author's import path is unchanged.
 */

import type { WorkflowRunMeta, WorkflowRunStatus } from "./workflow-run.ts";

/**
 * Per-run options for `WorkflowClient.start` — `ctx.workflows.start`, from a
 * TOOL. A caller OUTSIDE the agent (a page, a script) starts a run through
 * `WorkflowApi.start`, whose options are `WorkflowStartOptions`: the same
 * `key`, and a `signal` where this carries `notify`, which needs a session to
 * speak into.
 * @input
 */
export type StartOptions = {
  /**
   * A caller's own handle on this run, for looking it up again later with
   * `WorkflowClient.find`.
   *
   * **A VOICE agent is broken without it.** `start` resolves with a `runId`; the natural place a tool puts
   * it is a `sessionSlot`, and a session's slot values are swept
   * `SESSION_RESUME_GRACE_MS`
   * after the caller hangs up. So the run outlives the session and the only
   * handle to it does not. A key means a later turn, or a resumed session, can
   * find the run again without the agent maintaining an index of its own in a
   * database it brought. A later CALL is a new session, so it finds the run only
   * under a key that outlives the session — a phone number, an account id, an
   * upload id — passed here or, for every keyless start and the run builtins at
   * once, declared as `agent({ workflowKey })`.
   *
   * Not unique: starting twice with one key is legal and `find` returns the
   * newest first. To make a second start a no-op, pass {@link StartOptions.dedupeKey}.
   *
   * **Defaults to `"session"`, which means the SESSION'S KEY** —
   * `agent({ workflowKey })` resolved for the session, else the session id —
   * wherever the client is session-scoped — a tool's `ctx.workflows`, a
   * session event hook — so a
   * tool that passes nothing gets the key it was always told to pass. The same
   * literal is accepted by every keyed read (`find`, `latest`, `live`,
   * `cancelAll`, `signalRun`), so a `*_status` tool reads back what a start
   * tool started with no key spelled on either side. A client with no session
   * — a workflow body's, a route's, a script's — has no id to resolve it to,
   * so there the default means NO key: a body or a route that wants a run
   * findable passes one explicitly, and `"session"` passed there is likewise
   * dropped rather than recorded as the five-letter string.
   */
  key?: string;
  /**
   * Start at most ONE run of this workflow per `dedupeKey`: when a run started
   * with it already exists — in any status, finished or not — `start` resolves
   * THAT run's id and starts nothing.
   *
   * For the start that can be asked twice for one piece of work: a webhook the
   * sender redelivers (key it by the event id), a hook that fires again for the
   * same thing (`${sessionId}:${watermark}`). Without it each app kept a table
   * of seen ids beside the runs, or double-ran on the retry nobody expected.
   *
   * Scoped to the workflow, and as long-lived as the run: the run's id is derived
   * from the workflow and this key, so two racing starts create one run, and the
   * key is free again only once that run has expired from the journal. The
   * input of a deduplicated start is not compared or stored — the first start's
   * is what ran. Independent of {@link StartOptions.key}; pass both to find the
   * run later.
   */
  dedupeKey?: string;
  /**
   * What this run IS, in a line a person reads — `"call the plumber, due 5 PM"`.
   *
   * A snapshot says which workflow a run belongs to, when it started, its key
   * and where it is, and nothing about which of a dozen `remind` runs this one
   * is: the input is not on a snapshot and a run's progress lines are not
   * durable. So a page listing a household's running tasks had to keep a table
   * of its own beside the runs, written by the tool that started each one and
   * joined back on `runId` — a second store that a failed write left out of
   * step with the first. This is that column, kept WITH the run: it is written
   * by the same statement that creates the run, so it is on every snapshot
   * (`get`, `find`, `recent`, `GET /workflows/runs`) whichever journal the
   * deployment has, and it expires when the run does.
   *
   * Normalized, never refused — a label is a courtesy to a reader, and failing a
   * `start` over one would lose the work: control characters become spaces, the
   * text is trimmed and cut at `MAX_WORKFLOW_RUN_LABEL_CHARS` (200), and what is
   * left empty means no label. Set once, at start; there is no way to change it.
   */
  label?: string;
  /**
   * A SMALL record of what this run is about, kept WITH the run and returned on
   * every snapshot as `WorkflowRunBase.meta` — `{ text: "call the plumber",
   * dueAt: 1767283200000 }`.
   *
   * The run's `input` is not on a snapshot, so a tool that lists or cancels runs
   * ("which reminders do I have?") had nothing structured to read back and
   * encoded it into `label` to parse out again. `meta` is that data, chosen by
   * the author: separate from `input` deliberately, so what becomes readable is
   * a decision rather than everything the body was handed.
   *
   * **Readable by anything that can list the run** — `ctx.workflows`
   * (`get`, `find`, `recent`, `findByKey`), the workflow HTTP API's run routes
   * and so a page, and `clientRunsRoutes`' rows. Never put a secret in it.
   *
   * Flat: values are strings, finite numbers, booleans or `null`. At most 16
   * keys and 2 KB serialized as JSON; anything else makes `start` REJECT (unlike
   * `label`, which is normalized — structured data cut short would be wrong
   * rather than shorter). An empty record means no meta. Set once, at start.
   */
  meta?: WorkflowRunMeta;
  /**
   * Which signed-in CLIENT this run works for — whose provider keys its steps
   * spend when the server was given per-client `credentials`.
   *
   * Defaults to the client of whatever started it: a session's tool or hook
   * (the session's `clientId`), a gated route (`req.clientId`), or a workflow
   * body (its own run's client, so a child inherits it). Name it only where
   * nothing knows it — a public webhook route that looked the user up itself.
   * The workflow HTTP API cannot set it. Journaled with the run; never on a
   * snapshot.
   */
  client?: string;
  /**
   * Have the agent SAY SOMETHING when this run finishes, without being asked.
   *
   * `true` takes the default instruction ("tell the caller the result, briefly,
   * in your own words"); a string replaces it. Either way the agent takes an
   * ordinary interruptible turn built from the run's own output — the model
   * writes the sentence, because it is the only thing that knows what the
   * caller has already heard.
   *
   * **This is what makes "I'll let you know" true.** A voice tool that starts
   * durable work answers the turn immediately and the work lands minutes later
   * with no turn to land in, so before this the caller had to think to ask
   * again — and an agent that had promised an update never gave one.
   *
   * Two limits, both by construction. It reaches the session that STARTED the
   * run and only while that session is alive: a run outlives the call, and an
   * announcement into a call that has ended is nobody's. And it needs a
   * transport that can take an unprompted turn — pipeline mode can, S2S has no
   * such verb, so on an S2S agent this is a logged no-op rather than an error.
   * Both are why `key` stays the durable handle: the next call finds the run.
   */
  notify?: boolean | string;
};

/**
 * Options for `WorkflowClient.find`.
 *
 * @input
 */
export type FindOptions = {
  /**
   * Most runs to return, newest first. Defaults to
   * `DEFAULT_WORKFLOW_FIND_LIMIT` and is clamped to
   * `MAX_WORKFLOW_FIND_LIMIT`.
   */
  limit?: number;
  /**
   * Only runs in one of these statuses. Omitted, every status.
   *
   * As in `FindByKeyOptions`: the `limit` newest runs are read first and the
   * filter applies to those, so pass a larger `limit` to look further back —
   * `find(remind, key, { statuses: ["pending", "running"], limit: 100 })` is
   * "every reminder still to go off".
   */
  statuses?: readonly WorkflowRunStatus[];
};

/**
 * Options for `WorkflowClient.findByKey`.
 *
 * @input
 */
export type FindByKeyOptions = {
  /**
   * Only runs created at or after this instant (epoch milliseconds or a `Date`).
   */
  since?: number | Date;
  /** Only runs in one of these statuses. Omitted, every status. */
  statuses?: readonly WorkflowRunStatus[];
  /**
   * Most runs to return, newest first ACROSS workflows. Defaults to
   * `DEFAULT_WORKFLOW_FIND_LIMIT` and is clamped to `MAX_WORKFLOW_FIND_LIMIT`;
   * each workflow is read to the same limit before the merge.
   */
  limit?: number;
  /**
   * `false` to leave a completed run's `output` unread — it is `undefined` on
   * every snapshot returned. Default `true`.
   *
   * For a caller that lists runs and never looks at what they returned (a
   * "what is running" panel polling every few seconds): each completed run's
   * output can be a store read of its own, paid for nothing.
   */
  withOutput?: boolean;
};

/**
 * Options for `WorkflowClient.wakeUp`.
 *
 * @input
 */
export type WakeUpOptions = {
  /**
   * Interrupt only the `sleep()` calls carrying these correlation ids. Omitted,
   * every pending sleep in the run is interrupted, which is what a "do it now"
   * button means.
   */
  correlationIds?: string[];
};

/**
 * Options for `WorkflowClient.stream`.
 *
 * @input
 */
export type StreamOptions = {
  /**
   * Which of the run's streams to read. A run may keep several — `getWritable`
   * takes the same option — so a workflow can separate, say, progress from log
   * output. Omitted, this is the run's default stream.
   */
  namespace?: string;
  /**
   * Chunk index to start from, 0-based and INCLUSIVE — the chunk at this index
   * is the first one you receive. Negative counts back from the end (`-3` reads
   * the last three), which is what a reconnecting reader wants when it does not
   * know how far it got.
   *
   * Defaults to 0 — the whole stream from the beginning, since chunks are
   * retained with the run rather than being live-only. `0` and an omitted value
   * are the same request, which is what makes a cursor safe to send
   * unconditionally: a reader that has consumed `n` chunks passes `n` and
   * receives exactly what it has not seen, with no special case for `n === 0`.
   *
   * **Inclusive is a decision, not a description**, and the alternative shipped
   * briefly. An EXCLUSIVE floor ("what came after the index I last saw") reads
   * naturally for a poll loop and cannot be spelled here: the cursor before
   * chunk 0 is `-1`, and `-1` already means "the last chunk alone". So it forces
   * every caller to special-case its own origin into an omitted parameter, and
   * the off-by-one at that boundary is what a default `followOutput` was losing
   * — the first progress line of every run.
   */
  startIndex?: number;
};

/**
 * Options for `WorkflowClient.signal` and `WorkflowClient.signalRun`.
 *
 * @input
 */
export type SignalOptions = {
  /**
   * How long to HOLD the payload for a wait the run has not reached yet, in
   * milliseconds.
   *
   * `signal` answers `false` when nothing holds the token, which is the right
   * answer for a run that has moved past its wait — and the wrong one for a run
   * that has not got there: a tool that starts a run and signals it in the same
   * turn usually lands before the body reaches `ctx.waitFor`, and its answer
   * was lost. With a hold, the payload is kept in this process and delivered
   * the moment the run claims a wait on the token, and the call answers `true`
   * for having been taken. A hold that expires unclaimed is dropped. `signalRun`
   * holds for `DEFAULT_SIGNAL_HOLD_MS` unless told otherwise; `signal` holds
   * only when asked.
   *
   * Held in PROCESS MEMORY, not the journal: a hold is a courtesy for the
   * seconds between a start and the body's first wait, and a restart in that
   * window loses it exactly as it would have been lost before.
   */
  holdMs?: number;
};

/**
 * The `StartOptions.key` that means "the session id" — see there.
 *
 * @internal
 */
export const SESSION_KEY = "session";

/**
 * How long `WorkflowClient.signalRun` holds a payload for a wait the run has
 * not reached yet — see `SignalOptions.holdMs`.
 *
 * Five minutes: long enough for a body that transcribes or uploads before it
 * parks, and short enough that a payload for a run that never parks is not held
 * for the life of the process.
 *
 * @public
 */
export const DEFAULT_SIGNAL_HOLD_MS: number = 5 * 60_000;

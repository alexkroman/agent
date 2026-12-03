// Copyright 2026 the AAI authors. MIT license.
/**
 * The slice of the Workflow DevKit `ctx.workflows` touches, as TYPES.
 *
 * Its own module so the two halves of the seam can name it without either
 * importing the other: `workflow/client.ts` takes it as a parameter (which is what
 * lets its specs run with no world), and `workflow-wdk.ts` is the only module in
 * this package that implements it against the real DevKit. Both used to import it
 * from the client, which made the module that must NOT reach the engine the
 * declaring one.
 *
 * Split out of `workflow/client.ts` when that file crossed the file-length cap;
 * these are the part of it that is a contract rather than an implementation.
 */

import type { WorkflowRunMeta } from "@alexkroman1/aai/workflow-api";

/**
 * The slice of the Workflow DevKit this client touches.
 *
 * A seam rather than a direct import, and the reason is testability rather than
 * abstraction for its own sake: `workflow/api`'s `start` resolves a World from
 * the environment at call time, so a unit test of "does `start` validate its
 * input before creating a run" would otherwise need a real Postgres or a
 * `.workflow-data/` directory to answer.
 */
export type WdkAdapter = {
  /**
   * `start({ workflowId }, [input])` — resolves the new run's id.
   *
   * `options.label` is already normalized (`workflow/run-label.ts`) and is
   * written WITH the run, so an adapter that stores runs stores it in the same
   * record; an adapter that ignores it only loses the line a list shows.
   */
  start(workflowId: string, args: unknown[], options?: WdkStartOptions): Promise<string>;
  /** `world.runs.get(runId)` — the raw record, or undefined when there is none. */
  getRun(runId: string): Promise<WdkRunRecord | undefined>;
  /**
   * `world.runs.list({ workflowName })` — newest first, at most `limit`.
   *
   * Takes the compiler's `workflowId`, NOT the declared name: that field holds
   * the machine-readable identifier, so filtering it by the key an agent
   * declares a workflow under matches nothing and reports no runs at all.
   */
  listRuns(workflowId: string, limit: number): Promise<WdkRunRecord[]>;
  /** `getRun(runId).cancel()` — resolves false when the run was already terminal. */
  cancel(runId: string): Promise<boolean>;
  /**
   * `getRun(runId).wakeUp()` — resolves how many pending sleeps were
   * interrupted, and `0` for a run that is gone.
   */
  wakeUp(runId: string, correlationIds: string[] | undefined): Promise<number>;
  /**
   * `resumeHook(token, payload)` — resolves false when no hook holds `token`.
   *
   * Addressed by TOKEN rather than by run id, which is WDK's own shape and the
   * right one: the caller signalling knows what it is answering, not which run
   * happens to be asking. Same throw-vs-answer translation as `cancel` — a
   * token nothing is listening on is an answer.
   */
  signal(token: string, payload: unknown, options?: WdkSignalOptions): Promise<boolean>;
  /**
   * `getRun(runId).getReadable(options)` — the run's own written stream.
   *
   * Synchronous in WDK and here, because the underlying read is LAZY: it defers
   * the run lookup and the encryption-key resolution until a chunk is actually
   * pulled, which is what keeps an unread stream from costing anything.
   */
  readStream(runId: string, options: WdkStreamOptions): ReadableStream<unknown>;
  /**
   * `getReadable().getTailIndex()` — the index of the last chunk written so far,
   * or `-1` for a stream nothing has written to.
   *
   * This is what makes a progress read TERMINATE, and it is not optional. A WDK
   * stream reports `done` only once it has been CLOSED, and a progress channel
   * written by one step after another is never closed — there is no point at
   * which a step knows it is the last. So a reader that waits for the end waits
   * forever, even on a completed run. The tail is the bound instead.
   */
  streamTail(runId: string, options: WdkStreamOptions): Promise<number>;
  /**
   * The completed run's return value, hydrated.
   *
   * Separate from `getRun` because reading it costs a deserialization (and,
   * with encryption on, a key resolution) that a `pending` run has no use for.
   * A snapshot does not call it: a `completed` {@link WdkRunRecord} carries
   * `output` itself.
   */
  readOutput(runId: string): Promise<unknown>;
};

/** What {@link WdkAdapter.start} is told about the run beyond its input. */
export type WdkStartOptions = {
  /** `StartOptions.label`, normalized; absent for none. */
  label?: string | undefined;
  /** `StartOptions.meta`, already checked (`checkRunMeta`); absent for none. */
  meta?: WorkflowRunMeta | undefined;
  /**
   * `StartOptions.dedupeKey`: derive the run id from it and, when that run
   * already exists, resolve its id without creating anything.
   */
  dedupeKey?: string | undefined;
  /**
   * `StartOptions.key`, already resolved (a session-scoped client has turned
   * `"session"` into the id). Journaled WITH the run so a body reads it back as
   * `ctx.key` on every walk — `workflow/replay/run-key.ts`. The key INDEX is
   * the client's own write and not the engine's: it rides {@link index}.
   */
  key?: string | undefined;
  /**
   * `StartOptions.client`, already defaulted by the scoped client that holds
   * it (a session's, a route's). The engine defaults it once more to the
   * client of the run this start is made FROM, so a child inherits it, and
   * journals it as `client!` — `workflow/replay/run-client.ts`.
   */
  client?: string | undefined;
  /**
   * The client's own write for the run's id — its key-index entry — run by
   * the engine CONCURRENTLY with its own journaling of the key, before the
   * first dispatch, so a keyed start costs one round trip of latency rather
   * than two in series. Called with the id `start` resolves with, winner or
   * loser of a dedupe race alike (the index is idempotent on the id). The
   * engine awaits it and never catches: a failed index must not fail the
   * start, so the caller catches inside.
   */
  index?: ((runId: string) => Promise<void>) | undefined;
};

/** What {@link WdkAdapter.signal} is told beyond the payload. */
export type WdkSignalOptions = {
  /**
   * `SignalOptions.holdMs`: keep the payload this long for a wait on `token`
   * the run has not reached yet. Absent or `0`, a token nothing holds answers
   * `false` as it always did.
   */
  holdMs?: number | undefined;
};

/** What {@link WdkAdapter.readStream} passes through to WDK. */
export type WdkStreamOptions = {
  namespace?: string | undefined;
  startIndex?: number | undefined;
};

/**
 * A WDK run record, narrowed to the fields a snapshot is built from.
 *
 * `status` is typed as the WDK union rather than ours even though the two are
 * pinned equal (`workflow-status-align.test.ts`), because this type describes
 * what WDK returns; the mapping to ours is `toSnapshot`'s job.
 */
export type WdkRunRecord = {
  runId: string;
  /**
   * The COMPILER's identifier for the workflow (the `workflowId`), which is
   * what WDK stores under this name. `toSnapshot` translates it to the declared
   * key before anyone reads it.
   */
  workflowName: string;
  status: "pending" | "running" | "completed" | "failed" | "cancelled";
  createdAt: Date | number;
  /**
   * The run's return value, set on a `completed` record and on no other — every
   * adapter MUST carry it there, since a snapshot reads it from the record and
   * nowhere else.
   *
   * On the record rather than behind {@link WdkAdapter.readOutput} because the
   * store that answers `getRun` already read it: `completed` is TERMINAL, so a
   * second read cannot see a newer value, and a snapshot of a finished run was
   * costing two platform round trips for one fact.
   */
  output?: unknown;
  error?: { message: string } | undefined;
  /** `RunRecord.label` — what the run is, absent when it was given none. */
  label?: string | undefined;
  /** `RunRecord.meta` — the run's readable metadata, absent when it was given none. */
  meta?: WorkflowRunMeta | undefined;
  /** `RunRecord.startedAt` — absent until the first delivery, and on a journal without it. */
  startedAt?: number | undefined;
  /** `RunRecord.settledAt` — absent on a live run, and on a journal without it. */
  settledAt?: number | undefined;
};

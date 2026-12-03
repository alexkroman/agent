// Copyright 2026 the AAI authors. MIT license.
/**
 * The engine as the run API already expects it: a {@link WdkAdapter} over a
 * journal, a stream store and a dispatcher.
 *
 * This is the module that made the Workflow DevKit removable. Everything above
 * the nine-method adapter interface — `workflow/client.ts`, the fifteen
 * `workflow-api-*.ts` route modules, the run notifier — was already written
 * against that interface rather than against the DevKit, so replacing the
 * implementation was a one-line change in `workflow/runtime.ts`. The seam is
 * still named `Wdk*` for the thing it replaced; see `workflow/wdk-types.ts`.
 *
 * ## Starting a run and RUNNING one are deliberately separate
 *
 * {@link WorkflowEngine.start} creates the record and hands the run to a
 * dispatcher; it does not execute anything. {@link WorkflowEngine.execute} is
 * what a delivery calls. Keeping them apart is what lets the same engine serve
 * all three deployments without knowing which it is in:
 *
 * - **`aai dev`, host mode, a self-hosted server** — the dispatcher runs the run
 *   in this process, on the next turn of the loop.
 * - **A deployed guest** — the dispatcher POSTs the platform's queue, which
 *   delivers to `/workflow-queue`, which calls `execute`.
 *
 * A `start` that executed inline would make the first case the only one, and it
 * is the case that does not need to be durable.
 *
 * ## A delivery is AT-LEAST-ONCE, and `execute` is written for that
 *
 * Two deliveries of one run may overlap. What keeps that safe is not a lock — a
 * lock is a thing to lose — but the journal: a step already settled is answered
 * from it, and `appendStep` is idempotent on its key, so the loser of a race
 * adopts the winner's value. The one thing a lock WOULD buy is not doing the work
 * twice, which is a cost rather than a correctness problem, so the status
 * compare-and-set below is the only mutual exclusion here.
 */

import type { WorkflowDef } from "@alexkroman1/aai";
import { resolveFailureHandler } from "@alexkroman1/aai/host-internal";
import { isRecord, omitUndefined } from "@alexkroman1/aai/utils";
import { DEFAULT_SIGNAL_HOLD_MS } from "@alexkroman1/aai/workflow-api";
import type { Logger } from "../logger.ts";
import type { ServerCredentials } from "../providers/client-credentials.ts";
import { guestCodeVersion } from "./code-version.ts";
import { dedupedRunId } from "./dedupe-run-id.ts";
import { holdSignal, takeHeldSignal } from "./held-signals.ts";
import {
  isTerminalStatus,
  type JournalStore,
  type RunRecord,
  type StepEntry,
} from "./journal/types.ts";
import { settleRunOutcome } from "./output.ts";
import { runClientEntry } from "./replay/run-client.ts";
import { runKeyEntry } from "./replay/run-key.ts";
import { type ReplayOptions, type ReplayOutcome, replayRun } from "./replay.ts";
import { currentRun } from "./run-context.ts";
import { createStepGate, resolveStepConcurrency, type StepGate } from "./step-gate.ts";
import { type StreamStore, streamNamespace } from "./streams.ts";
import { toWdkRunRecord } from "./wdk-record.ts";
import type {
  WdkAdapter,
  WdkRunRecord,
  WdkSignalOptions,
  WdkStartOptions,
  WdkStreamOptions,
} from "./wdk-types.ts";

/** What one engine needs. */
export type WorkflowEngineOptions = {
  /** The agent's declared workflows, keyed by the name they are declared under. */
  workflows: Readonly<Record<string, WorkflowDef>>;
  journal: JournalStore;
  streams: StreamStore;
  /**
   * Hand a run to whatever will execute it, now or at `at`.
   *
   * May resolve a promise, and a REJECTION means the run was not scheduled. Only
   * one caller awaits it and the split is the point: `execute` does, because its
   * own resolution is what acks a delivery — a re-enqueue that failed silently
   * left a run with a journal row, no queue message, and a platform wake sweep
   * that reads the queue, so nothing would ever boot a guest for it again.
   * `start`, `wakeUp` and `signal` do not: a caller of `ctx.workflows.start` is
   * told the run's id and nothing about its progress, so awaiting there would let
   * a slow queue block a tool call and failing there would give `start` a second
   * failure mode with no better answer than the retry the queue already owns.
   *
   * A dispatcher that cannot fail (the in-process one) still returns nothing,
   * which is why the type is a union rather than `Promise<void>`.
   *
   * `at` is a wall-clock millisecond deadline, set when a body SUSPENDED on
   * `ctx.sleep`. A dispatcher that cannot delay may deliver immediately: the
   * body re-suspends on the same journaled wake time, so the wait is still
   * honoured — it just costs a wasted delivery, which is the right way for a
   * limited dispatcher to be wrong.
   */
  dispatch: (runId: string, at?: number) => void | Promise<void>;
  /** Mints a run id. Injected so a spec can pin one. */
  newRunId: () => string;
  /**
   * How many step bodies may EXECUTE at once in this process.
   *
   * Defaults to `resolveStepConcurrency()`, which reads
   * `AAI_WORKFLOW_STEP_CONCURRENCY` and falls back to
   * `DEFAULT_STEP_CONCURRENCY` — measured against a guest rather than inherited
   * from the world this replaced. A spec passes its own; nothing should pass
   * `Infinity`, which is the state that killed a guest — see
   * `workflow/step-gate.ts`.
   */
  stepConcurrency?: number | undefined;
  /**
   * Each run's client's own provider keys — `RuntimeOptions.credentials`,
   * asked once per walk (`ReplayOptions.credentials`). Absent, every step reads
   * the published env alone.
   */
  credentials?: ServerCredentials | undefined;
  logger: Logger;
};

/** The engine, which is an adapter plus the door a delivery comes through. */
export type WorkflowEngine = WdkAdapter & {
  /**
   * Execute one run to a terminal status.
   *
   * Idempotent in the sense that matters: calling it on a run that is already
   * terminal is a no-op, and calling it on a partially-executed run resumes from
   * the journal. Resolves the status the run ended on, or `undefined` when there
   * was no such run.
   */
  execute(runId: string, signal?: AbortSignal): Promise<RunRecord["status"] | undefined>;
};

/** A journal record as the run API reads it; the mapping is `workflow/wdk-record.ts`'s. */
function toWdkRecord(record: RunRecord): WdkRunRecord {
  // The DECLARED key; the field keeps the DevKit's name because `WdkRunRecord` is the run API's shape.
  return toWdkRunRecord({ ...record, workflowName: record.workflow });
}

/**
 * The entries a WINNING start journals before the first dispatch: the run's
 * correlation key (`key!`, `replay/run-key.ts`) and its client (`client!`,
 * `replay/run-client.ts`). The client defaults to the run this start is made
 * FROM — a body's own `ctx.workflows`, or a step's — so a child works for
 * whoever its parent does.
 */
function startEntries(options: WdkStartOptions | undefined): StepEntry[] {
  const client = options?.client ?? currentRun()?.client;
  return [
    ...(options?.key === undefined ? [] : [runKeyEntry(options.key)]),
    ...(client === undefined || client === "" ? [] : [runClientEntry(client)]),
  ];
}

/**
 * Build the engine.
 *
 * @internal
 */
export function createWorkflowEngine(options: WorkflowEngineOptions): WorkflowEngine {
  const { workflows, journal, streams, dispatch, newRunId, logger } = options;
  // One gate for the ENGINE, not one per run: what it protects is process
  // memory, and a deployed guest serves every run of its slug.
  const gate: StepGate = createStepGate(options.stepConcurrency ?? resolveStepConcurrency());

  /**
   * The abort controller of every walk in flight, by run — what `cancel` stops.
   *
   * A SET per run rather than one controller each, because a delivery is
   * at-least-once and two walks of one run may overlap (see this module's doc).
   * A cancel has to reach both, and the loser of that race removing "the"
   * controller on its way out would leave the winner unstoppable.
   */
  const inFlight = new Map<string, Set<AbortController>>();

  /**
   * Hand a run to the dispatcher without waiting for it to be accepted.
   *
   * The three callers whose own answer is not an ack — see
   * {@link WorkflowEngineOptions.dispatch} for why each is deliberately not
   * fallible. `execute` is the one that awaits. No deadline, because all three
   * mean NOW: a `start` has a body to walk, and a wake or a signal has an answer
   * the body is waiting to read.
   *
   * The rejection is dropped, not swallowed: a dispatcher that can fail logs
   * its own (`createPlatformDispatch`), and the catch keeps an unhandled
   * rejection — which ends the process — out of a tool's `start`.
   */
  function dispatchDetached(runId: string): void {
    void Promise.resolve(dispatch(runId)).catch(() => undefined);
  }

  /**
   * Fail a run for a reason the ENGINE found before the body ran.
   *
   * Two callers, both "this delivery can never succeed": the workflow is no
   * longer declared, and the stored input is not a record. Sharing them is not
   * about the three lines — it is that both must WRITE the failure rather than
   * leaving the run `pending` forever, which is the silent version of the same
   * outcome, and a second copy is the one that would forget the log line.
   */
  async function abandon(runId: string, workflow: string, message: string): Promise<"failed"> {
    await journal.setStatus(runId, "failed", { error: { message }, settledAt: Date.now() });
    logger.warn?.("Workflow run abandoned", { runId, workflow, reason: message });
    return "failed";
  }

  /**
   * Record what one delivery's replay resolved to.
   *
   * Split from `execute`, which decides whether this delivery may run the body
   * at all; this decides what the run becomes afterwards.
   */
  async function recordOutcome(
    runId: string,
    workflow: string,
    outcome: ReplayOutcome,
  ): Promise<RunRecord["status"] | undefined> {
    if (outcome.kind === "suspended") {
      // The run stays `running` — it IS in progress, just not executing. A
      // cancel that landed while the body was in flight must not be
      // re-dispatched, so the status is re-read rather than assumed: this is the
      // one arm that does not write it.
      const current = (await journal.getRun(runId))?.status;
      // A timer schedules its own next delivery; a HOOK does not, and that is
      // the point of the undefined. Nothing but a signal ends a hook wait, so
      // dispatching anyway would poll a run that may be parked for a week — and
      // `signal` re-delivers it when the answer arrives.
      //
      // AWAITED, unlike every other dispatch in this module: `execute`'s
      // resolution is what acks the delivery this suspend came in on, so a
      // re-enqueue that failed has to fail the delivery too. Otherwise the
      // platform is told to forget a message whose replacement was never
      // accepted, and the run is scheduled by nothing — the platform's wake sweep
      // reads the QUEUE. Failing it instead retries the ORIGINAL message.
      if (current === "running" && outcome.wakeAt !== undefined) {
        await dispatch(runId, outcome.wakeAt);
      }
      return current;
    }

    // What the run BECOMES is decided next door, and before the write: a body
    // that completed may still have produced something its own workflow's
    // `output` schema denies, which is a failed run rather than a `completed`
    // one carrying an impossible output. `workflow/output.ts` argues that, and
    // deciding it in a module that touches no store is what keeps a journal
    // blip from ever reading as one — see "A failure of the JOURNAL is not a
    // failure of the RUN".
    const terminal = await settleRunOutcome(workflows[workflow], workflow, runId, outcome, logger);
    // `expect` excludes the terminal statuses, which is what stops a run
    // CANCELLED mid-flight from being overwritten as completed by the worker
    // that had not noticed. The body ran to the end either way; what the cancel
    // decided is what the run is recorded as.
    // The settle instant rides the terminal write — `RunRecord.settledAt`.
    const moved = await journal.setStatus(
      runId,
      terminal.status,
      { ...terminal.patch, settledAt: Date.now() },
      ["running"],
    );
    if (!moved) return (await journal.getRun(runId))?.status;
    return terminal.status;
  }

  /**
   * Walk one delivery's body, under a signal `cancel` can abort.
   *
   * Split from `execute` for the reason `recordOutcome` was: the two answer
   * different questions — `execute` decides whether this delivery may run the
   * body at all, and this owns the WALK, which now has a lifetime (a controller
   * registered while it runs) as well as an outcome. Together Biome measured
   * them at complexity 22.
   */
  async function runWalk(
    runId: string,
    walk: Pick<
      ReplayOptions,
      "workflow" | "input" | "run" | "onFailure" | "steps" | "sleeps" | "startedUnder"
    >,
    callerSignal: AbortSignal | undefined,
  ): Promise<RunRecord["status"] | undefined> {
    // One controller per WALK, registered before the body can run, so `cancel`
    // has something to abort. A caller's own signal is COMBINED rather than
    // replaced, and the two stay distinguishable below: an abort this engine
    // raised is the run's own answer, an abort the caller raised is theirs.
    const controller = new AbortController();
    const walking = inFlight.get(runId) ?? new Set<AbortController>();
    walking.add(controller);
    inFlight.set(runId, walking);
    try {
      return await recordOutcome(
        runId,
        walk.workflow,
        await replayRun({
          ...walk,
          runId,
          journal,
          streams,
          signal: callerSignal
            ? AbortSignal.any([callerSignal, controller.signal])
            : controller.signal,
          gate,
          logger,
          ...omitUndefined({ credentials: options.credentials }),
        }),
      );
    } catch (err: unknown) {
      // Not ours: a caller-supplied signal, or a real failure of the journal.
      if (!(controller.signal.aborted && err === controller.signal.reason)) throw err;
      // `cancel` stopped this walk, and the status it wrote is the answer. A
      // rejection here would have the delivery answer 500 for a run somebody
      // deliberately stopped, and the queue would retry it until the abandonment
      // budget ran out — reporting a cancel as an outage.
      return (await journal.getRun(runId))?.status;
    } finally {
      walking.delete(controller);
      // Only once the LAST walk of this run is out: an entry left behind is a
      // leak, and one removed early leaves a concurrent walk unstoppable.
      if (walking.size === 0) inFlight.delete(runId);
    }
  }

  return {
    async start(workflow: string, args: unknown[], options?: WdkStartOptions): Promise<string> {
      // `args` is the adapter's shape — the DevKit's `start` was variadic. A
      // body takes one input, so a second element would be silently dropped —
      // refused instead: the one caller is `workflow/client.ts`, and it changed.
      if (args.length !== 1) {
        throw new Error(`workflow ${workflow} takes one input, got ${args.length} argument(s)`);
      }
      if (!workflows[workflow]) {
        throw new Error(`no workflow declared as ${JSON.stringify(workflow)}`);
      }
      // A dedupe key DERIVES the id: racing starts meet at one `createRun` (`dedupe-run-id.ts`).
      const dedupeKey = options?.dedupeKey;
      const runId = dedupeKey === undefined ? newRunId() : dedupedRunId(workflow, dedupeKey);
      const existing = async () => dedupeKey !== undefined && (await journal.getRun(runId));
      if (await existing()) {
        // The loser's caller still indexes the run it was answered with.
        await options?.index?.(runId);
        return runId;
      }
      const created = await journal
        .createRun({
          runId,
          workflow,
          status: "pending",
          createdAt: Date.now(),
          input: args[0],
          // Which CODE this run starts against (`workflow/code-version.ts`); the
          // label rides the same insert, so no reader sees the run without it.
          ...omitUndefined({
            codeVersion: guestCodeVersion(),
            label: options?.label,
            meta: options?.meta,
          }),
          // The loser of a dedupe race: the winner's run is the answer, and theirs to dispatch.
        })
        .then(
          () => true,
          async (err: unknown) => {
            if (await existing()) return false;
            throw err;
          },
        );
      // The correlation key, journaled as the entry `key!` BEFORE the first
      // dispatch so the first walk already reads it as `ctx.key` —
      // `workflow/replay/run-key.ts`. Only the winner writes it: the loser of
      // a dedupe race is answering for a run whose start already did. The
      // caller's key-INDEX write (`WdkStartOptions.index`) rides the same
      // wait, so the two round trips overlap rather than queue.
      await Promise.all([
        ...(created ? startEntries(options).map((entry) => journal.appendStep(runId, entry)) : []),
        options?.index?.(runId),
      ]);
      // After the record exists, never before: a dispatcher that delivered first
      // would race a worker against `createRun` and find no such run.
      if (created) dispatchDetached(runId);
      return runId;
    },

    async execute(runId: string, signal?: AbortSignal): Promise<RunRecord["status"] | undefined> {
      // ONE round trip for the whole opening, and it used to be two. Nothing a
      // delivery opens with depends on the record: the three reads are each a pure
      // function of the run id and the compare-and-set carries its own guard, so
      // all four are issued together and read in order below — one
      // `POST /:slug/workflow-journal` of latency for four calls rather than one
      // and then three, at ~840 ms each (see "A journal read is a round trip" in
      // this package's guide). The no-op catches are only so an early return
      // cannot leave a rejection unhandled.
      const opening = journal.getRun(runId);
      void opening.catch(() => undefined);
      // The two the WALK itself opens with (`ReplayOptions.steps` / `.sleeps`).
      // The wait snapshot costs a run with no waits one round trip per delivery,
      // concurrent so free, and saves a polling run one per elapsed sleep per
      // delivery — the term that grows.
      const steps = journal.readSteps(runId);
      void steps.catch(() => undefined);
      const sleeps = journal.readSleeps(runId);
      void sleeps.catch(() => undefined);
      // Compare-and-set, so exactly one delivery announces the run as started. An
      // overlapping delivery still wins it — `running` is in `expect` — so the only
      // way to lose is a status this delivery may not run, the window a cancel
      // arriving just before the walk lands in; the loser proceeds anyway, and this
      // module's doc says why the journal and not a lock makes that safe. That same
      // `expect` is what lets it be issued WITHOUT the record: a run this delivery
      // may not walk answers `false` rather than moving, and a `failed` an abandon
      // below wrote first is outside the set too, so neither order changes where
      // the run ends up — at the cost of a transient `running` on a doomed run.
      // `startedAt` rides every announcement and the journal keeps the FIRST
      // — `RunStatusPatch` — so a redelivery cannot move the run's start.
      const announceStarted = (): Promise<boolean> =>
        journal.setStatus(runId, "running", { startedAt: Date.now() }, ["pending", "running"]);
      const started = announceStarted();
      void started.catch(() => undefined);

      const record = await opening;
      if (!record) return undefined;
      // A terminal run is DONE, and a redelivery of one is ordinary rather than
      // an error: the platform's queue acks on a 200, so any delivery whose ack
      // was lost arrives again after the run finished.
      if (isTerminalStatus(record.status)) return record.status;

      const def = workflows[record.workflow];
      // The agent no longer declares this workflow — a redeploy that renamed or
      // removed one, with a run still in flight. There is no body to replay.
      if (!def) {
        return abandon(runId, record.workflow, `workflow ${record.workflow} is no longer declared`);
      }

      // The input crossed a wire to get here, and a body's parameter is an object
      // because a workflow's schema is an object schema. So this is a genuine
      // boundary check rather than a cast in checked clothing: a non-record input
      // means the store gave back something no `start` could have written, and
      // replaying a body against it would fail somewhere deeper and less legibly.
      if (!isRecord(record.input)) {
        return abandon(
          runId,
          record.workflow,
          `workflow run ${runId} has a malformed input record`,
        );
      }

      // A LOST eager set is re-asked rather than believed, and that half cannot be
      // skipped: issued beside the record read, it can reach the store ahead of
      // the `createRun` a racing `start` has in flight and answer `false` for a
      // run that exists by the time the record does. Believing it declines a LIVE
      // run, and that delivery may be the last one anybody sends —
      // `workflow/concurrent-delivery.test.ts` shrinks to exactly that. The
      // re-ask is the original sequential set in its original position, so only a
      // loser pays. What the run BECAME is then re-read rather than assumed, as
      // `recordOutcome`'s suspend arm does.
      if (!((await started) || (await announceStarted()))) {
        return (await journal.getRun(runId))?.status;
      }

      return runWalk(
        runId,
        {
          workflow: record.workflow,
          input: record.input,
          run: def.run,
          onFailure: resolveFailureHandler(def.onFailure),
          steps,
          sleeps,
          // The version this run STARTED against, for the divergence message to
          // compare against this process's. Passed even when absent: the field
          // takes `undefined` and the comparison reads it as unknown.
          startedUnder: record.codeVersion,
        },
        signal,
      );
    },

    async getRun(runId: string): Promise<WdkRunRecord | undefined> {
      const record = await journal.getRun(runId);
      return record ? toWdkRecord(record) : undefined;
    },

    async listRuns(workflow: string, limit: number): Promise<WdkRunRecord[]> {
      return (await journal.listRuns(workflow, limit)).map(toWdkRecord);
    },

    async cancel(runId: string): Promise<boolean> {
      // "True when THIS call is what ended it" — the contract
      // `WorkflowClient.cancel` promises. The compare-and-set answers it
      // directly, which is the one place this engine is simpler than the adapter
      // it replaces: `workflow-wdk.ts` needed a speculative read plus two
      // error-class predicates plus a cause-chain walk to reach the same
      // boolean, because the DevKit signalled all three outcomes by throwing and
      // did so differently per world.
      const ended = await journal.setStatus(runId, "cancelled", { settledAt: Date.now() }, [
        "pending",
        "running",
      ]);
      // And STOP the body, which is the half `WorkflowClient.cancel`'s "Stop a
      // run" promises and a status write cannot keep on its own. `replayRun`
      // checks an `AbortSignal` before each step and no production caller ever
      // supplied one — `deliver()` calls `execute(runId)` bare, and so does
      // `BuiltWorkflowClient.execute` — so a cancelled run ran every remaining
      // step to completion and had only its final status write refused.
      //
      // Only when THIS call is what ended it: the call that did owns the abort,
      // and a `false` is a run that was already terminal or never existed.
      if (ended) for (const controller of inFlight.get(runId) ?? []) controller.abort();
      return ended;
    },

    async wakeUp(runId: string, correlationIds: string[] | undefined): Promise<number> {
      const stopped = await journal.wakeSleeps(runId, correlationIds);
      // Re-deliver so the woken body actually continues, rather than waiting out
      // the deadline it was told to skip. Only when something was stopped: a
      // `wake` on a run that is not waiting is an ordinary answer (0) and must
      // not cost a delivery.
      if (stopped > 0) dispatchDetached(runId);
      return stopped;
    },

    async signal(token: string, payload: unknown, options?: WdkSignalOptions): Promise<boolean> {
      const runId = await journal.deliverHook(token, payload);
      // `false` is what "no hook holds this token" means, and it is the ORDINARY
      // answer rather than an error: a token whose run has moved past its wait,
      // finished, or was never started is indistinguishable to the caller, and a
      // caller that had to catch this would catch it on the happy path.
      //
      // Unless the caller asked for a HOLD: the run may not have reached its
      // wait yet, and the payload is kept for the wait to take when it is
      // claimed (`workflow/held-signals.ts`). `true` for having been taken —
      // the hold is the taking, as the caller's doc says.
      if (!runId) {
        const asked = options?.holdMs ?? 0;
        if (!(asked > 0)) return false;
        // `Infinity` is a hold nothing purges: clamped to the default window
        // rather than refused, because the caller asked to hold and a bounded
        // hold is what a hold is (`workflow/held-signals.ts`).
        const holdMs = Number.isFinite(asked) ? asked : DEFAULT_SIGNAL_HOLD_MS;
        holdSignal(token, payload, holdMs);
        // The wait can be CLAIMED between the miss above and the hold: the wait
        // side reads the hold exactly once, right after its claim (`answerHeld`
        // in `replay/waits.ts`), so a claim landing in that gap found nothing and
        // parked — and nothing re-dispatches a hold. One retry closes the gap. A
        // delivery now means the wait was open, so the hold is taken back (or a
        // later wait on the token would read a stale answer) and the run is
        // re-walked to read the journaled payload; a second miss means the hold
        // stands, for the claim still to come. At most one of the two sides
        // delivers — `deliverHook` refuses a hook already answered.
        const claimed = await journal.deliverHook(token, payload);
        if (!claimed) return true;
        takeHeldSignal(token);
        dispatchDetached(claimed);
        return true;
      }
      // The answer is stored; the body has to be re-walked to read it.
      dispatchDetached(runId);
      return true;
    },

    async streamTail(runId: string, streamOptions: WdkStreamOptions): Promise<number> {
      return streams.tail(runId, streamNamespace(streamOptions.namespace));
    },

    readStream(runId: string, streamOptions: WdkStreamOptions): ReadableStream<unknown> {
      // A snapshot of what is written, closed at the tail. That is a real
      // difference from the DevKit's stream, which stayed open, and it is the
      // better shape for the one thing the interface documents the tail for: a
      // progress channel is never closed by its writer, so a reader that waits
      // for the end waits forever. Bounding the read HERE means the caller's
      // `finally`-cancel is a formality rather than the only thing preventing a
      // leaked pump — the failure `workflow-wdk.ts`'s `streamTail` had to
      // measure and defend against.
      return new ReadableStream<unknown>({
        async start(controller) {
          try {
            for (const chunk of await streams.read(runId, streamOptions)) {
              controller.enqueue(chunk.value);
            }
            controller.close();
          } catch (err: unknown) {
            controller.error(err);
          }
        },
      });
    },

    async readOutput(runId: string): Promise<unknown> {
      const record = await journal.getRun(runId);
      // Only meaningful on a completed run, which is the caller's precondition
      // (`toSnapshot` reads it having observed `completed`). Answering
      // `undefined` for anything else rather than polling is the deliberate
      // difference from the DevKit, whose `returnValue` waited on a pending run
      // at 1s intervals with no ceiling — so a speculative read there turned a
      // snapshot into a wait for the whole run.
      return record?.status === "completed" ? record.output : undefined;
    },
  };
}

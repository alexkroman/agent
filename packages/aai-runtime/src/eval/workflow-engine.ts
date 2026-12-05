// Copyright 2026 the AAI authors. MIT license.
/**
 * The in-process engine an eval's workflow runs execute on — and it is NOT
 * durable. Read that first, because everything else here follows from it.
 *
 * ## What this is, and the one thing it can never be
 *
 * A `"use workflow"` body is only durable after the Workflow DevKit's builder
 * has transformed it: the transform is what turns each `"use step"` declaration
 * into a dispatcher, and the queue behind that dispatcher is what journals a
 * result, replays a resume and retries a failure. An eval imports the body
 * through a test runner with no bundler in the path, so **the body is an
 * ordinary async function**, and `ctx.step` is this engine's. There is no
 * journal, no replay, no suspension, and no `ReplayDivergenceError` — but a
 * step IS retried, under its own `StepOptions` (see "A step's retry policy
 * applies" below).
 * `def.run.workflowId` is not even set — the compiler is what attaches it, which
 * is why {@link createEvalWorkflowEngine} has to attach a synthetic one before
 * the real client will start anything.
 *
 * So what an eval written on this measures is what the body DOES: which steps
 * run, in what order, what they ask a provider, what the run returns, and what it
 * narrated on the way. What it cannot measure is every property the word
 * "durable" refers to. Do not name or report a case here in a way that implies
 * one — the same rule `eval/stub-speech.ts` states at the audio boundary, for
 * the same reason: the seam is where a reader forgets.
 *
 * The tier that DOES exercise the real thing end to end is `aai-cli`'s
 * `dev-workflow.scenario.test.ts` — a built project, a real world, a real queue,
 * a run that really suspends and resumes. One tier below it, and reachable from
 * an ordinary unit spec, is `runWorkflow` from
 * `@alexkroman1/aai-runtime/testing`: the real replay engine over a memory
 * journal, which is enough for a suspension, a resume, a retry, a signal and a
 * dead worker. What it does not carry is an LLM or the assertion readers below,
 * which is why an EVAL still wants this engine — the two answer different
 * questions about the same body.
 *
 * ## What IS the code a deployment runs
 *
 * Everything above the engine. This module implements {@link WdkAdapter} — the
 * seam `workflow/client.ts` was already written against so its own specs need no
 * world — and `openEvalWorkflows` hands it to the real
 * `createWorkflowClient`. So the input validation, the def→name mapping, the
 * correlation-key index, the snapshot discriminated union, `find`/`recent`'s
 * bounded reads and `lastLine`'s tail-first rule are all the production
 * implementations, unchanged.
 *
 * Four adapter methods have no honest in-process answer, and each says so rather
 * than pretending:
 *
 * | method | here | why |
 * | --- | --- | --- |
 * | `cancel` | marks the run cancelled; the body keeps going | there is no queue to stop delivering to |
 * | `wakeUp` | `0` | a sleep is skipped, not suspended — nothing is asleep to wake |
 * | `ctx.waitFor` | a TIMED wait resolves `undefined`; an unbounded one rejects | a deadline that nobody answered is an honest outcome; an open wait has none |
 * | `signal` | `false`, or `true` with a `holdMs` | nothing here registers a waitpoint; a HELD payload is kept for a `waitFor` the body reaches, as production keeps it |
 * | `readOutput` | the value the body returned | no serialization round trip, so a value a real journal would refuse passes here |
 *
 * ## A step's retry policy applies
 *
 * `ctx.step(name, fn, options)` is the interception point, so a step runs under
 * the policy the replay engine gives it, decided by the SAME function
 * (`workflow/replay/retry-policy.ts`): a thrown error is retried up to
 * `options.maxAttempts ?? DEFAULT_STEP_MAX_ATTEMPTS`, a `FatalError` fails at
 * once, and a `RetryableError` naming a `Retry-After` is waited out under
 * `options.maxWaits` without spending an attempt. Each retry is narrated with
 * the replay engine's own line and recorded on the run
 * ({@link EvalRunRecord.steps}). The delay is SKIPPED by default
 * (`retryDelays: "record"`), so a scripted case stays fast; `describeWorkflowEval`
 * really waits it out in a LIVE run, which is what lets a live eval ride out a
 * provider's 429 the way a deployed run does. `retries: false` runs every step
 * once.
 *
 * What does not apply is everything the JOURNAL buys: a retried step re-runs in
 * the same process, so a crash between attempts, the attempt LEASE and a
 * duplicate delivery are not modelled. A bare `"use step"` call (no `ctx.step`)
 * still has no interception point and is never retried here.
 *
 * ## The published slots ARE the observable surface
 *
 * Three are always filled: a step narrates through `publishStepReporter`, reads
 * credentials through `publishStepEnv`, and reads its own attempt through
 * `publishStepInfoReader` — which answers the step's real name, key, attempt
 * and ceiling inside a `ctx.step`, and `undefined` outside one, as the
 * production reader does. What makes a body like
 * `link-digest-workflow`'s drivable at all. A body's WAITS need no slot — `ctx.sleep` and
 * `ctx.waitFor` are `evalCtx`'s to answer, where the DevKit's `sleep()` looked
 * for a `Symbol.for("WORKFLOW_SLEEP")` global and threw without one. Two more are
 * filled only when a caller supplies one
 * ({@link EvalWorkflowEngineOptions.stepFetch}, `.speech`), and both are
 * unpublished on release either way — a slot this call left empty may hold a
 * PREVIOUS engine's value.
 *
 * Every one of them is process-global and publishing REPLACES, so one engine at a
 * time — the same constraint `installStubSpeechProviders` carries, and the reason
 * {@link EvalWorkflowEngine.release} is not optional.
 *
 * Narration is attributed to a run with an `AsyncLocalStorage`, which is the only
 * thing that can do it: `stepReport()` takes no run id (a real step is dispatched
 * with one), and a fan-out has several steps narrating at once.
 *
 * @module
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { DEFAULT_STEP_MAX_ATTEMPTS } from "@alexkroman1/aai";
import {
  asFailureError,
  pollWorkflow,
  publishSpeechSynthesizer,
  publishStepEnv,
  publishStepFetch,
  publishStepInfoReader,
  publishStepReporter,
  reportWorkflow,
  resolveFailureHandler,
  sayOnClientWorkflow,
  signalTokenFor,
  waitForSignalWorkflow,
} from "@alexkroman1/aai/host-internal";
import { sleep } from "@alexkroman1/aai/internal";
import type { StepInfo } from "@alexkroman1/aai/step";
import { errorMessage, isRecord, omitUndefined } from "@alexkroman1/aai/utils";
import type {
  StepOptions,
  WaitForOptions,
  WaitForSchemaOptions,
  WorkflowContext,
  WorkflowDef,
} from "@alexkroman1/aai/workflow-api";
import { holdSignal, takeHeldSignal } from "../workflow/held-signals.ts";
import {
  assertMaxWaits,
  type Budgets,
  decideRetry,
  type RetryPolicy,
  reportRetry,
} from "../workflow/replay/retry-policy.ts";
import { checkedStepOutput } from "../workflow/replay/schema.ts";
import { toWdkRunRecord } from "../workflow/wdk-record.ts";
import type { WdkAdapter, WdkRunRecord } from "../workflow/wdk-types.ts";

import type {
  EvalBody,
  EvalRunRecord,
  EvalStepAttempts,
  EvalWorkflowEngine,
  EvalWorkflowEngineOptions,
} from "./workflow-engine-types.ts";

/** A recorded value this engine fills in as the step goes. */
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

// Every type this engine takes or records lives one file over — see that module's
// doc for the seam. Re-exported rather than reached through a second import path,
// because they are part of THIS module's surface: `eval-barrel.ts` publishes them
// from here.
export type {
  EvalEmitted,
  EvalRunRecord,
  EvalSleep,
  EvalStepAttempts,
  EvalWorkflowEngine,
  EvalWorkflowEngineOptions,
} from "./workflow-engine-types.ts";

/** Ids are per engine, so a case can assert on the string a tool was handed. */
let engines = 0;

/**
 * Build the in-process engine, publishing what a step reads.
 *
 * **This used to stamp a synthetic `workflowId` onto every body, and the fact
 * that it no longer has to is the shape of the DevKit removal.**
 * `createWorkflowClient` read `def.run.workflowId` and refused without one,
 * because on every real path a compile-time transform had attached it — so an
 * eval, which imports a body through a test runner with no bundler in the path,
 * had to forge one and give it back on `release()`. A workflow is identified by
 * its declared key now, which an eval has for free.
 *
 * @see the module doc for what an eval run does NOT exercise.
 */
export function createEvalWorkflowEngine(opts: EvalWorkflowEngineOptions): EvalWorkflowEngine {
  engines += 1;
  const prefix = `eval-${engines}`;
  const runs = new Map<string, EvalRunRecord>();
  const byName = new Map<string, { name: string; def: WorkflowDef }>();

  for (const [name, def] of Object.entries(opts.workflows)) {
    // FIRST key wins, matching `createWorkflowClient`'s own index: the same def
    // declared under two names is legitimate and a run of it carries no trace of
    // which one a caller meant, so both sides have to pick the same one.
    if (!byName.has(name)) byName.set(name, { name, def });
  }

  // The narration channel. `stepReport()` and `stepEmit()` carry no run id — a real step
  // is dispatched with one — so the only thing that can attribute a line is the
  // async context the body is running in.
  const current = new AsyncLocalStorage<EvalRunRecord>();
  publishStepReporter((chunk, options) => {
    const record = current.getStore();
    if (record === undefined) return;
    if (options?.namespace === undefined) record.reported.push(String(chunk));
    else record.emitted.push({ namespace: options.namespace, chunk });
  });
  publishStepEnv(opts.env);
  // The attempt a `ctx.step` is on, scoped to that attempt's async context —
  // nested inside the run's, so a fan-out's concurrent steps each read their
  // own. Derived exactly as `createStepInfoReader` derives it in production
  // (`attempt >= maxAttempts`), so a body's last-chance branch is taken here on
  // the attempt a deployed run would take it on, and not before.
  const currentStep = new AsyncLocalStorage<StepInfo>();
  publishStepInfoReader(() => currentStep.getStore());
  const retries = opts.retries ?? true;
  const waitOutDelays = opts.retryDelays === "wait";
  // Both are caller-supplied and both default to NOTHING, which is what keeps
  // `undici` and `ws` out of the module graph an eval file drags into its own
  // package's program. See the two option docs.
  if (opts.speech) publishSpeechSynthesizer(opts.speech);
  if (opts.stepFetch) publishStepFetch(opts.stepFetch);

  let sequence = 0;
  /** `workflow\u0000dedupeKey` → the run it started. */
  const byDedupeKey = new Map<string, string>();

  // The same mapping the production engine uses (`workflow/wdk-record.ts`), so
  // a field one engine carries cannot go missing from the other's snapshots.
  const toWdkRecord = (record: EvalRunRecord): WdkRunRecord => toWdkRunRecord(record);

  /**
   * Run one `ctx.step` under its own retry policy, recording its attempts.
   *
   * The replay engine's attempt loop (`workflow/replay/step.ts`) minus
   * everything the journal is for: no memoization (nothing replays), no attempt
   * charge (nothing dies mid-step), no entry. The DECISION — retry, wait, or
   * fail — is `decideRetry`, the replay engine's own, and the narration is its
   * `reportRetry`, so a run's `reported` reads as a deployed run's would.
   *
   * A declared `schema` is checked inside the attempt, as the replay engine
   * checks it, so a rejected shape spends an attempt. The step's final failure
   * is rethrown as the body's error, unchanged.
   */
  async function runStep(
    record: EvalRunRecord,
    policy: RetryPolicy & { key: string },
    fn: () => unknown,
    schema: StepOptions["schema"],
  ): Promise<unknown> {
    // A refused option is a verdict about the call, not an attempt.
    assertMaxWaits(policy.name, policy.maxWaits);
    const attempts: Mutable<EvalStepAttempts> = {
      name: policy.name,
      key: policy.key,
      status: "running",
      attempts: 0,
      waits: 0,
      retried: [],
    };
    record.steps.push(attempts);
    const budgets: Budgets = { tries: 0, waits: 0 };
    while (true) {
      budgets.tries++;
      attempts.attempts = budgets.tries;
      const info: StepInfo = {
        name: policy.name,
        key: policy.key,
        attempt: budgets.tries,
        maxAttempts: policy.maxAttempts,
        isLastAttempt: budgets.tries >= policy.maxAttempts,
      };
      try {
        const produced = await currentStep.run(info, async () => await fn());
        const output = await checkedStepOutput(schema, policy.name, produced);
        attempts.status = "ok";
        return output;
      } catch (err: unknown) {
        const decision = decideRetry(policy, budgets, err);
        if (decision.kind === "fail") {
          attempts.status = "failed";
          throw err;
        }
        attempts.waits = budgets.waits;
        attempts.retried = [...attempts.retried, errorMessage(err)];
        await reportRetry(policy, decision, err);
        // Skipped by default — a scripted case proves nothing more by waiting —
        // and taken in a LIVE run, where the delay is what lets a rate-limited
        // provider recover. Clamped already, by the shared policy.
        if (waitOutDelays) await sleep(decision.delayMs);
      }
    }
  }

  /**
   * The `ctx` a body is handed here — and its `step` does NOT journal.
   *
   * `step(name, fn, options)` runs `fn` under the step's retry policy (see
   * {@link runStep}) and returns what it settled with. There is no memoization,
   * because nothing replays, and no persistence, because there is no journal to
   * persist to. It exists so the body can be WRITTEN the way a deployed body is
   * written and MEASURED under the retry contract a deployed body is given.
   */
  function evalCtx(record: EvalRunRecord): WorkflowContext {
    /** Calls per step name, for the `name#n` key a real journal would assign. */
    const occurrences = new Map<string, number>();
    const ctx: WorkflowContext = {
      runId: record.runId,
      workflow: record.workflowName,
      key: record.key,
      // The parameters are annotated because `WorkflowContext.step` is OVERLOADED —
      // a schema selects a second signature — and TypeScript contextually types
      // a function expression from one signature only.
      step: async (name: string, fn: () => unknown, options?: StepOptions) => {
        const occurrence = occurrences.get(name) ?? 0;
        occurrences.set(name, occurrence + 1);
        // `retries: false` is a ceiling of one and no waits: the first failure
        // is the step's verdict, and `stepInfo()` says so.
        const policy = {
          name,
          key: `${name}#${occurrence}`,
          maxAttempts: retries ? (options?.maxAttempts ?? DEFAULT_STEP_MAX_ATTEMPTS) : 1,
          maxWaits: retries ? options?.maxWaits : undefined,
        };
        return await runStep(record, policy, fn, options?.schema);
      },
      // LIVE, not journaled — as `step` is not, and for the same reason: there
      // is no journal here, so there is nothing to answer a second
      // walk from and no second walk to answer. A case that needs a FIXED clock
      // or a fixed id wants `createWorkflowContext` from `@alexkroman1/aai/testing`,
      // which freezes all three; what this preserves is that the body can be
      // WRITTEN the way a deployed body is written.
      now: async () => Date.now(),
      random: async () => Math.random(),
      uuid: async () => crypto.randomUUID(),
      // RECORDED, not taken — the same treatment the DevKit's `sleep()` gets
      // through the global slot above, and for the same reason: a suspension is
      // the one thing this engine cannot reproduce, and really waiting would
      // make a case slow while proving nothing extra. `link-digest-workflow`'s ten
      // seconds and the six hours its own comment says are mechanically
      // identical differ by nothing that runs here. What a case CAN assert is
      // that the body asked, and for how long.
      sleep: async (label, until) => {
        record.slept.push({ label, duration: until });
      },
      // Composed of `step` and `sleep` above, as every context's is — so a case
      // records each wait of the poll the way it records a hand-written loop's.
      poll: (name, check, options) => pollWorkflow(ctx, name, check, options),
      sayOnClient: (name, clientId, notice) => sayOnClientWorkflow(ctx, name, clientId, notice),
      report: (name, line) => reportWorkflow(ctx, name, line),
      signalToken: (label) => signalTokenFor(ctx, label),
      // The derived token handed to the refusal below, so a bounded signal wait
      // takes its closed-window arm exactly as a bounded `waitFor` does.
      waitForSignal: ((label: string, waitOptions?: WaitForOptions | WaitForSchemaOptions) =>
        waitForSignalWorkflow(ctx, label, waitOptions)) as WorkflowContext["waitForSignal"],
      // REFUSED, and named. A hook is the one thing on `WorkflowContext` this engine
      // cannot fake: a sleep can be skipped because the body continues either
      // way, but a `waitFor` is defined by what the SIGNALLER sends, and
      // inventing a payload would evaluate a run nobody could have produced.
      // Under the DevKit this was the same gap arriving less legibly —
      // `createHook()` threw from inside `@workflow/core` with a message about
      // workflow functions — and `meeting-recap-agent`'s retention gate is still the
      // case it costs. The seam that would close it is an
      // `openEvalWorkflows({ hooks })` supplying payloads by token; it is not
      // built, and this message is what says so.
      // Both option bags, because a wait may carry a schema and no deadline at
      // all. It is the DEADLINE that decides the branch below, never the mere
      // presence of options — a schema does not make a wait bounded.
      waitFor: (token: string, waitOptions?: WaitForOptions | WaitForSchemaOptions) => {
        // A payload signalled AHEAD of this wait with a hold is the one case a
        // signaller really did answer — the courtesy production extends to a
        // tool that signals the run it just started (`held-signals.ts`) — so
        // the wait takes it, handed on as sent: the schema is not consulted
        // here any more than on the branches below.
        const held = takeHeldSignal(token);
        if (held !== undefined) return Promise.resolve(held.payload);
        // A wait with a DEADLINE has an honest answer here — nobody signalled, so
        // the window closed — and it is the branch a retention gate or an
        // approval window takes when no one replies. Only an UNBOUNDED wait has
        // nothing this engine can say. The schema is never consulted: there is
        // no payload to check, which is the same rule the real engine follows.
        return waitOptions !== undefined && "timeoutMs" in waitOptions
          ? Promise.resolve(undefined)
          : Promise.reject(
              new Error(
                "ctx.waitFor is not available in an eval run: a hook's payload comes from " +
                  "outside the run, so there is nothing here to send one. Drive the run " +
                  "through the workflow HTTP API in a scenario test instead.",
              ),
            );
      },
    };
    return ctx;
  }

  /**
   * Run the body to completion, recording what it did.
   *
   * Never rejects — the failure is the run's, and a rejection here would become
   * an unhandled one, `start()` having already resolved with the id.
   */
  async function execute(
    record: EvalRunRecord,
    def: { run: EvalBody; onFailure?: WorkflowDef["onFailure"] },
    input: unknown,
  ): Promise<void> {
    const body = def.run;
    const startedAt = Date.now();
    try {
      // A validated input is an object — `ToolInputSchema`'s output type says so
      // — and a workflow declaring no schema is handed whatever the caller
      // passed, which its body is free to ignore. `{}` for that case rather than
      // `undefined`, because the parameter is typed as present.
      const output = await body(isRecord(input) ? input : {}, evalCtx(record));
      record.elapsedMs = Date.now() - startedAt;
      // A cancelled run keeps its status: there is no queue to stop delivering
      // to, so the body ran on regardless, and reporting `completed` would claim
      // the cancel did something it did not.
      if (record.status === "cancelled") return;
      record.status = "completed";
      record.output = output;
    } catch (err: unknown) {
      record.elapsedMs = Date.now() - startedAt;
      if (record.status === "cancelled") return;
      // `onFailure`, called in line — there is no journal here to make it a step —
      // and never allowed to change what the run is recorded as.
      const hook = resolveFailureHandler(def.onFailure);
      const context = { runId: record.runId, workflow: record.workflowName };
      await Promise.resolve()
        .then(() =>
          hook?.run(asFailureError(err), { ...context, input: isRecord(input) ? input : {} }),
        )
        .catch(() => undefined);
      record.status = "failed";
      record.error = { message: errorMessage(err) };
    }
  }

  /** The chunks one stream of a run holds — `stepReport`'s, or a named `stepEmit`'s. */
  function chunksOf(record: EvalRunRecord, namespace: string | undefined): unknown[] {
    if (namespace === undefined) return [...record.reported];
    return record.emitted.filter((one) => one.namespace === namespace).map((one) => one.chunk);
  }

  /**
   * `startIndex`, with the SAME two readings the real store gives it.
   *
   * Absent is the whole stream, negative counts back from the end (`-1` is the
   * newest alone), and a non-negative value is an INCLUSIVE floor — the first
   * index the reader wants. `workflow/streams.ts`'s `read` is the definition and
   * its own doc carries the argument, which is short: every consumer of this
   * cursor counts what it consumed and re-sends that count, and a count IS the
   * first unread index.
   *
   * This briefly read it EXCLUSIVELY, to match a production store that was
   * exclusive at the time. That made the two implementations of one `WdkAdapter`
   * agree — on the wrong semantic — which is worth recording, because agreement
   * between two implementations is exactly what a differential spec looks for and
   * it is not the same claim as either of them being right. The oracle that
   * settled it is `workflow/stream-cursor.test.ts`: it holds this adapter against
   * the memory store AND both against a poll loop that has to reconstruct its
   * own log, and only the third property could tell the two candidates apart.
   *
   * Indices here are array positions because nothing drops from the front; the
   * real store subtracts its first index for the same arithmetic.
   */
  function fromIndex(chunks: readonly unknown[], startIndex: number | undefined): unknown[] {
    if (startIndex === undefined) return [...chunks];
    if (startIndex < 0) return chunks.slice(Math.max(0, chunks.length + startIndex));
    return chunks.slice(startIndex);
  }

  const adapter: WdkAdapter = {
    async start(workflowName, args, options) {
      const entry = byName.get(workflowName);
      if (!entry) {
        throw new Error(
          `eval workflow engine has no workflow named ${JSON.stringify(workflowName)}; ` +
            `it serves ${[...byName.keys()].join(", ") || "(none)"}`,
        );
      }
      // `dedupeKey`: the first run started with it answers every later start, as
      // the real engine's derived id does (`workflow/dedupe-run-id.ts`).
      const deduped =
        options?.dedupeKey === undefined ? undefined : `${workflowName}\u0000${options.dedupeKey}`;
      const earlier = deduped === undefined ? undefined : byDedupeKey.get(deduped);
      if (earlier !== undefined) {
        // The loser of a dedupe is indexed too, as the real engine indexes it.
        await options?.index?.(earlier);
        return earlier;
      }
      sequence += 1;
      const runId = `${prefix}-run-${sequence}`;
      if (deduped !== undefined) byDedupeKey.set(deduped, runId);
      const record: EvalRunRecord = {
        runId,
        workflowName,
        status: "running",
        createdAt: Date.now(),
        ...omitUndefined({ label: options?.label, meta: options?.meta, key: options?.key }),
        reported: [],
        emitted: [],
        slept: [],
        steps: [],
        // Replaced on the next statement — see the field's own doc.
        settled: Promise.resolve(),
      };
      runs.set(runId, record);
      // `current.run` is what puts the record in scope for every `stepReport()` the
      // body's steps make, including the ones a fan-out makes concurrently.
      record.settled = current.run(record, () => execute(record, entry.def, args[0]));
      // The client's key-index write, before the id is handed back — the real
      // engine's order (`WdkStartOptions.index`).
      await options?.index?.(runId);
      return runId;
    },

    getRun(runId) {
      const record = runs.get(runId);
      return Promise.resolve(record ? toWdkRecord(record) : undefined);
    },

    listRuns(workflowName, limit) {
      // Newest first, which is what `recent` promises.
      const matching = [...runs.values()]
        .filter((record) => record.workflowName === workflowName)
        .reverse()
        .slice(0, limit);
      return Promise.resolve(matching.map(toWdkRecord));
    },

    cancel(runId) {
      const record = runs.get(runId);
      if (record?.status !== "running") return Promise.resolve(false);
      // The STATUS only. See the module doc's table: nothing here can stop a
      // function that is already executing, so a case must not read a `true` as
      // "the work stopped".
      record.status = "cancelled";
      return Promise.resolve(true);
    },

    wakeUp() {
      // A sleep is SKIPPED here rather than suspended, so nothing is ever asleep
      // to interrupt. `0` is the answer a live run that is not sleeping gives,
      // which is the same fact.
      return Promise.resolve(0);
    },

    signal(token, payload, options) {
      // No body running here can be listening on a token (`waitFor` refuses or
      // times out), so `false` is the answer for an unheld signal, as the real
      // adapter answers for a token nobody holds. A signal with a HOLD is kept
      // exactly as production keeps one (`workflow/held-signals.ts`) and is
      // `true` for having been taken: a tool's `signalRun` — held by default —
      // reads the same answer it would from a run that has not reached its
      // wait, and a `waitFor` the body reaches within the window takes it.
      const holdMs = options?.holdMs ?? 0;
      if (!(holdMs > 0)) return Promise.resolve(false);
      holdSignal(token, payload, holdMs);
      return Promise.resolve(true);
    },

    streamTail(runId, options) {
      const record = runs.get(runId);
      if (!record) return Promise.resolve(-1);
      return Promise.resolve(chunksOf(record, options.namespace).length - 1);
    },

    readStream(runId, options) {
      const record = runs.get(runId);
      const chunks = record
        ? fromIndex(chunksOf(record, options.namespace), options.startIndex)
        : [];
      // Already-written chunks and then END, unlike a real progress channel,
      // which is never closed — see `WdkAdapter.streamTail`. A reader here
      // therefore terminates without needing the tail, and one written against
      // the tail still works, which is what keeps `lastLine` honest.
      return new ReadableStream<unknown>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      });
    },

    readOutput(runId) {
      return Promise.resolve(runs.get(runId)?.output);
    },
  };

  return {
    adapter,
    record: (runId) => runs.get(runId),
    records: () => [...runs.values()],
    release() {
      publishStepReporter(undefined);
      publishStepEnv(undefined);
      publishStepInfoReader(undefined);
      // Unpublished unconditionally: a slot this call did not fill may still
      // hold a PREVIOUS engine's value, and leaving one published is the
      // cross-file leak `stubUploads` carries the same warning about.
      publishSpeechSynthesizer(undefined);
      publishStepFetch(undefined);
      // A caller-supplied fetch is the CALLER's to close: this call did not open
      // its pool and cannot know who else holds it.
      return Promise.resolve();
    },
  };
}

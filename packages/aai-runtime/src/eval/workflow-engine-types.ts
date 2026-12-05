// Copyright 2026 the AAI authors. MIT license.
/**
 * What the eval workflow engine TAKES and what it RECORDS, as types.
 *
 * Split from `workflow-engine.ts` when that file crossed the 500-line cap, along
 * the seam a reader already uses and the one `sdk/dialog-types.ts` and
 * `sdk/session-slot-types.ts` are cut on: what a caller passes IN and gets back,
 * versus the factory that runs it. The factory re-exports every name here, so
 * nothing importing them moved.
 *
 * @module
 */

import type { SpeechSynthesizer, StepFetch } from "@alexkroman1/aai/host-internal";
import type {
  WorkflowContext,
  WorkflowDef,
  WorkflowRunMeta,
  WorkflowRunStatus,
} from "@alexkroman1/aai/workflow-api";
import type { WdkAdapter } from "../workflow/wdk-types.ts";

/**
 * One chunk `stepEmit()` wrote during a run, and the stream it named.
 *
 * @sealed
 */
export type EvalEmitted = {
  /** The stream the step named. */
  readonly namespace: string;
  /** The value, exactly as the step passed it. */
  readonly chunk: unknown;
};

/**
 * One durable `sleep()` a body asked for — and did NOT take.
 *
 * Recorded rather than waited out, because a suspension is the thing this engine
 * cannot reproduce and a real wait would only make a case slow while proving
 * nothing extra: `link-digest-workflow`'s ten seconds and the six hours its own comment
 * says the mechanism is identical at differ by nothing that runs here. What a
 * case CAN assert is that the body asked, and for how long.
 *
 * @sealed
 */
export type EvalSleep = {
  /**
   * The wait's `label` — its identity in a real run's journal, and here the only
   * thing telling two of a body's waits apart.
   *
   * A case asserting a SCHEDULE wants this: `podcast-digest-workflow` sleeps between
   * digests and again while polling, and a duration alone cannot say which of
   * them the body reached.
   */
  readonly label: string;
  /** Exactly what the body passed `sleep()` — `"10 seconds"`, a number of ms, a date. */
  readonly duration: string | number | Date;
};

/**
 * One `ctx.step` a run reached, and what its attempts came to.
 *
 * The eval engine runs a step under the step's own retry policy — the one the
 * replay engine applies (`workflow/replay/retry-policy.ts`) — so a case can
 * assert that a retry HAPPENED, or that a step it scripted to fail once was
 * measured on its second attempt.
 *
 * @sealed
 */
export type EvalStepAttempts = {
  /** The name the body passed `ctx.step`. */
  readonly name: string;
  /** `name#n`, the n-th call of that name in this run — a real journal's key. */
  readonly key: string;
  /** Where the step is: still running, settled with a value, or failed for good. */
  readonly status: "running" | "ok" | "failed";
  /**
   * Attempts spent, the last one included — the number a real journal entry
   * records. A `Retry-After` waited out under `maxWaits` spends none.
   */
  readonly attempts: number;
  /** `Retry-After`s waited out under `StepOptions.maxWaits`. */
  readonly waits: number;
  /**
   * Every failure the step went again after, oldest first — a retry or a wait.
   * The final failure of a step that failed is the run's `error`, not here.
   */
  readonly retried: readonly string[];
};

/** One run this engine executed, as the engine records it. */
export type EvalRunRecord = {
  readonly runId: string;
  /** The key this workflow is declared under in `agent({ workflows })`. */
  readonly workflowName: string;
  status: WorkflowRunStatus;
  readonly createdAt: number;
  /**
   * What the run is — `StartOptions.label`, normalized as every store keeps it
   * — so a case can assert the line a tool wrote for the run list.
   */
  readonly label?: string;
  /** The run's `StartOptions.meta`, checked as every store keeps it. */
  readonly meta?: WorkflowRunMeta;
  /** The run's `StartOptions.key`, so `ctx.key` and `ctx.signalToken` answer here as deployed. */
  readonly key?: string;
  output?: unknown;
  error?: { message: string };
  /** Lines this run's steps wrote with `stepReport()`, oldest first. */
  readonly reported: string[];
  /** Chunks this run's steps wrote with `stepEmit()`, oldest first. */
  readonly emitted: EvalEmitted[];
  /** Durable sleeps the body asked for — see {@link EvalSleep}. */
  readonly slept: EvalSleep[];
  /** Every `ctx.step` the body reached, in the order it reached them. */
  readonly steps: EvalStepAttempts[];
  /** Wall clock from `start()` to the body settling, once it has. */
  elapsedMs?: number;
  /**
   * Resolves when the body has settled, whatever it did. Never rejects.
   *
   * Writable because it cannot be built with the record: the body needs the
   * record to narrate into, so the promise is assigned the statement after
   * `start` creates one — synchronously, before any caller can read it.
   */
  settled: Promise<void>;
};

/**
 * A workflow body as this engine calls it.
 *
 * `WorkflowDef`'s default schema parameter makes `run` take
 * `Record<string, unknown>` — the validated input — so this is that signature
 * named, and it is what lets the engine call a body without a cast.
 */
export type EvalBody = (
  input: Record<string, unknown>,
  ctx: WorkflowContext,
) => Promise<unknown> | unknown;

/**
 * How the in-process engine behind `openEvalWorkflows` is configured.
 *
 * Internal: `EvalWorkflowsOptions` spells its two public fields (`stepFetch`,
 * `speech`) out rather than indexing this.
 */
export type EvalWorkflowEngineOptions = {
  /** The agent's declared workflows, keyed as `agent({ workflows })` keys them. */
  readonly workflows: Readonly<Record<string, WorkflowDef>>;
  /**
   * The agent env a step reads with `stepEnv`/`requireStepEnv`.
   *
   * Published rather than left to `process.env`, which is what an unpublished
   * slot falls back to: publishing is what makes a step read exactly the keys the
   * agent declares, in an eval as in a deployment.
   */
  readonly env: Readonly<Record<string, string>>;
  /**
   * A `stepFetch` to publish for this app's steps. Nothing is published by
   * default, which means a step's HTTP falls back to `globalThis.fetch`.
   *
   * **Taken as a VALUE rather than built here, and that is a graph decision
   * rather than a style one.** `createStepFetch` reaches `undici`, and naming it
   * from this module put the runtime's whole step graph into the program of
   * every package whose eval file imports `/eval/vitest` — which is
   * `aai-templates`, where it failed on an unrelated `BodyInit` mismatch under
   * `exactOptionalPropertyTypes`. That is the hazard
   * `packages/aai-runtime/CLAUDE.md` records for `host-internal`, arriving by a
   * new route. A host that wants the pooled HTTP/1.1 fetch passes its own; a
   * template eval does not need one.
   *
   * The cost, stated: `globalThis.fetch` offers `h2` in ALPN, so a WIDE live
   * fan-out through it can collect stream resets a pooled HTTP/1.1 fetch would
   * not (`sdk/step-fetch.ts` has the measurements). An eval is not where a
   * fan-out's concurrency is measured, and the upside is that BOTH published
   * fakes work — `installStubGateway` over the global, and
   * `installStubStepFetch` / `installStubTranscribe` over the slot.
   */
  readonly stepFetch?: StepFetch | undefined;
  /**
   * Whether `ctx.step` applies the step's own retry policy. Defaults to `true`.
   *
   * On, a step runs as the replay engine runs it, minus the journal: a thrown
   * error is retried up to `StepOptions.maxAttempts` (default
   * `DEFAULT_STEP_MAX_ATTEMPTS`), a `FatalError` fails at once, and a
   * `RetryableError` naming a `Retry-After` is waited out under
   * `StepOptions.maxWaits` without spending an attempt. `stepInfo()` reports
   * the real attempt, so a body with a last-chance branch is measured on its
   * primary path and reaches the last-chance one only by failing.
   *
   * `false` runs every step once: the first failure is the step's verdict, and
   * `stepInfo()` reports attempt 1 of 1, so `isLastAttempt` is `true`.
   */
  readonly retries?: boolean | undefined;
  /**
   * What a retry's backoff does: `"record"` (the default) skips the delay and
   * keeps the run fast; `"wait"` really waits it out, clamped as the replay
   * engine clamps it (`MAX_IN_PROCESS_RETRY_MS`), which is what a LIVE run
   * against a rate-limited provider needs to ride out a `Retry-After`.
   */
  readonly retryDelays?: "record" | "wait" | undefined;
  /**
   * A speech synthesizer to publish, for a flow whose step calls `stepSpeak`.
   *
   * Nothing by default, so an unpublished slot fails by name — which is the
   * SDK's own behaviour and the right one: there is no global synthesizer to
   * fall back to. A case supplies `installStubSpeech`
   * (`@alexkroman1/aai/testing/vitest`). The real socket is not named here, for
   * the same graph reason as {@link EvalWorkflowEngineOptions.stepFetch}:
   * `describeWorkflowEval` publishes it by default in a LIVE run, loaded lazily.
   */
  readonly speech?: SpeechSynthesizer | undefined;
};

/** The engine, and the two things a caller does with it. */
export type EvalWorkflowEngine = {
  /** Hand this to `createWorkflowClient` as its `wdk`. */
  readonly adapter: WdkAdapter;
  /** The run this engine executed under `runId`, if it executed one. */
  record(runId: string): EvalRunRecord | undefined;
  /** Every run, oldest first. */
  records(): readonly EvalRunRecord[];
  /**
   * Unpublish the step slots.
   *
   * Never optional: the slots are process-global, so an engine left installed
   * answers the NEXT case's steps — the cross-file leak `stubUploads` carries the
   * same warning about. Never rejects.
   */
  release(): Promise<void>;
};

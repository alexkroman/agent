// Copyright 2026 the AAI authors. MIT license.
/**
 * `createRecordingWorkflows` — a `ctx.workflows` that RECORDS every start and
 * runs nothing, with seedable runs for the reads.
 *
 * The client an eval of a workflow-starting agent wants: the question is which
 * run the agent reached for and with what input, and a body that really ran
 * would text a stranger or place a call. Downstream suites each built it on
 * `createStubWorkflows` — a `start` pushing onto a module-level log, a `find`
 * filtering a seeded list — and each needed two `as unknown as
 * WorkflowClient[...]` casts, because an object-literal method cannot satisfy
 * an overloaded signature. This is that client, with the casts made here.
 *
 * Framework-agnostic, so it serves a unit spec (`createToolContext({
 * workflows })`) and an eval (`describeEval(…, { workflows: () =>
 * createRecordingWorkflows({ workflows: agentDef.workflows }) })`, which reads
 * it back as `ctx.workflowClient`, typed) alike.
 *
 * @module testing-recording-workflows
 */

import { omitUndefined } from "./omit-undefined.ts";
import type { InferSchemaOutput, ToolInputSchema } from "./schema.ts";
import { createRunSnapshot } from "./testing-workflows.ts";
import type { AnyWorkflowDef, WorkflowDef } from "./workflow.ts";
import type { WorkflowClient } from "./workflow-client.ts";
import {
  type FindByKeyOptions,
  type FindOptions,
  SESSION_KEY,
  type SignalOptions,
  type StartOptions,
} from "./workflow-options.ts";
import { isTerminal, type WorkflowRunSnapshot } from "./workflow-run.ts";
import { normalizeRunLabel } from "./workflow-run-label.ts";
import { checkRunMeta } from "./workflow-run-meta.ts";
import { rejectingWorkflows } from "./workflow-unavailable.ts";

/**
 * One `start` the client recorded.
 *
 * @sealed
 * @public
 */
export type RecordedStart<I = unknown> = {
  /** The declared name — the key in `agent({ workflows })` — or the string passed. */
  readonly workflow: string;
  /** The def passed, when one was (`undefined` for a start by name). */
  readonly def: AnyWorkflowDef | undefined;
  /**
   * The input, exactly as the tool passed it — NOT validated, since nothing
   * runs. Typed by the def when read through `started(def)`, which is what the
   * def's own `input` schema says the tool should have passed; a tool that
   * passed something else still records it, so the type is a claim about the
   * caller, not a check of it.
   */
  readonly input: I;
  /** The start options (`key`, `label`, `notify`, …), when any were passed. */
  readonly options: StartOptions | undefined;
  /** The run id `start` resolved with. */
  readonly runId: string;
};

/**
 * What {@link createRecordingWorkflows} takes.
 *
 * @input
 * @public
 */
export type RecordingWorkflowsOptions = {
  /**
   * The agent's declared workflows — pass `agentDef.workflows` — so a start
   * by DEF is recorded under its declared name, and `listing()` reports them.
   * A def not in it is refused, as the real client refuses it. Without it, a
   * def is recorded under its `description` and matched by identity.
   */
  workflows?: Readonly<Record<string, AnyWorkflowDef>> | undefined;
  /**
   * Runs the reads answer from before anything starts — a reminder already
   * pending, a job that failed. Build them with `createRunSnapshot`; more can
   * be added later with `seed`.
   */
  runs?: readonly WorkflowRunSnapshot[] | undefined;
  /** Prefix of the minted run ids, numbered from 1. Defaults to `"wrun_rec_"`. */
  runIdPrefix?: string | undefined;
};

/**
 * A `WorkflowClient` that records, plus its log.
 *
 * `start` records and resolves a fresh run id, and the run it "started" is
 * visible to `get`/`find`/`recent` as `running` — so a tool that checks for a
 * pending run before starting a second one sees its own first start. `cancel`
 * marks a known, unfinished run `cancelled` and resolves `true` (else
 * `false`), and `cancelAll(workflow, key)` does that for every unfinished run
 * under the key and resolves how many it ended; `findByKey(key)` answers the
 * recorded and seeded runs under the key across every workflow, newest first;
 * `wakeUp` resolves `0`; `lastLine` resolves `undefined`. The
 * progress-channel reads (`stream`, `streamTail`, `signal`,
 * `publicWebhookUrl`) REJECT, as `createStubWorkflows`' do — spread over it to
 * answer one.
 *
 * @sealed
 * @public
 */
export type RecordingWorkflows = WorkflowClient & {
  /** Every start, in order. */
  readonly starts: RecordedStart[];
  /** Every `signalRun`, in order — delivered (`true`) without a run to deliver to. */
  readonly signals: RecordedSignal[];
  /**
   * The starts of one workflow — by def, with `input` typed by the def's
   * schema, or by declared name — or all of them.
   */
  started<P extends ToolInputSchema, R>(
    workflow: WorkflowDef<P, R>,
  ): RecordedStart<InferSchemaOutput<P>>[];
  started(workflow?: string | AnyWorkflowDef): RecordedStart[];
  /**
   * The input of the FIRST start of `workflow`, typed by its schema — or a
   * throw naming the workflow and what did start, when nothing started it. The
   * one-line read an eval asserting "the tool started this with that" wants.
   */
  startedInput<P extends ToolInputSchema, R>(workflow: WorkflowDef<P, R>): InferSchemaOutput<P>;
  /**
   * Every run id `cancel` was called with, in order, whatever it resolved —
   * `cancelAll` included, one id per run it cancelled.
   */
  readonly cancelled: string[];
  /** Add runs for the reads to answer from, e.g. inside a case before `say()`. */
  seed(...runs: WorkflowRunSnapshot[]): void;
};

/**
 * One `signalRun` as a tool made it.
 *
 * @sealed
 * @public
 */
export type RecordedSignal = {
  /** The workflow's declared name. */
  workflow: string;
  key: string;
  label: string;
  payload: unknown;
  options: SignalOptions | undefined;
};

/**
 * Build a {@link RecordingWorkflows}.
 *
 * @example
 * ```ts
 * import { createRecordingWorkflows, createRunSnapshot } from "@alexkroman1/aai/testing";
 *
 * const workflows = createRecordingWorkflows({
 *   runs: [createRunSnapshot({ workflow: "remind", key: "kitchen", runId: "wrun_pending" })],
 * });
 * await workflows.start("remind", { text: "flip the laundry" }, { key: "kitchen" });
 * console.log(workflows.started("remind").length); // 1
 * console.log((await workflows.find("remind", "kitchen")).length); // 2
 * console.log(await workflows.cancelAll("remind", "kitchen")); // 2
 * ```
 *
 * @public
 */
export function createRecordingWorkflows(
  options: RecordingWorkflowsOptions = {},
): RecordingWorkflows {
  const declared = options.workflows;
  const prefix = options.runIdPrefix ?? "wrun_rec_";
  const starts: RecordedStart[] = [];
  const signals: RecordedSignal[] = [];
  const cancelled: string[] = [];
  const runs: WorkflowRunSnapshot[] = [...(options.runs ?? [])];

  const nameOf = (workflow: string | AnyWorkflowDef): string => {
    if (typeof workflow === "string") return workflow;
    if (declared === undefined) return workflow.description ?? "(unnamed)";
    const found = Object.entries(declared).find(([, def]) => def === workflow)?.[0];
    if (found !== undefined) return found;
    throw new Error(
      `createRecordingWorkflows: a workflow def not in \`workflows\` (declared: ${
        Object.keys(declared).join(", ") || "none"
      }) — the real client refuses it too. Wire it into agent({ workflows }).`,
    );
  };
  // How a def is named in a message: its declared name when it has one, else
  // its description — `nameOf` would throw for an undeclared def.
  const workflowLabel = (def: AnyWorkflowDef): string => {
    const found = Object.entries(declared ?? {}).find(([, d]) => d === def)?.[0];
    return `"${found ?? def.description ?? "(unnamed)"}"`;
  };
  // Newest first, as the real `find` and `recent` answer.
  const newestFirst = (filter: (run: WorkflowRunSnapshot) => boolean) =>
    runs.filter(filter).reverse();
  // `FindOptions.statuses`, as the real client applies it.
  const inStatuses = (run: WorkflowRunSnapshot, findOptions: FindOptions | undefined) =>
    findOptions?.statuses === undefined || findOptions.statuses.includes(run.status);

  const cancel = async (runId: string): Promise<boolean> => {
    cancelled.push(runId);
    const at = runs.findIndex((run) => run.runId === runId);
    const run = runs[at];
    if (run === undefined || isTerminal(run)) return false;
    runs[at] = createRunSnapshot({ ...run, status: "cancelled" });
    return true;
  };
  const startsOf = (workflow?: string | AnyWorkflowDef): RecordedStart[] => {
    if (workflow === undefined) return [...starts];
    if (typeof workflow === "string") return starts.filter((s) => s.workflow === workflow);
    return starts.filter((s) => s.def === workflow);
  };

  const recording: Partial<WorkflowClient> = {
    async start(workflow: string | AnyWorkflowDef, input?: unknown, startOptions?: StartOptions) {
      const name = nameOf(workflow);
      // Refused as the real client refuses it, so a spec catches an oversized
      // or nested `meta` before a deployment does.
      const meta = checkRunMeta(startOptions?.meta);
      const runId = `${prefix}${starts.length + 1}`;
      starts.push({
        workflow: name,
        def: typeof workflow === "string" ? undefined : workflow,
        input,
        options: startOptions,
        runId,
      });
      runs.push(
        createRunSnapshot({
          runId,
          workflow: name,
          createdAt: Date.now(),
          // Normalized as the real client does, so a spec reads back the label a
          // deployed agent would (trimmed, cut, blank meaning none).
          ...omitUndefined({
            key: startOptions?.key,
            label: normalizeRunLabel(startOptions?.label),
            meta,
          }),
        }),
      );
      return runId;
    },
    // Typed by the name-only arm: a def-typed caller's `R` is a promise about
    // the run's output that a recorder, which runs nothing, cannot keep either way.
    get: (async (runId: string) =>
      runs.find((run) => run.runId === runId)) as WorkflowClient["get"],
    find: (async (workflow: string | AnyWorkflowDef, key: string, findOptions?: FindOptions) => {
      const name = nameOf(workflow);
      return newestFirst(
        (run) => run.workflow === name && run.key === key && inStatuses(run, findOptions),
      );
    }) as WorkflowClient["find"],
    recent: (async (workflow: string | AnyWorkflowDef, findOptions?: FindOptions) => {
      const name = nameOf(workflow);
      return newestFirst((run) => run.workflow === name && inStatuses(run, findOptions));
    }) as WorkflowClient["recent"],
    // Read as the client reads them: the newest run under the key, and the
    // newest one still going. `"session"` stays literal — a recorder has no
    // session id to resolve it to, so a seeded run says it the same way.
    latest: (async (workflow: string | AnyWorkflowDef, key: string = SESSION_KEY) => {
      const name = nameOf(workflow);
      return newestFirst((run) => run.workflow === name && run.key === key)[0];
    }) as WorkflowClient["latest"],
    live: (async (workflow: string | AnyWorkflowDef, key: string = SESSION_KEY) => {
      const name = nameOf(workflow);
      return newestFirst((run) => run.workflow === name && run.key === key && !isTerminal(run))[0];
    }) as WorkflowClient["live"],
    signalRun: (async (
      workflow: string | AnyWorkflowDef,
      key: string,
      label: string,
      payload?: unknown,
      options?: SignalOptions,
    ) => {
      signals.push({ workflow: nameOf(workflow), key, label, payload, options });
      return true;
    }) as WorkflowClient["signalRun"],
    cancel,
    findByKey: (async (key: string, byKey?: FindByKeyOptions) => {
      const since = byKey?.since === undefined ? undefined : Number(byKey.since);
      const found = newestFirst(
        (run) =>
          run.key === key &&
          inStatuses(run, byKey) &&
          (since === undefined || run.createdAt >= since),
      );
      return byKey?.limit === undefined ? found : found.slice(0, Math.max(0, byKey.limit));
    }) as WorkflowClient["findByKey"],
    // `find` plus a `cancel` per run still going, as the real client composes
    // it — so each id lands on `cancelled` too, and the count is what THIS
    // call ended.
    cancelAll: (async (workflow: string | AnyWorkflowDef, key: string) => {
      const name = nameOf(workflow);
      const going = newestFirst(
        (run) => run.workflow === name && run.key === key && !isTerminal(run),
      );
      let ended = 0;
      for (const run of going) if (await cancel(run.runId)) ended += 1;
      return ended;
    }) as WorkflowClient["cancelAll"],
    async wakeUp() {
      return 0;
    },
    async lastLine() {
      // `undefined`: "the run has written nothing yet" — nothing here runs.
    },
    listing() {
      return Object.keys(declared ?? {}).map((name) => ({ name }));
    },
  };

  return {
    ...rejectingWorkflows(
      "This ctx.workflows method is not recorded by createRecordingWorkflows — spread the " +
        "client and supply it",
    ),
    ...recording,
    starts,
    signals,
    cancelled,
    // Typed by the def's schema: what the tool was SUPPOSED to pass, read back
    // unvalidated (see `RecordedStart.input`).
    started: startsOf as RecordingWorkflows["started"],
    startedInput: ((workflow: AnyWorkflowDef) => {
      const first = startsOf(workflow)[0];
      if (first === undefined) {
        const what =
          starts.length === 0
            ? "nothing was started"
            : `started: ${[...new Set(starts.map((s) => s.workflow))].join(", ")}`;
        throw new Error(
          `createRecordingWorkflows: no start of ${workflowLabel(workflow)} was recorded (${what}).`,
        );
      }
      return first.input;
    }) as RecordingWorkflows["startedInput"],
    seed(...more) {
      runs.push(...more);
    },
  };
}

// Copyright 2026 the AAI authors. MIT license.
/**
 * The three run builtins — `workflow_status`, `workflow_progress`,
 * `workflow_cancel` — the tools every voice agent with a durable workflow
 * wrote by hand, and the `workflow_status` the `WorkflowClient` docs promised
 * before it existed.
 *
 * Each reads the runs under the session's WORKFLOW KEY: the caller on the
 * phone asks about "that thing I started", so the key is the one a tool's
 * keyless `start` records — `agent({ workflowKey })` resolved against the call
 * (`resolveWorkflowKey`, `sdk/workflow-key.ts`), the session id when the agent
 * declares none or it answers nothing. Resolved here rather than left to the
 * client's `"session"` literal, so a spec's recording client sees the key the
 * runtime would.
 * An optional `workflow` argument narrows to one declared workflow; omitted,
 * every workflow the agent declares is read (`findByKey`).
 *
 * What is SAID is the author's: `WorkflowDef.describeRun` is the line per run
 * and `WorkflowDef.cancelNote` the line after a cancel, with a plain sentence
 * per status behind each (`describeRun` in `sdk/workflow.ts`). The two
 * sentences a model should not have to compose — "already finished" and
 * "nothing started yet" — are baked in, so the agent answers them the same way
 * on every call.
 *
 * Built from the agent's declared workflows (`BuiltinToolOptions.workflows`),
 * handed in by the runtime's builtin surface, because `ctx.workflows.listing()`
 * carries names and schemas and not the describer; without the record, every
 * line falls back to the status sentence, which is still an answer.
 *
 * @internal
 */

import { z } from "zod";
import type { ToolContext } from "../sdk/tool-context.ts";
import type { ToolDef } from "../sdk/types.ts";
import { type AnyWorkflowDef, describeRun } from "../sdk/workflow.ts";
import type { WorkflowClient } from "../sdk/workflow-client.ts";
import { resolveWorkflowKey, type WorkflowKeyContext } from "../sdk/workflow-key.ts";
import type { WorkflowRunSnapshot } from "../sdk/workflow-run.ts";
import { builtinCover } from "./_builtin-cover.ts";

/** How many runs `workflow_status` lists — the most recent few, not a history. */
const STATUS_RUNS = 3;

/** The one argument all three take. */
const workflowParams = z.object({
  workflow: z
    .string()
    .min(1)
    .describe("Which workflow to ask about, by its declared name. Omit for every workflow.")
    .optional(),
});

/** The sentence for a caller whose session has started nothing. */
const NOTHING_STARTED = "Nothing has been started yet.";

/** The sentence for a cancel that found its run already over. */
const ALREADY_FINISHED = "That one had already finished.";

/** The two statuses a run is still GOING in — what `live` and a cancel look for. */
const LIVE_STATUSES = ["pending", "running"] as const;

/** One of the three: the tool plus the prompt line the builtin surface adds for it. */
type RunBuiltin = ToolDef<typeof workflowParams> & { guidance: string };

/** One run as the model reads it: the snapshot's facts plus the spoken line. */
type RunLine = {
  runId: string;
  workflow: string;
  status: WorkflowRunSnapshot["status"];
  line: string;
};

/** What the three builtins share: the declared defs, for the describer. */
type Declared = Readonly<Record<string, AnyWorkflowDef>> | undefined;

/** The agent's `workflowKey`, when it declares one. */
type KeyResolver = ((ctx: WorkflowKeyContext) => string | undefined) | undefined;

/** One call's view: the client, and the key this session's runs are under. */
type RunScope = { workflows: WorkflowClient; key: string };

function scopeOf(ctx: ToolContext, workflowKey: KeyResolver): RunScope {
  return { workflows: ctx.workflows, key: resolveWorkflowKey(workflowKey, ctx) };
}

function lineOf(declared: Declared, run: WorkflowRunSnapshot): RunLine {
  return {
    runId: run.runId,
    workflow: run.workflow,
    status: run.status,
    line: describeRun(declared?.[run.workflow], run),
  };
}

/** The session's newest runs, of one workflow or of every one. */
async function recentRuns(
  scope: RunScope,
  workflow: string | undefined,
  limit: number,
): Promise<WorkflowRunSnapshot[]> {
  // Through the client's own string overloads, so an unknown `workflow` is the
  // client's refusal naming the declared set — a `WorkflowRequestError` the
  // model can recover from by asking differently.
  if (workflow !== undefined) return scope.workflows.find(workflow, scope.key, { limit });
  return scope.workflows.findByKey(scope.key, { limit, withOutput: false });
}

/**
 * The session's runs still going, newest first, of one workflow or of every
 * one — a STATUS query, never a scan of the newest few: a run parked on a wait
 * for an hour is older than every quick run started since, and picking the
 * live one out of the newest ten missed it.
 */
async function liveRuns(
  scope: RunScope,
  workflow: string | undefined,
  limit: number,
): Promise<WorkflowRunSnapshot[]> {
  if (workflow !== undefined) {
    const live = await scope.workflows.live(workflow, scope.key);
    return live === undefined ? [] : [live];
  }
  return scope.workflows.findByKey(scope.key, {
    limit,
    statuses: LIVE_STATUSES,
    withOutput: false,
  });
}

/**
 * What `workflow_status` lists: the live runs FIRST, then the newest of the
 * rest, `limit` in all. A caller asking "how is it going" means the run still
 * going, which a newest-first list of three pushed out as soon as three quicker
 * runs finished after it.
 */
async function statusRuns(
  scope: RunScope,
  workflow: string | undefined,
  limit: number,
): Promise<WorkflowRunSnapshot[]> {
  const [live, recent] = await Promise.all([
    liveRuns(scope, workflow, limit),
    recentRuns(scope, workflow, limit),
  ]);
  const seen = new Set(live.map((run) => run.runId));
  return [...live, ...recent.filter((run) => !seen.has(run.runId))].slice(0, limit);
}

/**
 * The newest run of the session still going, whatever its age — or
 * `NOT_STARTED` when the session has no run at all, so the caller can tell
 * "nothing to stop" from "nothing ever started".
 */
async function newestLive(
  scope: RunScope,
): Promise<WorkflowRunSnapshot | undefined | typeof NOT_STARTED> {
  const [live] = await liveRuns(scope, undefined, 1);
  if (live !== undefined) return live;
  const [any] = await recentRuns(scope, undefined, 1);
  return any === undefined ? NOT_STARTED : undefined;
}

/** `newestLive`'s answer for a session that started nothing. */
const NOT_STARTED = Symbol("not started");

/**
 * The note when nothing is live: finished and never-started are different
 * answers to the caller, and for ONE workflow telling them apart takes the
 * read `live` did not make.
 */
async function nothingLive(scope: RunScope, workflow: string | undefined): Promise<string> {
  if (workflow === undefined) return ALREADY_FINISHED;
  const [latest] = await recentRuns(scope, workflow, 1);
  return latest === undefined ? NOTHING_STARTED : ALREADY_FINISHED;
}

function createWorkflowStatus(declared: Declared, workflowKey: KeyResolver): RunBuiltin {
  return {
    guidance:
      "When the caller asks how something they started is going, use workflow_status and " +
      "tell them the line it answers for the newest run, in your own words.",
    description:
      "List the runs this caller started — the ones still going first, then the newest " +
      `finished, at most ${STATUS_RUNS} — each with its status and a one-line description ` +
      "to say aloud. Pass a workflow name to ask about one workflow only.",
    inputSchema: workflowParams,
    messages: builtinCover("Let me check on that."),
    async execute(args, ctx) {
      const runs = await statusRuns(scopeOf(ctx, workflowKey), args.workflow, STATUS_RUNS);
      if (runs.length === 0) return { runs: [], note: NOTHING_STARTED };
      return { runs: runs.map((run) => lineOf(declared, run)) };
    },
  };
}

function createWorkflowProgress(declared: Declared, workflowKey: KeyResolver): RunBuiltin {
  return {
    guidance:
      "When the caller asks what is happening right now with work in progress, use " +
      "workflow_progress and relay its line.",
    description:
      "The newest progress line the caller's latest run has written — what it is doing " +
      "right now — or its status line when it has written nothing yet. Pass a workflow " +
      "name to ask about one workflow only.",
    inputSchema: workflowParams,
    messages: builtinCover("Let me see where that's up to."),
    async execute(args, ctx) {
      const [run] = await recentRuns(scopeOf(ctx, workflowKey), args.workflow, 1);
      if (run === undefined) return { note: NOTHING_STARTED };
      const newest = await ctx.workflows.lastLine(run.runId);
      // The status line stands in for a run that has narrated nothing: a
      // `pending` run has no step to have written from.
      const line =
        newest === undefined ? describeRun(declared?.[run.workflow], run) : String(newest);
      return { runId: run.runId, workflow: run.workflow, status: run.status, line };
    },
  };
}

function createWorkflowCancel(declared: Declared, workflowKey: KeyResolver): RunBuiltin {
  return {
    guidance:
      "When the caller asks to stop or call off work they started, use workflow_cancel and " +
      "repeat its note; never claim something was stopped when `cancelled` is false.",
    description:
      "Stop the caller's newest run that is still going. Answers { cancelled, note }: the note " +
      "says it was stopped, that it had already finished, or that nothing was started. Pass a " +
      "workflow name to stop a run of one workflow only.",
    inputSchema: workflowParams,
    messages: builtinCover("Let me stop that."),
    async execute(args, ctx) {
      const scope = scopeOf(ctx, workflowKey);
      // The newest LIVE run, by STATUS: for one workflow `live` answers it,
      // across every workflow a status-filtered `findByKey` does, so a run
      // older than the session's newest few is still found.
      const live =
        args.workflow !== undefined
          ? await scope.workflows.live(args.workflow, scope.key)
          : await newestLive(scope);
      if (live === NOT_STARTED) return { cancelled: false, note: NOTHING_STARTED };
      if (live === undefined)
        return { cancelled: false, note: await nothingLive(scope, args.workflow) };
      const cancelled = await ctx.workflows.cancel(live.runId);
      if (!cancelled) return { cancelled, note: ALREADY_FINISHED };
      const note = declared?.[live.workflow]?.cancelNote ?? `Stopped the ${live.workflow} run.`;
      return { cancelled, runId: live.runId, workflow: live.workflow, note };
    },
  };
}

/**
 * The three, keyed by builtin name, each built from the agent's declared
 * workflows and its `workflowKey`.
 *
 * @internal
 */
export const WORKFLOW_BUILTINS: Record<
  string,
  (workflows?: Declared, workflowKey?: KeyResolver) => ToolDef & { guidance?: string }
> = {
  workflow_status: createWorkflowStatus,
  workflow_progress: createWorkflowProgress,
  workflow_cancel: createWorkflowCancel,
};

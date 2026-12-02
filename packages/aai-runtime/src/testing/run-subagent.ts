// Copyright 2026 the AAI authors. MIT license.
/**
 * Run a SUBAGENT against a scripted model, from a spec.
 *
 * ## The gap this closes
 *
 * `ctx.delegate` is implemented by the runtime's subagent runner, which is not
 * published — and the two published ways near it each stop one layer short:
 *
 * - `stubDelegate` (`@alexkroman1/aai/testing`) fakes the WHOLE run: the
 *   parent tool gets a staged answer and the subagent's own tools never
 *   execute. Right for a test of the parent; useless for a test of what the
 *   subagent's tools do.
 * - `runTool` / `createToolContext` call ONE tool's `execute` directly, past the
 *   executor — no argument coercion, no Standard Schema validation, no
 *   failure-shaped-as-a-tool-result — so a wrapped tool (a read-only gate, a
 *   guard) is asserted against a path a delegated run does not take.
 *
 * The workaround was a text-agent eval whose tool happened to call
 * `ctx.delegate`, which is a live model where a script would do, to reach one
 * line of the runner. This is that line, scripted: the model is the only
 * substitution, and everything else is the runner a deployment uses — the
 * subagent's own tools and builtins first-wins, `executeToolCall` for each call,
 * the parent's `env`, an EMPTY `ctx.messages`, the forced final answer at
 * `maxSteps`, the schema check, the guardrail and its revisions, and the
 * refusal of a nested `ctx.delegate`.
 *
 * ## What it does NOT cover
 *
 * - **A real model's choices**, exactly as `runTextAgent` does not: the script
 *   says which tool is called. That a model WOULD call it is the eval tier.
 * - **The parent.** The task is handed in directly. A spec of the tool that
 *   writes the brief uses `stubDelegate` and asserts on `desk.calls`.
 *
 * @module
 */

import type { DelegateResult, SpeakerDef } from "@alexkroman1/aai";
import { omitUndefined } from "@alexkroman1/aai/utils";
import type { StepResult, ToolSet } from "ai";
import { type Logger, silentLogger } from "../logger.ts";
import { createSubagentRunner } from "../subagent.ts";
import { type TextAgentTestToolCall, toolCallsOf } from "./run-text-agent.ts";
import { type ScriptedTextStep, scriptedTextModel } from "./scripted-text-model.ts";

/**
 * What {@link runSubagent} takes, beyond the subagent and its task.
 *
 * @input
 * @public
 */
export type RunSubagentOptions = {
  /**
   * One entry per model call, across EVERY attempt — a guardrail or schema
   * revision is another model call, so it reads the next entry. See
   * {@link ScriptedTextStep}.
   */
  readonly script: readonly ScriptedTextStep[];
  /** The parent's env, which the subagent's tools read as `ctx.env`. Default `{}`. */
  readonly env?: Readonly<Record<string, string>> | undefined;
  /** `DelegateOptions.context` — background appended to the subagent's instructions. */
  readonly context?: string | undefined;
  /** `DelegateOptions.maxSteps` — overrides the subagent's own `maxSteps`. */
  readonly maxSteps?: number | undefined;
  /** Aborts the run, as the parent turn's signal would. */
  readonly signal?: AbortSignal | undefined;
  /** Override the builtins' fetch, for a subagent that enables a web builtin. */
  readonly fetch?: typeof globalThis.fetch | undefined;
  /** Where the runner logs. Default: silent. */
  readonly logger?: Logger | undefined;
};

/**
 * What one scripted delegation produced.
 *
 * @sealed
 * @public
 */
export type SubagentTestRun = {
  /** What `ctx.delegate` returned to the parent — byte for byte the production value. */
  readonly result: DelegateResult;
  /**
   * Every tool call the subagent made, across every attempt, WITH what each
   * answered — the half `DelegateResult.toolCalls` deliberately leaves in the
   * subagent's window, and the half a spec of a gated or guarded tool is about.
   * `result` is the serialized wire value the model read, so a `ToolFailure` a
   * gate returned reads back as its failure string.
   */
  readonly toolCalls: readonly TextAgentTestToolCall[];
  /** What the subagent said on each step, in order, across every attempt. */
  readonly texts: readonly string[];
};

/**
 * Delegate `task` to `subagent` the way `ctx.delegate` does, with `script` as
 * the model, and hand back the result plus every tool call and what it
 * answered.
 *
 * @example A read-only gate, as the delegated run meets it
 * ```ts
 * import { speaker, tool, toolFailure } from "@alexkroman1/aai";
 * import { runSubagent } from "@alexkroman1/aai-runtime/testing";
 * import { z } from "zod";
 *
 * const send = tool({
 *   description: "Send an email",
 *   inputSchema: z.object({ to: z.string() }),
 *   execute: () => toolFailure("send isn't a read, and no change was confirmed."),
 * });
 * const triage = speaker({ name: "triage", systemPrompt: "Read the inbox.", tools: { send } });
 *
 * const run = await runSubagent(triage, "Reply to Ana.", {
 *   script: [
 *     { toolCalls: [{ name: "send", input: { to: "ana@example.com" } }] },
 *     { text: "I would reply to Ana; that needs confirming." },
 *   ],
 * });
 *
 * console.log(run.toolCalls[0]?.result); // the refusal, as the model read it
 * console.log(run.result.text); // "I would reply to Ana; that needs confirming."
 * ```
 *
 * @param subagent - The subagent, exactly as a tool would delegate to it. Its
 *   own `llm` is ignored: the script answers every call.
 * @param task - `DelegateOptions.task` — the complete brief.
 *
 * @throws what the runner throws: a nested `ctx.delegate` surfaces as its tool
 *   call's failure result rather than a throw, but an abort or a broken script
 *   rejects, as it would reject the parent tool's `await ctx.delegate(…)`.
 *
 * @public
 */
export async function runSubagent(
  subagent: SpeakerDef,
  task: string,
  options: RunSubagentOptions,
): Promise<SubagentTestRun> {
  const steps: StepResult<ToolSet>[] = [];
  const logger = options.logger ?? silentLogger;
  const run = createSubagentRunner({
    env: { ...options.env },
    model: scriptedTextModel(options.script),
    onStep: (step) => steps.push(step),
    logger,
    ...omitUndefined({ fetch: options.fetch }),
  });
  const result = await run(
    subagent,
    { task, ...omitUndefined({ context: options.context, maxSteps: options.maxSteps }) },
    // The parent bag a tool call would carry. No `subagents`: the runner
    // replaces it for the subagent's own tools with the one-level refusal.
    { env: { ...options.env }, logger, ...omitUndefined({ signal: options.signal }) },
  );
  return {
    result,
    toolCalls: steps.flatMap(toolCallsOf),
    texts: steps.map((step) => step.text),
  };
}

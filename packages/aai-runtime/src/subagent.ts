// Copyright 2026 the AAI authors. MIT license.
/**
 * Host-side implementation of the `ctx.delegate` capability
 * (see `sdk/speaker.ts` in `@alexkroman1/aai` for the contract).
 *
 * A subagent is the AI SDK's own subagent pattern — a `ToolLoopAgent` invoked
 * from inside a tool's `execute` — with the three things that pattern leaves
 * to the author supplied by the runtime instead:
 *
 * - **the model**, resolved through the same `resolveLlm` registry the
 *   pipeline and `ctx.generate` use, with credentials from the agent's env and
 *   never `process.env`;
 * - **the tools**, run through {@link executeToolCall} like every other tool
 *   call, so a subagent's tools get argument coercion, Standard Schema
 *   validation, the per-call deadline, a real `ToolContext`, and
 *   failure-shaped-as-a-tool-result — the same guarantees the parent loop
 *   gives, rather than a second hand-rolled set;
 * - **the step budget**, whose last step is spent with `toolChoice: "none"` so
 *   a capped subagent ANSWERS instead of stopping mid-chain. That is
 *   {@link forceFinalAnswer}, the same rule and the same code as the voice
 *   pipeline and {@link createTextAgent}.
 *
 * Like `db` and `generate`, one implementation runs wherever the runtime runs —
 * in-process under `aai dev`, inside the guest sandbox on the platform — so
 * dev and prod cannot drift on what a delegated run may reach.
 *
 * **A guardrail is a fourth thing the runtime owns.** `SpeakerDef.guardrail`
 * judges an attempt and may send it back with a complaint, which is a loop an
 * author could write around `ctx.delegate` — and could not write CORRECTLY,
 * because the only version available outside this function starts a fresh run.
 * Here the retry continues the conversation it is correcting, so the rejected
 * attempt's tool results are still in the window when the model is told what
 * was wrong with them. See {@link reviseRequest}.
 *
 * **A subagent's context is the parent's, minus the conversation.** Its tools
 * see the same `env`, the same slots, the same `db`, the same `sessionId` — it
 * is the same session, and a subagent that could not read the cart would be a
 * worse tool than the one that delegated to it. What it does NOT see is
 * `ctx.messages`: the isolation a subagent exists for is the CONTEXT WINDOW,
 * and a subagent handed the transcript has given that back. The brief in
 * `DelegateOptions.task` is what carries anything from the conversation, which
 * is why the contract insists it be written as a complete one.
 */

import type {
  DelegateAnswer,
  DelegateResult,
  DelegateToolCall,
  SpeakerDef,
} from "@alexkroman1/aai";
import { DEFAULT_GUARDRAIL_MAX_REVISIONS } from "@alexkroman1/aai";
import type { ProviderEnv } from "@alexkroman1/aai/host-internal";
import { normalizeLlm, resolveAllBuiltins } from "@alexkroman1/aai/host-internal";
import { DEFAULT_MAX_STEPS, settleDelegateReply } from "@alexkroman1/aai/internal";
import type { LlmProvider } from "@alexkroman1/aai/llm";
import { agentToolsToSchemas, toolset } from "@alexkroman1/aai/manifest";
import { omitUndefined } from "@alexkroman1/aai/utils";
import {
  type LanguageModel,
  type ModelMessage,
  type StepResult,
  stepCountIs,
  ToolLoopAgent,
  type ToolSet,
} from "ai";
import { createLlmModelCache, isLlmDescriptor } from "./_llm-model-cache.ts";
import { composePreparers, forceFinalAnswer } from "./_prepare-step.ts";
import type { RunCodeExecutor } from "./host-agent-options.ts";
import { consoleLogger, type Logger } from "./logger.ts";
import {
  createToolDispatcher,
  executeToolCall,
  pairToolCallsLogged,
  type SubagentRunner,
  toVercelTools,
} from "./tools/index.ts";
import type { StepUsage, UsageMeter } from "./usage-meter.ts";

/**
 * Options for {@link createSubagentRunner}.
 * @internal
 */
export type CreateSubagentRunnerOptions = {
  /**
   * Default LLM descriptor — the agent's own. A subagent may name its own
   * with `SpeakerDef.llm`; when neither is present a delegation fails with a
   * descriptive error, exactly as `ctx.generate` does (an S2S agent has no
   * pipeline LLM and must name one).
   */
  llm?: LlmProvider | undefined;
  /** Env the provider credential resolves from (agent env / providerEnv). */
  env: ProviderEnv;
  /** Override the builtins' fetch. Tests only — see `BuiltinToolOptions`. */
  fetch?: typeof globalThis.fetch | undefined;
  /** In-sandbox `run_code` executor, for a subagent that enables that builtin. */
  runCode?: RunCodeExecutor | undefined;
  logger?: Logger | undefined;
  /**
   * A resolved model that answers EVERY delegation, in place of the `llm`
   * descriptor and the subagent's own `SpeakerDef.llm`. The seam
   * `runSubagent` (`./testing/run-subagent.ts`) drives a scripted model
   * through; a deployment never sets it.
   */
  model?: LanguageModel | undefined;
  /**
   * Called with every completed step of every attempt, revisions included —
   * what a spec reads a run's tool RESULTS off, which `DelegateResult`
   * deliberately does not carry.
   */
  onStep?: ((step: StepResult<ToolSet>) => void) | undefined;
};

/**
 * Why a subagent's own tools cannot delegate again.
 *
 * Stated rather than left to a generic "not available": the author who hits it
 * wrote a legal-looking `ctx.delegate` inside a tool a subagent calls, and the
 * useful thing to say is that the depth is the rule, not that the capability
 * is missing here.
 *
 * @internal
 */
export const NESTED_DELEGATE_MESSAGE =
  "ctx.delegate is not available inside a subagent's own tools: delegation is " +
  "one level deep. A subagent that may delegate can delegate to itself, and " +
  "nothing at this seam can see the recursion — give the subagent the tool it " +
  "needs directly, or have the parent tool run the second subagent itself.";

/**
 * Build the host `ctx.delegate` implementation for one agent.
 *
 * Models resolve lazily and are memoized per descriptor OBJECT, like
 * `createGenerateFn` — a subagent declared at module scope hands back the same
 * descriptor on every call, so one client is reused across a session's
 * delegations.
 *
 * @internal
 */
export function createSubagentRunner(options: CreateSubagentRunnerOptions): SubagentRunner {
  const logger = options.logger ?? consoleLogger;
  const modelFor = createLlmModelCache(options.env);

  const resolveModel = (sub: SpeakerDef): LanguageModel => {
    if (options.model) return options.model;
    const descriptor = sub.llm ? normalizeLlm(sub.llm) : options.llm;
    if (!isLlmDescriptor(descriptor)) {
      throw new Error(
        `subagent "${sub.name}": no LLM configured. Give the subagent an \`llm\` ` +
          "(a descriptor from @alexkroman1/aai/llm, or a model-id string), or run " +
          "the agent in pipeline mode.",
      );
    }
    return modelFor(descriptor);
  };

  return async (sub, delegateOptions, parent) => {
    const model = resolveModel(sub);
    const maxRevisions = sub.maxRevisions ?? DEFAULT_GUARDRAIL_MAX_REVISIONS;
    const maxSteps = delegateOptions.maxSteps ?? sub.maxSteps ?? DEFAULT_MAX_STEPS;
    const sessionId = parent.sessionId ?? "";

    const builtins = resolveAllBuiltins(sub.builtinTools ?? [], {
      ...omitUndefined({ fetch: options.fetch }),
      ...omitUndefined({ runCode: options.runCode }),
    });
    // The speaker's OWN tools first, builtins LAST: composition is first-wins,
    // the policy `mergeBuiltinSurface` applies one level up, so a colliding
    // builtin is neither advertised nor run.
    const toolsets = [toolset("subagent", sub.tools ?? {}), toolset("builtin", builtins.defs)];
    const schemas = agentToolsToSchemas(toolsets);

    const executeTool = createToolDispatcher(toolsets, (set, call) =>
      executeToolCall(call.name, call.args, {
        ...parent,
        toolset: set,
        // The subagent's conversation, not the session's — see the module doc.
        messages: call.messages,
        // One level. The runner is REPLACED rather than dropped so the refusal
        // says why, not merely that nothing is wired here.
        subagents: () => Promise.reject(new Error(NESTED_DELEGATE_MESSAGE)),
      }),
    );

    const agent = new ToolLoopAgent({
      id: sub.name,
      model,
      // `instructions` is the agent library's own key; `systemPrompt` is ours.
      instructions: buildInstructions(sub, delegateOptions.context),
      tools: toVercelTools(schemas, {
        executeTool,
        sessionId,
        // A subagent's tools read an EMPTY `ctx.messages`, deliberately: the
        // session transcript is exactly the context this indirection exists to
        // keep out of the subagent's window.
        messages: () => [],
        ...omitUndefined({ signal: parent.signal }),
      }),
      // One more than the tool-calling budget, so the forced answering step has
      // somewhere to run — the same arithmetic as `createTextAgent`.
      stopWhen: stepCountIs(maxSteps + 1),
      prepareStep: composePreparers([
        { stage: "force-final-answer", prepare: forceFinalAnswer(maxSteps, logger, sessionId) },
      ]),
      // The subagent's `ModelTuning` — `SpeakerDef` omits `maxRetries`, so
      // its requests retry on the AI SDK default; the guardrail's budget is
      // `maxRevisions`, read above.
      ...omitUndefined({
        temperature: sub.temperature,
        maxOutputTokens: sub.maxOutputTokens,
      }),
      // Agent-level, so the SDK MERGES it with the per-attempt meter callback
      // `runUntilAccepted` passes — both fire, on every attempt's steps.
      ...omitUndefined({ onStepFinish: options.onStep }),
    });

    return runUntilAccepted({
      agent,
      sub,
      maxRevisions,
      logger,
      sessionId,
      ...omitUndefined({ signal: parent.signal }),
      // The PARENT's meter, off the bag the tool call already carried: a
      // delegated run spends on the session that delegated, which is the whole
      // reason it belongs on a session budget at all. `undefined` for a
      // sessionless parent (`stepDelegate`) — see `./usage-meter.ts`.
      ...omitUndefined({ usage: parent.usage }),
      task: delegateOptions.task,
    });
  };
}

/**
 * What the delegating session's meter is owed by one attempt: a refusal before
 * the request, and a report per completed step.
 *
 * Both INSIDE the retry loop, which is the half a first draft got wrong. A
 * revision is another full run against the same budget, so a check placed above
 * the loop bounds the first attempt and nothing after it; and a report per
 * ATTEMPT rather than per step would hide a run that blew the cap on step two
 * of six until all six had been paid for.
 *
 * A pair rather than two `usage?.` expressions at the call site, because
 * `runUntilAccepted` is already at the cognitive-complexity cap and two more
 * conditionals put it over — the branch belongs where it is decided once.
 */
function budgetFor(usage: UsageMeter | undefined): {
  check: () => void;
  onStepFinish?: ((step: { usage: StepUsage }) => void) | undefined;
} {
  if (!usage) return { check: () => undefined };
  return {
    check: () => {
      const spent = usage.exhausted();
      // Throws rather than returning the last answer unaccepted: there IS no
      // answer, and a `DelegateResult` reporting zero steps would read as a
      // subagent that had nothing to say.
      if (spent !== undefined) throw new Error(spent);
    },
    onStepFinish: (step) => usage.record(step.usage),
  };
}

/** What {@link runUntilAccepted} needs, which is the run and nothing about how it was built. */
type GuardedRun = {
  agent: ToolLoopAgent;
  sub: SpeakerDef;
  task: string;
  /** For the log line a repaired tool pair writes. */
  sessionId: string;
  maxRevisions: number;
  logger: Logger;
  signal?: AbortSignal | undefined;
  /** The delegating session's meter — every step of every attempt reports here. */
  usage?: UsageMeter | undefined;
};

/**
 * Run the subagent, and keep running it while its guardrail sends the answer
 * back.
 *
 * Split from the runner above rather than inlined, and the reason is the seam
 * rather than the line count: everything up there is about BUILDING one
 * `ToolLoopAgent` from a definition, and this is about how many times to run the
 * thing that was built. A subagent with no guardrail settles on the first pass,
 * so the loop costs it one comparison.
 */
async function runUntilAccepted(run: GuardedRun): Promise<DelegateResult> {
  const { agent, sub, maxRevisions, logger, usage } = run;
  // The conversation this delegation is, GROWN across revisions rather than
  // restarted: a rejected attempt keeps its own tool results, so the retry does
  // not pay again for the four pages it already read. See `reviseRequest` for
  // why a fresh run was the wrong shape.
  const messages: ModelMessage[] = [{ role: "user", content: run.task }];
  let revisions = 0;

  const budget = budgetFor(usage);

  while (true) {
    budget.check();
    const result = await agent.generate({
      messages,
      ...omitUndefined({ abortSignal: run.signal }),
      ...omitUndefined({ onStepFinish: budget.onStepFinish }),
    });
    const answer: DelegateAnswer = {
      text: result.text,
      steps: result.steps.length,
      toolCalls: collectToolCalls(result.steps),
    };

    // The SHAPE first, then the judgement (`settleDelegateReply`, shared with
    // `stubDelegate`). Both produce the same thing, a complaint or nothing, so
    // ONE retry path serves them: the machinery a guardrail rejection already
    // needed is exactly what a mis-shaped reply needs, and a single accounting
    // means the two cannot disagree about how many revisions a run has left.
    const settled = await settleDelegateReply(sub, answer.text, () => judgeAnswer(sub, answer));
    const { complaint } = settled;
    if (complaint === undefined) return { ...answer, ...settled, revisions };
    if (revisions >= maxRevisions) {
      logGaveUp(run, answer.text, settled, revisions, complaint);
      return { ...answer, ...settled, revisions };
    }

    // PAIRED, because the revision SENDS this: an attempt whose last step ended
    // on an unexecuted tool call would refuse it outright (`tools/call-pairs.ts`).
    const kept = pairToolCallsLogged(result.responseMessages, logger, run.sessionId);
    messages.push(...kept, { role: "user", content: reviseRequest(complaint) });
    revisions += 1;
  }
}

/**
 * Log a run returning unaccepted, naming WHICH check rejected: "blank answer",
 * "guardrail" and "schema" are different problems for whoever reads the log — one is a
 * judgement the answer failed, the other is a reply that never had the right
 * shape. A schema'd reply carries `object` exactly when it parsed.
 */
function logGaveUp(
  { sub, logger }: GuardedRun,
  text: string,
  settled: { readonly object?: unknown },
  revisions: number,
  complaint: string,
): void {
  const rejectedBy = rejectionKind(text, sub.schema !== undefined && !("object" in settled));
  logger.info?.(
    `subagent "${sub.name}": ${rejectedBy} still rejecting after ${revisions} ${revisions === 1 ? "revision" : "revisions"} — returning the last answer unaccepted (${complaint})`,
  );
}

/**
 * The guardrail's verdict as a complaint or nothing — what
 * `settleDelegateReply` takes as its `judge`.
 */
async function judgeAnswer(sub: SpeakerDef, answer: DelegateAnswer): Promise<string | undefined> {
  if (!sub.guardrail) return undefined;
  const verdict = await sub.guardrail(answer);
  return verdict === true ? undefined : verdict;
}

/**
 * The subagent's instructions: its own prompt, what a good answer looks like,
 * then whatever this CALL added.
 *
 * The order is the one an author would write by hand and the reason
 * {@link SpeakerDef.expectedOutput} is a field at all — a standing rule about
 * the shape of the answer, then the per-call brief that may refine it. Reversed,
 * a `context` saying "one sentence is enough this time" would be overruled by a
 * definition it has no way to see.
 *
 * `## EXPECTED OUTPUT` matches the heading style of the framework's own system
 * prompt (`PROMPT_SPEAKING`, `PROMPT_TOOLS`, …), so a subagent's instructions
 * read like every other prompt this SDK assembles rather than like a second
 * convention.
 */
function buildInstructions(sub: SpeakerDef, context: string | undefined): string {
  const sections = [sub.systemPrompt];
  if (sub.expectedOutput) sections.push(`## EXPECTED OUTPUT\n${sub.expectedOutput}`);
  if (context) sections.push(context);
  return sections.join("\n\n");
}

/**
 * What a rejected subagent is told, as its next user turn.
 *
 * **The retry CONTINUES the run rather than restarting it**, which is the whole
 * design and the thing to preserve. A fresh run given "your last answer was
 * wrong, here is why" has to re-derive everything: a researcher would search and
 * read the same four pages a second time, at the same cost and latency, to fix a
 * missing citation it was holding the source for. Continuing means the model is
 * looking at its own tool results and its own rejected answer when it is told
 * what is wrong with them, which is both cheaper and a better prompt.
 *
 * The last sentence is not decoration. The parent reads
 * {@link DelegateResult.text} — the FINAL message — so a model that answers a
 * complaint conversationally ("Good catch, I'll add the source") has replaced
 * the answer with a reply about the answer, and the delegation returns that.
 * It is the same failure {@link SpeakerDef.expectedOutput} exists for, reached
 * one turn later.
 */
function reviseRequest(complaint: string): string {
  return [
    `That answer was not accepted: ${complaint}`,
    "",
    "Fix it and give the corrected answer IN FULL. Your final message is the " +
      "whole of what the caller receives — they never see this exchange, so do " +
      "not describe the correction or acknowledge it, just answer again properly.",
  ].join("\n");
}

/**
 * Every tool call the run made, flattened across its steps.
 *
 * The RESULTS are deliberately not carried: they are what stayed inside the
 * subagent's context window, and a caller handed them back has undone the
 * delegation. What a caller legitimately wants is the shape of the work — how
 * many lookups, against what — which is the call alone.
 */
function collectToolCalls(
  steps: readonly { toolCalls: readonly { toolName: string; input: unknown }[] }[],
): readonly DelegateToolCall[] {
  return steps.flatMap((step) =>
    step.toolCalls.map((call) => ({ name: call.toolName, input: call.input })),
  );
}

/** What a still-rejected answer was rejected by, for the give-up log line. */
function rejectionKind(text: string, schemaFailed: boolean): string {
  if (!text.trim()) return "blank answer";
  return schemaFailed ? "schema" : "guardrail";
}

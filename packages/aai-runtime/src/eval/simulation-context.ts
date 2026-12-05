// Copyright 2026 the AAI authors. MIT license.
/**
 * `evalSimulation` — the `simulate` and `judge` pair for one eval case, with the
 * MODEL decision made the way the rest of the suite makes it.
 *
 * A case asks for it rather than being handed it: a `describeEval` /
 * `describeTextEval` context carries its `session` and `mode` and nothing about
 * simulated callers, so the simulation surface is its own capability
 * (`eval-simulate`), versioned apart from the harness a case runs in — though
 * not its own import: it is on `@alexkroman1/aai-runtime/eval/vitest` beside
 * the suite (and on the runner-free `/eval`).
 *
 * Live, the caller and the judge run on `callerLlm`/`judgeLlm`,
 * falling back to the model the agent itself is evaluated on — one key, one
 * bill, and nothing new to configure for a first simulation. In a keyless run
 * both are SCRIPTED, like the agent's own model: `stubCaller` is the caller's
 * lines, `stubJudge` the rulings, and a stub verdict says it is one
 * (`CallVerdict.scripted`). A keyless simulation checks that the loop, the
 * hang-up and the metrics are wired; it grades nothing.
 *
 * One function for both doors so the two cannot come to disagree about which
 * model a simulated caller runs on.
 *
 * {@link evalSimulation} carries the worked example.
 *
 * @module
 */

import type { AgentDef } from "@alexkroman1/aai";
import type { ProviderEnv } from "@alexkroman1/aai/host-internal";
import { ASSEMBLYAI_LLM_DEFAULT_MODEL, type LlmProvider, llm } from "@alexkroman1/aai/llm";
import { omitUndefined } from "@alexkroman1/aai/utils";
import type { EvalMode } from "./_announce.ts";
import { evalEnvs } from "./_env.ts";
import { runningEvalSuite } from "./_suite-frame.ts";
import { type CallVerdict, type JudgeInput, judgeCall, runJudge } from "./judge.ts";
import {
  END_CALL_TOOL,
  type SimulatedCall,
  type SimulatedCaller,
  type SimulationTarget,
  simulateCall,
} from "./simulate.ts";
import { installStubLlm, type StubScript } from "./stub-llm.ts";

/**
 * What a case gets for running a simulated caller and grading the result.
 *
 * @sealed
 */
export type EvalSimulationContext = {
  /**
   * Run a simulated caller against this case's session (or text agent) until
   * it hangs up or `maxTurns` runs out. See `simulateCall`.
   */
  simulate(
    caller: SimulatedCaller,
    options?: { readonly maxTurns?: number },
  ): Promise<SimulatedCall>;
  /**
   * Have a model rule on `criteria` over a simulated call, a list of turns,
   * the case's `session` itself, or a transcript — every form but the last
   * with the user's lines as well as the agent's. See `judgeCall`.
   */
  judge(
    input: JudgeInput,
    criteria: readonly string[],
    options?: { readonly context?: string },
  ): Promise<CallVerdict>;
};

/**
 * A suite's simulation defaults — `describeEval`'s (and `describeTextEval`'s)
 * `simulation` option. Every {@link evalSimulation} built inside one of its
 * cases starts from these; the call's own options still win.
 *
 * @input
 */
export type EvalSuiteSimulationOptions = {
  /** The model that PLAYS the caller when live. Defaults to the agent's model. */
  readonly callerLlm?: LlmProvider;
  /** The model that JUDGES when live. Defaults to the agent's model. */
  readonly judgeLlm?: LlmProvider;
  /**
   * The judge's output-token budget when live. See
   * `JudgeCallOptions.maxOutputTokens`.
   *
   * @defaultValue 8000
   */
  readonly judgeMaxOutputTokens?: number;
};

/**
 * What {@link evalSimulation} takes.
 *
 * Inside a `describeEval` / `describeTextEval` case, `agent`, `env`, `llm`,
 * `providerEnv` and the suite's `simulation` defaults come from the RUNNING
 * suite, so a case writes only `{ mode, target }`. Anything passed here wins.
 *
 * @input
 */
export type EvalSimulationOptions = EvalSuiteSimulationOptions & {
  /**
   * The agent under evaluation. Live, the caller and the judge default to its
   * model. Defaults to the running suite's agent; outside a suite it is
   * required, and `evalSimulation` throws without it.
   */
  readonly agent?: AgentDef;
  /**
   * Which model this run got — the case context's `mode`. `"stub"` scripts the
   * caller and the judge too; a keyless simulation checks wiring, not behaviour.
   */
  readonly mode: EvalMode;
  /** What the simulated caller talks to — the case's `session`, or its text `agent`. */
  readonly target: SimulationTarget;
  /**
   * The model the AGENT was evaluated on, when the suite overrode it (its
   * `llm` option) — the live default for `callerLlm` and `judgeLlm`. Defaults
   * to the running suite's `llm`.
   */
  readonly llm?: LlmProvider;
  /**
   * The agent env, for live credentials. Defaults to the running suite's
   * `env`, else the env `aai eval` declared for this project
   * ({@link evalAgentEnv}), else none.
   */
  readonly env?: Record<string, string>;
  /**
   * Provider credentials when live. Defaults to the running suite's
   * `providerEnv`, else `env` plus the host's own.
   */
  readonly providerEnv?: ProviderEnv;
  /**
   * The simulated caller's lines in a keyless run, one per caller turn. End it
   * with `{ tool: "end_call", args: { reason } }`; absent, the stub caller says
   * one line and hangs up.
   */
  readonly stubCaller?: StubScript;
  /**
   * The rulings a keyless judge hands back, one per criterion in order —
   * missing entries pass. Absent, every criterion passes, marked scripted.
   */
  readonly stubJudge?: readonly boolean[];
};

const DEFAULT_STUB_CALLER: StubScript = [
  "Hi, I'm calling for some help, please.",
  { tool: END_CALL_TOOL, args: { reason: "the scripted caller finished" } },
];

/**
 * Build the `simulate`/`judge` pair for one case. Every stub it installs is
 * released before the call that installed it returns, so a case owes nothing
 * back.
 *
 * In a `describeEval` / `describeTextEval` case it builds the pair from the
 * case's own `session` and `mode`, live or scripted the way the rest of the
 * suite is — and takes the agent, its env and model, and the suite's
 * `simulation` defaults from the suite the case runs in:
 *
 * ```ts
 * import { type EvalTestContext, evalSimulation } from "@alexkroman1/aai-runtime/eval/vitest";
 *
 * // The body of a `describeEval` case: `session` and `mode` come from its context.
 * export async function forecastCase({ session, mode }: EvalTestContext): Promise<boolean> {
 *   const { simulate, judge } = evalSimulation({ mode, target: session });
 *   const call = await simulate({ persona: "a commuter", goal: "the forecast" });
 *   return (await judge(call, ["It answered the question."])).pass;
 * }
 * ```
 *
 * @throws when called outside a running `describeEval` / `describeTextEval`
 *   case without an `agent` — there is no suite to take one from.
 *
 * @public
 */
export function evalSimulation(options: EvalSimulationOptions): EvalSimulationContext {
  const settings = withSuiteDefaults(options);
  const { agent, mode, target } = settings;
  const liveEnv = (): ProviderEnv => evalEnvs(settings).providerEnv;
  const agentModel = (): LlmProvider =>
    settings.llm ??
    agent.llm ??
    llm({ provider: "assemblyai", model: ASSEMBLYAI_LLM_DEFAULT_MODEL });

  return {
    async simulate(caller, options) {
      if (mode === "live") {
        return await simulateCall(target, {
          caller,
          llm: settings.callerLlm ?? agentModel(),
          providerEnv: liveEnv(),
          ...omitUndefined({ maxTurns: options?.maxTurns }),
        });
      }
      const stub = installStubLlm(settings.stubCaller ?? DEFAULT_STUB_CALLER);
      try {
        return await simulateCall(target, {
          caller,
          llm: stub.llm,
          providerEnv: stub.env,
          ...omitUndefined({ maxTurns: options?.maxTurns }),
        });
      } finally {
        stub.release();
      }
    },
    async judge(input, criteria, options) {
      const context = omitUndefined({ context: options?.context });
      if (mode === "live") {
        return await judgeCall(input, {
          criteria,
          llm: settings.judgeLlm ?? agentModel(),
          providerEnv: liveEnv(),
          ...context,
          ...omitUndefined({ maxOutputTokens: settings.judgeMaxOutputTokens }),
        });
      }
      const rulings = criteria.map((_, i) => ({
        index: i + 1,
        pass: settings.stubJudge?.[i] ?? true,
        reason: "scripted ruling (stubJudge) — no model read this transcript",
      }));
      const stub = installStubLlm(
        JSON.stringify({
          criteria: rulings,
          summary: "Scripted verdict from the eval stub judge.",
        }),
      );
      try {
        return await runJudge(
          input,
          { criteria, llm: stub.llm, providerEnv: stub.env, ...context },
          true,
        );
      } finally {
        stub.release();
      }
    },
  };
}

/**
 * `options` over the running suite's frame, field by field: an explicit
 * option always wins, and outside a suite nothing is filled in.
 *
 * @throws when there is no `agent` from either.
 */
function withSuiteDefaults(
  options: EvalSimulationOptions,
): EvalSimulationOptions & { readonly agent: AgentDef } {
  const suite = runningEvalSuite();
  const agent = options.agent ?? suite?.agent;
  if (agent === undefined) {
    throw new Error(
      "evalSimulation: pass `agent` — it defaults to the running suite's agent only inside " +
        "a `describeEval` / `describeTextEval` case, and this call is not in one.",
    );
  }
  return {
    ...omitUndefined({
      env: suite?.env,
      llm: suite?.llm,
      providerEnv: suite?.providerEnv,
      callerLlm: suite?.simulation?.callerLlm,
      judgeLlm: suite?.simulation?.judgeLlm,
      judgeMaxOutputTokens: suite?.simulation?.judgeMaxOutputTokens,
    }),
    ...omitUndefined(options),
    mode: options.mode,
    target: options.target,
    agent,
  };
}

// Copyright 2026 the AAI authors. MIT license.
/**
 * The RUNNING suite, as a case body's own code can find it: which agent the
 * suite evaluates, on which env and model, and its simulation defaults.
 *
 * What it is for is `evalSimulation({ mode, target })`: a case body calls it
 * with no `agent`, and the suite it runs in supplies one. Without this every
 * case module rebuilt the same helper — a module-level `setEvalAgent` /
 * `evalAgent` pair whose only job was to carry the agent from the suite to
 * the call — and passed the env and the judge model by hand each time.
 *
 * An `AsyncLocalStorage` rather than a module-level variable, for the reason
 * `workflow/run-context.ts` gives: concurrent cases (`test.concurrent`, two
 * suites in one worker) must each read their OWN suite, and the frame follows
 * the body across every `await` without anyone passing it. `runCase` and
 * `describeTextEval` enter it around the body and nothing else does, so
 * outside a case there is no frame and `evalSimulation` says so.
 *
 * @module
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentDef } from "@alexkroman1/aai";
import type { ProviderEnv } from "@alexkroman1/aai/host-internal";
import type { LlmProvider } from "@alexkroman1/aai/llm";
import type { EvalSuiteSimulationOptions } from "./simulation-context.ts";

/** What a running case's suite says about itself. */
export type EvalSuiteFrame = {
  readonly agent: AgentDef;
  /** The suite's `env`, as it passed it — absent means `aai eval`'s default. */
  readonly env?: Record<string, string> | undefined;
  /** The suite's `llm` override, when it set one. */
  readonly llm?: LlmProvider | undefined;
  /** The suite's own `providerEnv`, never a stub's. */
  readonly providerEnv?: ProviderEnv | undefined;
  readonly simulation?: EvalSuiteSimulationOptions | undefined;
};

const storage = new AsyncLocalStorage<EvalSuiteFrame>();

/** Run `body` with `frame` as the running suite. */
export function withEvalSuite<T>(frame: EvalSuiteFrame, body: () => Promise<T>): Promise<T> {
  return storage.run(frame, body);
}

/** The suite the calling case runs in, or `undefined` outside one. */
export function runningEvalSuite(): EvalSuiteFrame | undefined {
  return storage.getStore();
}

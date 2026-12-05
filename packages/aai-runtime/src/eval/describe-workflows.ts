// Copyright 2026 the AAI authors. MIT license.
/**
 * `describeWorkflowEval` — a gated eval suite for a WORKFLOW APP.
 *
 * The sibling of `describeEval` and the same three decisions (is there a key,
 * what does a keyless run still prove, which mode did I get) answered for the
 * other kind of agent: one with no session to open, whose product is a durable
 * run. Read `describe.ts` for the argument; only what DIFFERS is here.
 *
 * Two things differ, and both are about honesty rather than convenience.
 *
 * **The credential gate reads `requiredEnv`.** `describeEval` asks
 * `evalCredentials`, which reports `[]` missing for a `mode: "workflow-app"` agent —
 * correctly, since a workflow app opens no provider socket from a session. Asked
 * alone it makes every keyless workflow suite go LIVE and fail on a 401 inside a
 * step, so this asks `resolveWorkflowEvalMode`, which is the union of the
 * provider names and the `requiredEnv` the app declares.
 *
 * **There is no `stubReply`, and a case is handed the MODE instead.** A voice
 * agent has exactly one model, so a scripted reply is a complete description of
 * a stub run; a workflow's steps reach a model, a transcription endpoint, an
 * upload store, a stranger's web server, and every one of those has a published
 * fake already (`installStubUploads`, `installStubStepFetch`,
 * `installStubTranscribe`, `installStubSpeech` on
 * `@alexkroman1/aai/testing/vitest`). Inventing a per-provider option here
 * would be a second vocabulary over those, and it would mean this module
 * choosing which calls a LIVE eval really makes. So a case installs what it
 * needs and branches on `mode`:
 *
 * ```ts no-check
 * describeWorkflowEval(agentDef, (test) => {
 *   test("transcribes the recording it was given", async ({ app, mode }) => {
 *     installStubUploads({ upl_1: { bytes: wav, name: "standup.wav" } });
 *     if (mode === "stub") installStubTranscribe({ text: "hello there" });
 *
 *     const run = await app.run(transcribe, { recording: "upl_1" });
 *     expect(run.status).toBe("completed");
 *     expect(run.output?.transcript).toMatch(/hello/i);
 *   });
 * });
 * ```
 *
 * **The VOICE is the one provider a LIVE suite gets by default.** `stepSpeak`
 * reads a published synthesizer and a template author has no real one to pass,
 * so a live suite given no `speech` publishes the real AssemblyAI synthesizer
 * ({@link liveSpeech}); a case's `installStubSpeech` still replaces it, and a
 * SCRIPTED suite keeps the engine's fail-by-name default.
 *
 * **A run here is not durable.** `eval/workflow-engine.ts` says exactly what
 * that costs; nothing declared with this may be reported as covering replay,
 * resume or retry.
 *
 * @module
 */

import type { AgentDef } from "@alexkroman1/aai";
import { describe, test } from "vitest";
import { announceEvalMode, closeEvalSuite, type EvalMode } from "./_announce.ts";
import {
  type EvalSteps,
  type EvalStepsOptions,
  refuseStepsBeside,
  withCaseSteps,
} from "./_case-steps.ts";
import { evalOnlySelects, evalRepeat } from "./_env.ts";
import { runRepeats, SuiteSpread } from "./_spread.ts";
import { stubbedEnv, stubProcessEnv } from "./_stubbed-env.ts";
import { resolveWorkflowEvalMode } from "./eval-mode.ts";
import { type EvalWorkflows, type EvalWorkflowsOptions, openEvalWorkflows } from "./workflows.ts";

/**
 * The real AssemblyAI synthesizer, loaded on its first call.
 *
 * LAZY on purpose: `step-speak.ts` imports `ws`, and naming it statically
 * would put the socket code into the module graph of every program whose eval
 * file imports `/eval/vitest` — the same graph reason `stepFetch` is taken as a
 * value. A scripted suite never calls this, so it never loads it.
 */
const liveSpeech: NonNullable<EvalWorkflowsOptions["speech"]> = async (request) =>
  (await import("../step-speak.ts")).speakOverWebSocket(request);

/**
 * What a workflow case gets to say about how it should be run.
 *
 * @input
 */
export type EvalWorkflowCaseOptions = {
  /**
   * This case only means something against real providers — it is SKIPPED in
   * stub mode.
   *
   * Reach for it when a step MUST reach the far side for the claim to mean
   * anything: a transcript that has to be of the audio, a summary that has to
   * be of the page. A case that can be scripted should be, because a scripted
   * run is what a pipeline with no key can still gate on.
   */
  readonly live?: boolean;
};

/**
 * What a workflow case body is handed.
 *
 * @sealed
 */
export type EvalWorkflowTestContext = {
  /** Opened for this case, closed after it. */
  readonly app: EvalWorkflows;
  /**
   * Which mode this run got.
   *
   * Unlike a voice case, a workflow case is EXPECTED to branch on it: it is what
   * decides whether to install a fake for a provider a step would otherwise
   * really dial.
   */
  readonly mode: EvalMode;
  /**
   * The case's scripted step HTTP, when the suite passed `steps` — see
   * `DescribeEvalOptions.steps`; `undefined` in a suite given none.
   */
  readonly steps: EvalSteps | undefined;
};

/** Declare one workflow eval case. The app is opened for it and closed after it. */
export type EvalWorkflowTest = (
  name: string,
  body: (ctx: EvalWorkflowTestContext) => Promise<void>,
  options?: EvalWorkflowCaseOptions,
) => void;

/**
 * Declare an eval suite for a workflow app.
 *
 * The signature mirrors `describeEval` down to the two things a LINTER decides —
 * the callback parameter is named `test` (`noMisplacedAssertion` matches the
 * callee identifier) and a case body takes a DESTRUCTURED context
 * (`noDoneCallback` reads the first positional parameter of an async test
 * callback as jest's `done`). Do not tidy either.
 */
export function describeWorkflowEval(
  agent: AgentDef,
  define: (test: EvalWorkflowTest) => void,
  options?: Omit<EvalWorkflowsOptions, "agent"> & {
    /**
     * The step fetch every case's steps dial, scripted, held and drained by
     * the harness — see `DescribeEvalOptions.steps`. Mutually exclusive with
     * `stepFetch`.
     */
    readonly steps?: EvalStepsOptions | undefined;
  },
): void {
  if (options?.steps !== undefined && options.stepFetch !== undefined) {
    refuseStepsBeside(describeWorkflowEval.name, ["`stepFetch`"]);
  }
  const { steps: stepsOptions, ...appOptions } = options ?? {};
  const { mode, reason } = resolveWorkflowEvalMode(agent);
  // One line, every run, before any case — the same rule `describeEval` follows,
  // through the same stderr write for the same reason (see `announceEvalMode`):
  // a reader who cannot tell a wiring check from a real measurement has been
  // handed the wrong confidence. The wording differs because what is scripted
  // differs: here it is whatever the CASE decided to fake.
  announceEvalMode(
    mode === "live"
      ? `eval: ${agent.name} — LIVE workflow run (${reason}). Its steps really call out.`
      : `eval: ${agent.name} — SCRIPTED workflow run (${reason}). Each case fakes its own providers.`,
  );
  const env = options?.env ?? stubbedEnv(agent, mode);
  // LIVE means the steps really call out, and the voice is one of them: without
  // this a live suite faked the audio whether it meant to or not, because no
  // real synthesizer was exported to pass. A suite's own `speech` wins, and a
  // case's `installStubSpeech` publishes over this one for that case.
  const speech = appOptions.speech ?? (mode === "live" ? liveSpeech : undefined);
  // LIVE waits a retry's backoff out, because a real provider's `Retry-After`
  // is only ridden out by waiting; SCRIPTED records it, because a scripted
  // failure proves nothing more by being slow. A suite's own choice wins.
  const retryDelays = appOptions.retryDelays ?? (mode === "live" ? "wait" : "record");

  // The same two settings the session door reads, for the same reason: a
  // workflow suite is at least as noisy as a session one — its steps really
  // call out — and it was covered by neither, so a `--repeat` printed a spread
  // for most of the tier and ran these once.
  const repeat = evalRepeat();
  const spread = new SuiteSpread(agent.name);

  describe(agent.name, () => {
    let declared = 0;
    let skipped = 0;
    const filteredOut: string[] = [];
    const evalTest: EvalWorkflowTest = (name, body, caseOptions) => {
      declared += 1;
      const wrongMode = mode === "stub" && caseOptions?.live === true;
      const filtered = !(wrongMode || evalOnlySelects(name));
      if (wrongMode) skipped += 1;
      if (filtered) filteredOut.push(name);
      const run = wrongMode || filtered ? test.skip : test;
      // A fresh app per REPEAT, closed in a `finally`: the engine publishes
      // process-global slots, so two live at once would share them.
      const once = async () => {
        stubProcessEnv(agent, mode);
        const app = openEvalWorkflows({ ...appOptions, speech, retryDelays, agent, env });
        // The steps after the app, which publishes a step fetch only when
        // handed one; drained, then closed, in `withCaseSteps`' one order.
        await withCaseSteps(
          stepsOptions,
          app,
          (steps) => body({ app, mode, steps }),
          () => app.close(),
        );
      };
      run(name, () => runRepeats(once, name, repeat, spread));
    };
    define(evalTest);
    // The same two lines `describeEval` owes, for the same reason and with the
    // same wording: how many of the suite's cases this mode will actually run,
    // and a hard failure when the answer is none. A workflow suite has the
    // sharper version of that hazard — every case being `{ live: true }` is more
    // tempting here, since a scripted run needs the case to install a fake per
    // provider a step reaches — so a keyless CI job going green and empty is
    // easier to arrive at by degrees. A filter that matched nothing only WARNS;
    // `closeEvalSuite` carries why.
    closeEvalSuite(agent.name, mode, declared, skipped, filteredOut);
    spread.report();
  });
}

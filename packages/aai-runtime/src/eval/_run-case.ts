// Copyright 2026 the AAI authors. MIT license.
/**
 * One `describeEval` case, stood up and torn down: the scripted models, the
 * workflow engine, the network, and the session over all of them.
 *
 * Split out of `describe.ts` at the 500-line source cap, on the seam the file
 * already had — `describe.ts` DECLARES a suite (its mode, its coverage line,
 * its spread), this RUNS one case of it. The teardown is the reason it is
 * worth reading as one unit: every piece it opens owns a PROCESS-GLOBAL
 * registration or a live runtime, and the `finally` is the only thing that
 * gives them back.
 *
 * @module
 */

import type { AgentDef } from "@alexkroman1/aai";
import type { StepFetch } from "@alexkroman1/aai/host-internal";
import type { StubGenerateScript } from "@alexkroman1/aai/testing";
import { omitUndefined } from "@alexkroman1/aai/utils";
import type { WorkflowClient } from "@alexkroman1/aai/workflow-api";
import pTimeout from "p-timeout";
import { createGenerateFn, GenerateSchemaMismatchError, type HostGenerateFn } from "../generate.ts";
import { announceRefusedByDefault, type EvalMode } from "./_announce.ts";
import { refuseStepsBeside, withCaseSteps } from "./_case-steps.ts";
import { hasWorkflows } from "./_declared-tools.ts";
import { type EvalNetworkSource, type SuiteNetwork, stepFetchOver } from "./_network-install.ts";
import { noteTranscript } from "./_spread.ts";
import { isRoutedGenerateScript, routedGenerate } from "./_stub-generate.ts";
import { stubbedEnv, stubProcessEnv } from "./_stubbed-env.ts";
import { withEvalSuite } from "./_suite-frame.ts";
import type { DescribeEvalOptions, EvalCaseOptions, EvalTestContext } from "./describe.ts";
import { openEvalSessionWithSeams } from "./session.ts";
import { installStubLlm, type StubScript } from "./stub-llm.ts";
import { transcriptOf } from "./transcript.ts";
import { type EvalWorkflows, openEvalWorkflows } from "./workflows.ts";

/** What a stub-mode model says when a case scripts nothing. */
const DEFAULT_STUB_REPLY = "This is a scripted reply from the eval stub model.";

/** What one case needs to stand itself up. */
export type CaseRun = {
  readonly agent: AgentDef;
  readonly mode: EvalMode;
  /** The suite's options, `workflows` as `describeEval` takes it: a client or a factory. */
  readonly options:
    | (Omit<DescribeEvalOptions, "workflows" | "network"> & {
        readonly workflows?: WorkflowClient | (() => WorkflowClient) | undefined;
        /** Resolved by `suiteNetworkSource`: never `"real"` by here. */
        readonly network?: EvalNetworkSource | undefined;
      })
    | undefined;
  readonly caseOptions: EvalCaseOptions | undefined;
  readonly body: (ctx: EvalTestContext) => Promise<void>;
  readonly net: SuiteNetwork;
  /**
   * Which `AAI_EVAL_REPEAT` repeat this is, from 0. Every repeat after the
   * first loads no client history written before it started: a repeat runs as
   * the same client, and over a durable backend it otherwise opened on the
   * previous repeat's whole conversation — "I've already got that saved", no
   * tool call, a case that fails only because it ran twice.
   */
  readonly repeat?: number;
  /**
   * The case's name, set only when the suite's network is the harness's
   * fail-closed DEFAULT (`suiteNetworkSource`): what a refusal is announced
   * against, so a scripted run says which case's tool reached for which host.
   */
  readonly defaultNetworkCase?: string | undefined;
};

/**
 * Open everything one case needs, run its body, and close in reverse.
 *
 * Its own function rather than an arrow inside `describeEval`, because the four
 * things a case may need — a scripted turn model, a scripted `ctx.generate`, a
 * workflow engine, the session over all three — put that arrow past Biome's
 * complexity ceiling. The teardown is the reason it is worth reading as one
 * unit: every one of those four owns a PROCESS-GLOBAL registration or a live
 * runtime, and the `finally` is the only thing that gives them back.
 */
export async function runCase(run: CaseRun): Promise<void> {
  const { agent, mode, options, caseOptions, body } = run;
  // The option conflicts FIRST, so either throws before anything is installed:
  // everything below this line is a process-global registration or a live
  // runtime that only the `finally` gives back, and a throw ahead of it leaks
  // them into the next case. The network is also per case AND per repeat, so
  // no repeat reads another's requests.
  assertStepsAlone(run);
  assertSettleRuns(run);
  // Taken FIRST, so what this repeat's own `beforeSession` seeds is above it.
  const historySince = repeatHistoryFloor(run.repeat);
  const net = caseNetwork(run);
  // Before anything else is installed, so a throw has only the network to
  // give back; after the network, so a seed's requests are this case's.
  if (caseOptions?.beforeSession !== undefined) {
    try {
      await caseOptions.beforeSession({ network: net?.network });
    } catch (err) {
      run.net.end();
      throw err;
    }
  }
  // A declared credential nobody has, as a placeholder in the PROCESS env: what
  // a tool calling a step helper outside a run reads. See `stubProcessEnv`.
  stubProcessEnv(agent, mode);
  const stub =
    mode === "stub" ? installStubLlm(caseOptions?.stubReply ?? DEFAULT_STUB_REPLY) : undefined;
  // Its own kind, so its own cursor: see `EvalCaseOptions.stubGenerate`. The
  // ROUTED form registers nothing — it answers by system prompt, no model.
  const generate = mode === "stub" ? stubGenerateFn(caseOptions?.stubGenerate) : undefined;
  // Opened BEFORE the session, because the session is handed its client.
  const { engine: workflows, client: workflowClient } = caseWorkflows(run, net?.stepFetch);
  // The suite's identity comes OUT of the spread, so a case's `null` can
  // clear it: spreading it in and then overriding could only ever replace.
  // `workflows` too: a factory is not a client, and `caseWorkflows` built it.
  const {
    clientId,
    phone,
    location,
    timeZone,
    call,
    workflows: _suiteWorkflows,
    // Not a session option: what `evalSimulation` reads off the suite frame.
    simulation,
    ...suite
  } = options ?? {};
  const session = await openEvalSessionWithSeams({
    ...suite,
    agent,
    ...omitUndefined({
      // Absent, `openEvalSession` defaults it to what `aai eval` declared.
      env: suite.env,
      // The case's identity over the suite's, field by field: a case naming
      // only a `call` still runs as the suite's client.
      clientId: caseOrSuite(caseOptions?.clientId, clientId),
      phone: caseOrSuite(caseOptions?.phone, phone),
      location: caseOrSuite(caseOptions?.location, location),
      timeZone: caseOrSuite(caseOptions?.timeZone, timeZone),
      call: caseOrSuite(caseOptions?.call, call),
      workflows: workflowClient,
      // What the builtins take — the network, when the suite or the case
      // DECLARED one. Under the harness's default network they keep their own
      // fetch, which resolves to the same network through the published
      // builtin fetch but behind the SSRF screen's name check — so a scripted
      // case about the screen is still refused BY the screen.
      fetch: isDefaultNetwork(run) ? undefined : net?.fetch,
      // The scripted `ctx.generate`, which the runtime would otherwise build
      // from the agent's own descriptor — a second instance of the TURN's
      // model, walking that script from the start.
      historySince,
      generate: generate?.fn,
    }),
    ...(stub === undefined
      ? {}
      : { llm: stub.llm, providerEnv: { ...options?.providerEnv, ...stub.env } }),
  });
  // The steps are installed AFTER the engine (which publishes a step fetch
  // only when handed one) and the session, and before the body: the first
  // tool call may start a run whose steps dial. The drain runs FIRST at the
  // end, while the routes are still published, and the closes run whether or
  // not it did — see `withCaseSteps`.
  let bodyFailed = false;
  await withCaseSteps(
    run.options?.steps,
    workflows,
    async (steps) => {
      try {
        // Inside the suite's frame, so `evalSimulation({ mode, target })` in
        // the body finds the agent, the suite's env and model, and `simulation`.
        await withEvalSuite(
          {
            agent,
            env: options?.env,
            llm: options?.llm,
            providerEnv: options?.providerEnv,
            simulation,
          },
          () => body({ session, mode, workflows, workflowClient, network: net?.network, steps }),
        );
      } catch (err) {
        bodyFailed = true;
        // Taken NOW, before the close below adds its own events: this is the
        // try the `AAI_EVAL_REPEAT` summary prints under an UNSTABLE case.
        noteTranscript(err, transcriptOf(session, net?.network));
        throw err;
      }
    },
    async () => {
      await session.close();
      // After the close, so the runs `onSessionEnd` starts are waited for too.
      // In a `try` so the engine and the stubs are given back whatever it did.
      try {
        const settle = run.options?.settleRuns;
        if (settle) await settleCaseRuns(workflows, bodyFailed, settle);
      } finally {
        await closeCase();
      }
    },
  );

  async function closeCase(): Promise<void> {
    await workflows?.close();
    stub?.release();
    generate?.release();
    // Before `end`, so a refusal the close itself set off is counted too.
    if (isDefaultNetwork(run) && net !== undefined) {
      announceRefusedByDefault(run.defaultNetworkCase ?? "", net.network.refused());
    }
    // Last: a hook the close set off may still be reaching for the network,
    // and is refused into this case's log rather than let out.
    run.net.end();
  }
}

/** Is this case on the harness's fail-closed default, not a network anyone declared? */
function isDefaultNetwork(run: CaseRun): boolean {
  return run.defaultNetworkCase !== undefined && run.caseOptions?.network === undefined;
}

/**
 * `settleRuns`: wait for every run the case started before its engine closes.
 *
 * When the BODY already failed, a settle that fails too is swallowed, the rule
 * `drainCaseSteps` follows: the body's error is the finding, and a run that
 * then times out is a consequence of it.
 */
async function settleCaseRuns(
  workflows: EvalWorkflows | undefined,
  bodyFailed: boolean,
  settle: true | { readonly timeoutMs: number },
): Promise<void> {
  if (workflows === undefined) return;
  const settling = settleWithin(workflows, settle === true ? undefined : settle.timeoutMs);
  if (bodyFailed) {
    await settling.catch(() => undefined);
    return;
  }
  await settling;
}

/**
 * `settleAll`, bounded as a WHOLE by `timeoutMs` when there is one. Past it,
 * the failure names every run still in flight — workflow and run id — which is
 * what a stuck case needs said, rather than the test runner's own timeout.
 */
async function settleWithin(
  workflows: EvalWorkflows,
  timeoutMs: number | undefined,
): Promise<void> {
  if (timeoutMs === undefined) {
    await workflows.settleAll();
    return;
  }
  const deadline = new Error(`settleRuns: deadline of ${timeoutMs}ms passed`);
  try {
    // `settleAll()` keeps each run's OWN bound (`workflowOptions.timeoutMs`):
    // this deadline caps the whole wait and never stretches a shorter one.
    await pTimeout(workflows.settleAll(), { milliseconds: timeoutMs, message: deadline });
  } catch (err) {
    // Only OUR deadline is rewritten, matched by identity: a run's own bound is
    // a p-timeout `TimeoutError` too, and its message is already the finding.
    if (err !== deadline) throw err;
    // A run settles exactly when its `elapsedMs` is written; see `_workflow-drain.ts`.
    const runs = await workflows.runs().catch(() => undefined);
    const stuck = (runs ?? []).filter((r) => r.elapsedMs === undefined);
    if (stuck.length === 0) throw err;
    const each = stuck.map((r) => `${r.workflow} ${r.runId} (${r.status})`).join(", ");
    throw new Error(
      `describeEval settleRuns: ${stuck.length} workflow run(s) still in flight after ` +
        `${timeoutMs}ms: ${each}`,
      { cause: err },
    );
  }
}

/**
 * @throws When `settleRuns.timeoutMs` is not a positive finite number — checked
 *   at the top of `runCase`, before any install, so the typo fails the case up
 *   front rather than after its body ran.
 */
function assertSettleRuns(run: CaseRun): void {
  const settle = run.options?.settleRuns;
  if (typeof settle !== "object") return;
  if (!(Number.isFinite(settle.timeoutMs) && settle.timeoutMs > 0)) {
    throw new Error(
      "describeEval: `settleRuns.timeoutMs` must be a positive number of milliseconds, " +
        `got ${String(settle.timeoutMs)}`,
    );
  }
}

/**
 * @throws When `steps` was passed beside a `network` or a
 *   `workflowOptions.stepFetch`: each would answer a step's requests, and
 *   which one won would be an accident of install order. Checked at the top
 *   of `runCase`, before any install, for the reason given there.
 */
function assertStepsAlone(run: CaseRun): void {
  if (run.options?.steps === undefined) return;
  if (
    run.options.network !== undefined ||
    (run.caseOptions?.network !== undefined && run.caseOptions.network !== "real") ||
    run.options.workflowOptions?.stepFetch !== undefined
  ) {
    refuseStepsBeside("describeEval", ["`network`", "`workflowOptions.stepFetch`"]);
  }
}

/**
 * The case's workflow client, and the eval engine behind it when there is one.
 *
 * The suite's own client wins — built fresh per case and per repeat when it is
 * a factory, so a recording client's starts never carry into the next run —
 * and a caller who passed one owns it. Otherwise an agent that declares
 * workflows gets an engine opened for the case, and its `client`.
 */
function caseWorkflows(
  run: CaseRun,
  stepFetch: StepFetch | undefined,
): { engine: EvalWorkflows | undefined; client: WorkflowClient | undefined } {
  const { agent, mode, options } = run;
  const source = options?.workflows;
  const supplied = typeof source === "function" ? source() : source;
  if (supplied !== undefined || !hasWorkflows(agent))
    return { engine: undefined, client: supplied };
  const engine = openEvalWorkflows({
    agent,
    // The same env `describeWorkflowEval` gives a workflow app: in stub mode a
    // declared key nobody has is a placeholder, so a step's `requireStepEnv`
    // reaches the scripted provider instead of throwing over a credential the
    // case was never going to use.
    // `aai eval`'s declared env goes OVER it: the placeholders stand in only
    // for what the project has no value for.
    env: options?.env ?? stubbedEnv(agent, mode),
    ...(options?.workflowOptions ?? {}),
    // The engine publishes this and unpublishes the slot on close; handed the
    // network's, a step's HTTP is routed or refused like a tool's.
    ...omitUndefined({ stepFetch }),
  });
  return { engine, client: engine.client };
}

/**
 * The floor under the client history a repeat loads: none for the first, this
 * moment for every later one — see {@link CaseRun.repeat}.
 */
function repeatHistoryFloor(repeat: number | undefined): number | undefined {
  return repeat !== undefined && repeat > 0 ? Date.now() : undefined;
}

/**
 * One identity field for a case: `null` is "none", absent is the suite's.
 */
function caseOrSuite<T>(own: T | null | undefined, suite: T | undefined): T | undefined {
  if (own === null) return undefined;
  return own ?? suite;
}

/**
 * The case's network, aimed at by the suite's dispatcher — or `undefined`
 * when neither the case nor the suite passed one, or the case wrote
 * `network: "real"` (the dispatcher then passes its requests through).
 *
 * @throws When a `fetch` or a `workflowOptions.stepFetch` was passed beside a
 *   network: each would answer the requests the network is there to answer,
 *   and which one won would be an accident of spread order.
 * @throws When a case wrote `network: "real"` in a suite that DECLARED a
 *   network: its `ctx.network` is typed as that network, never `undefined`.
 */
function caseNetwork(run: CaseRun) {
  const own = run.caseOptions?.network;
  if (own === "real") {
    if (run.options?.network !== undefined && run.defaultNetworkCase === undefined) {
      throw new Error(
        "describeEval: a case's `network: \"real\"` steps around the harness's DEFAULT " +
          "network only. This suite declared its own, and its cases' `ctx.network` is typed " +
          'as that network — put the case in a suite of its own, with `network: "real"` there.',
      );
    }
    run.net.beginReal();
    return;
  }
  const source = own ?? run.options?.network;
  if (source === undefined) return;
  if (run.options?.fetch !== undefined || run.options?.workflowOptions?.stepFetch !== undefined) {
    throw new Error(
      "describeEval: `network` replaces `fetch` and `workflowOptions.stepFetch` — it answers " +
        "the builtins and a step's HTTP too. Pass one or the other, not both.",
    );
  }
  const { network, fetch } = run.net.begin(source);
  return { network, fetch, stepFetch: stepFetchOver(fetch) };
}

/**
 * The scripted `ctx.generate` for a stub-mode case, and what gives it back.
 *
 * Positional: a stub LLM kind of its own (its own cursor), driven through the
 * real `createGenerateFn`. Routed (`{ reply }` / `{ routes }`): the testing
 * package's router, keyed by system prompt, registering nothing. Both are put
 * behind {@link checkedGenerate}, so a schema rejection names the script.
 */
function stubGenerateFn(
  script: StubScript | StubGenerateScript | undefined,
): { fn: HostGenerateFn; release(): void } | undefined {
  if (script === undefined) return undefined;
  if (isRoutedGenerateScript(script)) {
    return { fn: checkedGenerate(routedGenerate(script)), release: () => undefined };
  }
  const llm = installStubLlm(script);
  return {
    fn: checkedGenerate(createGenerateFn({ llm: llm.llm, env: llm.env })),
    release: llm.release,
  };
}

/**
 * Re-attribute a schema rejection from THE MODEL to THE SCRIPT.
 *
 * `ctx.generate({ schema })` used to hand back whatever parsed, typed as
 * whatever the schema said — a script of `{"issues":"not-an-array"}` against
 * `z.object({ issues: z.array(z.string()) })` resolved, and a case asserting on
 * `issues.length` read `13`. This wrapper caught that, and its own doc said the
 * real fix belonged in `ctx.generate`. It now lives there
 * ({@link GenerateSchemaMismatchError}), so the checking half of this is gone.
 *
 * What is left is the half only the harness can do. `createGenerateFn`'s message
 * blames "the model", which is right in production and wrong here: an eval's
 * model is a script the case author wrote, against a schema the tool declares
 * one file away, so the actionable sentence names the script rather than the
 * agent. A live model's invalid output is a finding about the model; a SCRIPT's
 * is a finding about the script — which is why this is only ever put on
 * `stubGenerate`.
 *
 * It no longer quotes the script back: the throw now happens inside `generate`,
 * so there is no answer to read `text` off. The issues themselves ride along in
 * the cause's message, which is the part that says what to change.
 */
function checkedGenerate(generate: HostGenerateFn): HostGenerateFn {
  return async (options, callOptions) => {
    try {
      return await generate(options, callOptions);
    } catch (cause) {
      if (!(cause instanceof GenerateSchemaMismatchError)) throw cause;
      throw new Error(
        `stubGenerate answered something the call's own schema rejects. ${cause.message} — ` +
          "write the script as the JSON the model would have returned, matching the schema " +
          "the tool declares, or the case is measuring the script rather than the agent.",
        { cause },
      );
    }
  };
}

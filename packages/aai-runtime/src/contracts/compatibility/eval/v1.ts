// Copyright 2025 the AAI authors. MIT license.
/**
 * Frozen authoring example: `aai-runtime:eval` epoch 1.
 *
 * An eval file as it was written against epoch 1: a `describeEval` suite on a
 * stateful fake network whose cases pass their own network and a
 * `beforeSession` seed, `settleRuns: true`, a text and a workflow suite, the
 * three openers, the credential gates, and the runtime's own stubs. It must
 * keep compiling against current source for as long as epoch 1 is advertised
 * as supported. Every body is inside a function nothing calls: this file is
 * type-checked, never run.
 *
 * What epoch 2 moved, and why this file still compiles:
 *
 * - `EvalCaseOptions` is generic over the suite's network STATE
 *   (`EvalCaseOptions<State = unknown>`), and a networked suite's `test` takes
 *   `EvalCaseOptions<State>` where it took `Omit<EvalCaseOptions, "network">`
 *   plus a `network` of the suite's type. For a network built by
 *   `evalNetwork`, those are the same options: `networkedSuite` below passes a
 *   case network and reads it in `beforeSession` exactly as before.
 * - `DescribeEvalOptions.settleRuns` widened to `boolean | { timeoutMs }`; the
 *   `true` an epoch-1 suite passes is still a member.
 * - `evalAgentEnv` was added.
 */

import { agent, tool, workflow } from "@alexkroman1/aai";
import { withTools } from "@alexkroman1/aai/manifest";
import { expect } from "vitest";
import { z } from "zod";
import {
  createStubSttOpener,
  createStubTtsOpener,
  createVmRunCode,
  DEFAULT_RUN_TIMEOUT_MS,
  type DescribeEvalOptions,
  type DescribeTextEvalOptions,
  describeEval,
  describeTextEval,
  describeWorkflowEval,
  type EvalCaseOptions,
  type EvalCredentials,
  type EvalEmitted,
  type EvalMode,
  type EvalRunOptions,
  type EvalSession,
  type EvalSessionOptions,
  type EvalSleep,
  type EvalTest,
  type EvalTestContext,
  type EvalTextAgent,
  type EvalTextAgentOptions,
  type EvalTextTest,
  type EvalTextTestContext,
  type EvalWorkflowCaseOptions,
  type EvalWorkflowRun,
  type EvalWorkflows,
  type EvalWorkflowsOptions,
  type EvalWorkflowTest,
  type EvalWorkflowTestContext,
  evalCredentials,
  evalNetwork,
  evalTextCredentials,
  evalWorkflowCredentials,
  installStubLlm,
  installStubSpeechProviders,
  openEvalSession,
  openEvalTextAgent,
  openEvalWorkflows,
  resolveEvalMode,
  resolveWorkflowEvalMode,
  STUB_LLM_API_KEY_ENV,
  STUB_SPEECH_API_KEY_ENV,
  type StubLlm,
  type StubScript,
  type StubSpeechProviders,
  type StubStep,
  type StubSttSession,
  type StubTtsSession,
  type VmRunCodeOptions,
} from "../../../eval-vitest-barrel.ts";

// --- The agent under evaluation ---------------------------------------------

type Order = { status: string };

const recap = workflow({
  description: "Write the recap",
  input: z.object({ orderId: z.string() }),
  run: async (input: { orderId: string }) => ({ recap: `order ${input.orderId}` }),
});

const lookUp = tool({
  description: "Look up an order.",
  inputSchema: z.object({ orderId: z.string() }),
  execute: async ({ orderId }) => {
    const response = await fetch(`https://crm.example/orders/${orderId}`);
    return (await response.json()) as Order;
  },
});

const desk = withTools(agent({ name: "Order Desk", workflows: { recap } }), { look_up: lookUp });
const chat = agent({ name: "Order Chat", mode: "text" });

/** A network whose routes share an orders table. */
const orders = () =>
  evalNetwork({
    state: () => ({ orders: new Map<string, Order>() }),
    routes: { "crm.example": (_request, _info, state) => [...state.orders.values()] },
  });

// --- A networked voice suite --------------------------------------------------

export function networkedSuite(): void {
  const script: StubScript = [{ tool: "look_up", args: { orderId: "W1" } }, "It shipped."];
  const step: StubStep = { text: "It shipped." };
  const plain: EvalCaseOptions = { stubReply: [step], live: false, clientId: "kitchen" };
  const options: DescribeEvalOptions = { settleRuns: true, timeZone: "America/Chicago" };
  describeEval(
    desk,
    (test) => {
      test(
        "looks the order up",
        async ({ session, mode, network }: EvalTestContext & { network: unknown }) => {
          const turn = await session.say("where is order W1?");
          const m: EvalMode = mode;
          expect(m === "stub" ? turn.toolCalls : network).toBeDefined();
        },
        {
          stubReply: script,
          network: orders,
          beforeSession: async ({ network }) => {
            if (network !== undefined) await fetch("https://crm.example/orders/W1");
          },
        },
      );
    },
    { ...options, network: orders },
  );
  describeEval(desk, (test: EvalTest) => {
    test("a plain case", async ({ session }) => void (await session.say("hi")), plain);
  });
}

// --- Text and workflow suites -----------------------------------------------

export function textSuite(): void {
  const options: DescribeTextEvalOptions = {};
  describeTextEval(
    chat,
    (test: EvalTextTest) => {
      test("answers", async ({ agent: textAgent }: EvalTextTestContext) => {
        const turn = await textAgent.send("hi");
        expect(turn.text).toBeTypeOf("string");
      });
    },
    options,
  );
}

export function workflowSuite(): void {
  const caseOptions: EvalWorkflowCaseOptions = {};
  describeWorkflowEval(desk, (test: EvalWorkflowTest) => {
    test(
      "writes the recap",
      async ({ app }: EvalWorkflowTestContext) => {
        const runOptions: EvalRunOptions = { timeoutMs: 1000 };
        const run: EvalWorkflowRun = await app.run(recap, { orderId: "W1" }, runOptions);
        const emitted: readonly EvalEmitted[] = run.emitted;
        const slept: readonly EvalSleep[] = run.slept;
        expect([emitted, slept, run.completed]).toBeDefined();
      },
      caseOptions,
    );
  });
}

// --- The openers, the gates, and the stubs -----------------------------------

export async function openers(): Promise<void> {
  const ready: EvalCredentials = evalCredentials(desk);
  const textReady: EvalCredentials = evalTextCredentials(chat);
  const workflowReady: EvalCredentials = evalWorkflowCredentials(desk);
  const { mode } = resolveEvalMode(desk);
  const { mode: workflowMode } = resolveWorkflowEvalMode(desk);
  const verdicts: readonly unknown[] = [ready, textReady, workflowReady, mode, workflowMode];

  const stub: StubLlm = installStubLlm(["Hello."]);
  const speech: StubSpeechProviders = installStubSpeechProviders();
  const sessionOptions: EvalSessionOptions = { agent: desk, llm: stub.llm, providerEnv: stub.env };
  const session: EvalSession = await openEvalSession(sessionOptions);
  await session.close();

  const textOptions: EvalTextAgentOptions = { agent: chat, env: {} };
  const textAgent: EvalTextAgent = await openEvalTextAgent(textOptions);
  await textAgent.close();

  const workflowOptions: EvalWorkflowsOptions = { agent: desk, timeoutMs: DEFAULT_RUN_TIMEOUT_MS };
  const app: EvalWorkflows = openEvalWorkflows(workflowOptions);
  await app.settleAll();
  await app.close();

  const stt: (sampleRate: number) => StubSttSession | Promise<StubSttSession> = () => {
    throw new Error("unused");
  };
  const tts: (sampleRate: number) => StubTtsSession | Promise<StubTtsSession> = () => {
    throw new Error("unused");
  };
  const vm: VmRunCodeOptions = {};
  const stubKeys: readonly string[] = [STUB_LLM_API_KEY_ENV, STUB_SPEECH_API_KEY_ENV];
  const unused: readonly unknown[] = [
    createStubSttOpener,
    createStubTtsOpener,
    createVmRunCode(vm),
    stt,
    tts,
    stubKeys,
    verdicts,
  ];
  void unused;
  speech.release();
  stub.release();
}

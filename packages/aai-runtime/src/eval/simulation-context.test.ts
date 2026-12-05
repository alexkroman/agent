// Copyright 2026 the AAI authors. MIT license.
/**
 * Which model `simulate()` and `judge()` run on, per mode.
 *
 * The target is a fake with a scripted `say()`, because the question here is
 * only the MODEL decision — `simulate.test.ts` drives a real session.
 */

import { agent } from "@alexkroman1/aai";
import { describe, expect, test } from "vitest";
import { createFakeLanguageModel } from "../_fake-llm.ts";
import { registerLlmKind } from "../providers/resolve.ts";
import { withEvalSuite } from "./_suite-frame.ts";
import type { EvalTurn } from "./session.ts";
import { evalSimulation } from "./simulation-context.ts";
import { installStubLlm, STUB_LLM_API_KEY_ENV } from "./stub-llm.ts";

function fakeTarget(reply: string) {
  const heard: string[] = [];
  return {
    heard,
    target: {
      said: () => ["Hello, desk here."],
      say: async (text: string): Promise<EvalTurn> => {
        heard.push(text);
        return { text: reply, events: [], toolCalls: [], completed: true, errors: [] };
      },
    },
  };
}

const caller = { persona: "a regular", goal: "say hi" };
const def = agent({ name: "Desk" });

describe("evalSimulation", () => {
  test("stub mode: the default scripted caller says one line and hangs up", async () => {
    const { heard, target } = fakeTarget("Hi there.");
    const ctx = evalSimulation({ agent: def, mode: "stub", target });
    const call = await ctx.simulate(caller);
    expect(heard).toHaveLength(1);
    expect(call.endedBy).toBe("caller");
    expect(call.endReason).toBe("the scripted caller finished");
  });

  test("stub mode: stubJudge decides the rulings, and the verdict says it was scripted", async () => {
    const { target } = fakeTarget("Hi.");
    const ctx = evalSimulation({ agent: def, mode: "stub", target, stubJudge: [false] });
    const verdict = await ctx.judge("Agent: hi", ["It greeted.", "It was brief."]);
    expect(verdict.scripted).toBe(true);
    // The first ruling was scripted false; the missing second one passes.
    expect(verdict.criteria.map((c) => c.pass)).toEqual([false, true]);
  });

  test("judge takes the case's session itself, as it takes a call or turns", async () => {
    const { target } = fakeTarget("Hi.");
    const ctx = evalSimulation({ agent: def, mode: "stub", target });
    const session = { events: () => [] };
    const verdict = await ctx.judge(session, ["Only 9 PM was offered."]);
    expect(verdict.scripted).toBe(true);
    expect(verdict.pass).toBe(true);
  });

  test("live mode: callerLlm and judgeLlm are the models used, not the agent's", async () => {
    const callerStub = installStubLlm(["Hello!", { tool: "end_call", args: { reason: "bye" } }]);
    const judgeStub = installStubLlm(
      JSON.stringify({ criteria: [{ index: 1, pass: true, reason: "ok" }], summary: "fine" }),
    );
    const { heard, target } = fakeTarget("Hi.");
    try {
      const ctx = evalSimulation({
        agent: def,
        mode: "live",
        target,
        callerLlm: callerStub.llm,
        judgeLlm: judgeStub.llm,
        providerEnv: { ...callerStub.env, ...judgeStub.env },
      });
      const call = await ctx.simulate(caller, { maxTurns: 5 });
      expect(heard).toEqual(["Hello!"]);
      expect(call.endReason).toBe("bye");
      const verdict = await ctx.judge(call, ["It answered."]);
      expect(verdict.pass).toBe(true);
      // A live verdict is never labelled scripted, whatever model produced it.
      expect(verdict.scripted).toBe(false);
    } finally {
      callerStub.release();
      judgeStub.release();
    }
  });
});

/** A scripted judge that keeps each request, so a spec can read its budget. */
function recordingJudge(kind: string) {
  const model = createFakeLanguageModel({
    script: [
      {
        type: "text",
        text: JSON.stringify({ criteria: [{ index: 1, pass: true, reason: "ok" }], summary: "" }),
      },
    ],
    repeatLast: true,
  });
  const release = registerLlmKind(kind, {
    envVar: STUB_LLM_API_KEY_ENV,
    label: "Suite judge spec",
    create: () => model,
  });
  return { llm: { kind, options: { model: kind } }, calls: model.calls, release };
}

describe("evalSimulation inside a running suite", () => {
  test("outside a suite, a call with no agent throws naming the fix", () => {
    const { target } = fakeTarget("Hi.");
    expect(() => evalSimulation({ mode: "stub", target })).toThrow(/pass `agent`/);
  });

  test("the agent comes from the suite, so `{ mode, target }` is a whole call", async () => {
    const { heard, target } = fakeTarget("Hi there.");
    const call = await withEvalSuite({ agent: def }, async () => {
      const ctx = evalSimulation({ mode: "stub", target });
      return await ctx.simulate(caller);
    });
    expect(heard).toHaveLength(1);
    expect(call.endedBy).toBe("caller");
  });

  test("live: the suite's judgeLlm, callerLlm, judge budget and providerEnv are the defaults", async () => {
    const callerStub = installStubLlm(["Hello!", { tool: "end_call", args: { reason: "bye" } }]);
    const judge = recordingJudge("aai-eval-suite-judge-spec");
    const { heard, target } = fakeTarget("Hi.");
    try {
      const verdict = await withEvalSuite(
        {
          agent: def,
          providerEnv: { ...callerStub.env, [STUB_LLM_API_KEY_ENV]: "spec" },
          simulation: { callerLlm: callerStub.llm, judgeLlm: judge.llm, judgeMaxOutputTokens: 321 },
        },
        async () => {
          const ctx = evalSimulation({ mode: "live", target });
          const call = await ctx.simulate(caller, { maxTurns: 5 });
          return await ctx.judge(call, ["It answered."]);
        },
      );
      expect(heard).toEqual(["Hello!"]);
      expect(verdict.pass).toBe(true);
      expect(judge.calls.map((c) => c.maxOutputTokens)).toEqual([321]);
    } finally {
      callerStub.release();
      judge.release();
    }
  });

  test("live: what the call passes wins over the suite's defaults", async () => {
    const suiteJudge = recordingJudge("aai-eval-suite-judge-loser");
    const ownJudge = recordingJudge("aai-eval-own-judge-winner");
    const { target } = fakeTarget("Hi.");
    try {
      await withEvalSuite(
        {
          agent: def,
          providerEnv: { [STUB_LLM_API_KEY_ENV]: "spec" },
          simulation: { judgeLlm: suiteJudge.llm, judgeMaxOutputTokens: 321 },
        },
        async () => {
          const ctx = evalSimulation({
            mode: "live",
            target,
            judgeLlm: ownJudge.llm,
            judgeMaxOutputTokens: 654,
          });
          await ctx.judge("Agent: hi", ["It greeted."]);
        },
      );
      expect(suiteJudge.calls).toHaveLength(0);
      expect(ownJudge.calls.map((c) => c.maxOutputTokens)).toEqual([654]);
    } finally {
      suiteJudge.release();
      ownJudge.release();
    }
  });
});

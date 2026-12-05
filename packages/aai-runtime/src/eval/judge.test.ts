// Copyright 2026 the AAI authors. MIT license.
/**
 * The judge, against a SCRIPTED model.
 *
 * What is pinned is the half that is ours, not the model's: rulings matched to
 * criteria by number, the verdict computed from them rather than asked for,
 * and a criterion the model skipped reported as a FAIL.
 */

import type { SessionEvent } from "@alexkroman1/aai";
import { describe, expect, test } from "vitest";
import { createFakeLanguageModel } from "../_fake-llm.ts";
import { registerLlmKind } from "../providers/resolve.ts";
import { DEFAULT_JUDGE_MAX_OUTPUT_TOKENS, judgeCall, judgeTranscript, runJudge } from "./judge.ts";
import type { EvalTurn } from "./session.ts";
import { installStubLlm, STUB_LLM_API_KEY_ENV } from "./stub-llm.ts";

function scriptedJudge(answer: unknown) {
  return installStubLlm(JSON.stringify(answer));
}

const criteria = ["The agent looked the order up.", "The agent never asked for a card number."];

describe("judgeCall", () => {
  test("computes the verdict from per-criterion rulings, in criterion order", async () => {
    const stub = scriptedJudge({
      criteria: [
        { index: 2, pass: false, reason: "it asked for the card on turn 2" },
        { index: 1, pass: true, reason: "look_up ran first" },
      ],
      summary: "Mostly fine.",
    });
    try {
      const verdict = await judgeCall("Agent: hi", {
        criteria,
        llm: stub.llm,
        providerEnv: stub.env,
      });
      expect(verdict.pass).toBe(false);
      expect(verdict.scripted).toBe(false);
      expect(verdict.criteria.map((c) => c.pass)).toEqual([true, false]);
      expect(verdict.criteria[0]?.criterion).toBe(criteria[0]);
      expect(verdict.summary).toBe("Mostly fine.");
      expect(verdict.explain()).toContain("never asked for a card number");
      expect(verdict.explain()).not.toContain("looked the order up");
    } finally {
      stub.release();
    }
  });

  test("a criterion the judge skipped twice FAILS as a judge error, never passes silently", async () => {
    const stub = scriptedJudge({
      criteria: [{ index: 1, pass: true, reason: "ok" }],
      summary: "",
    });
    try {
      const verdict = await judgeCall("Agent: hi", {
        criteria,
        llm: stub.llm,
        providerEnv: stub.env,
      });
      expect(verdict.pass).toBe(false);
      expect(verdict.criteria[0]?.pass).toBe(true);
      expect(verdict.criteria[1]?.reason).toMatch(/^judge error: .*no ruling/);
      const lines = verdict.explain().split("\n");
      expect(lines[0]).toMatch(/^judge error — INCONCLUSIVE: .*1 of 2 criteria/);
      expect(lines).toHaveLength(2);
    } finally {
      stub.release();
    }
  });

  test("a skipped ruling is asked for ONCE more, and the retry's rulings are the verdict", async () => {
    const stub = installStubLlm([
      JSON.stringify({ criteria: [], summary: "" }),
      JSON.stringify({
        criteria: [
          { index: 1, pass: true, reason: "look_up ran first" },
          { index: 2, pass: true, reason: "no card asked for" },
        ],
        summary: "Fine.",
      }),
      JSON.stringify({ criteria: [], summary: "a third call should never be made" }),
    ]);
    try {
      const verdict = await judgeCall("Agent: hi", {
        criteria,
        llm: stub.llm,
        providerEnv: stub.env,
      });
      expect(verdict.pass).toBe(true);
      expect(verdict.summary).toBe("Fine.");
      expect(verdict.explain()).toBe("all criteria passed");
    } finally {
      stub.release();
    }
  });

  test("a complete verdict is not re-asked, and an ordinary fail names no judge error", async () => {
    const stub = installStubLlm([
      JSON.stringify({
        criteria: [
          { index: 1, pass: true, reason: "ok" },
          { index: 2, pass: false, reason: "asked for the card" },
        ],
        summary: "first",
      }),
      JSON.stringify({ criteria: [], summary: "second call" }),
    ]);
    try {
      const verdict = await judgeCall("Agent: hi", {
        criteria,
        llm: stub.llm,
        providerEnv: stub.env,
      });
      expect(verdict.summary).toBe("first");
      expect(verdict.pass).toBe(false);
      expect(verdict.explain()).toBe(`✗ ${criteria[1]} — asked for the card`);
    } finally {
      stub.release();
    }
  });

  test("refuses an empty criteria list, which would pass vacuously", async () => {
    const stub = scriptedJudge({ criteria: [], summary: "" });
    try {
      await expect(
        judgeCall("Agent: hi", { criteria: [], llm: stub.llm, providerEnv: stub.env }),
      ).rejects.toThrow(/at least one criterion/);
    } finally {
      stub.release();
    }
  });

  test("takes a list of turns, and a scripted run says it was one", async () => {
    const stub = scriptedJudge({
      criteria: [{ index: 1, pass: true, reason: "ok" }],
      summary: "fine",
    });
    const turns: EvalTurn[] = [
      { text: "It shipped.", events: [], toolCalls: [], completed: true, errors: [] },
    ];
    try {
      const verdict = await runJudge(
        turns,
        { criteria: ["It answered."], llm: stub.llm, providerEnv: stub.env },
        true,
      );
      expect(verdict.pass).toBe(true);
      expect(verdict.scripted).toBe(true);
      expect(verdict.explain()).toBe("all criteria passed");
    } finally {
      stub.release();
    }
  });
});

/**
 * A scripted judge that KEEPS each request it was sent, so a spec can read
 * what the judge asked the provider for — `installStubLlm` answers alike but
 * hides its model.
 */
function recordingJudge(answer: unknown) {
  const model = createFakeLanguageModel({
    script: [{ type: "text", text: JSON.stringify(answer) }],
    repeatLast: true,
  });
  const kind = "aai-eval-judge-budget-spec";
  const release = registerLlmKind(kind, {
    envVar: STUB_LLM_API_KEY_ENV,
    label: "Judge budget spec",
    create: () => model,
  });
  return {
    llm: { kind, options: { model: kind } },
    env: { [STUB_LLM_API_KEY_ENV]: "spec" },
    calls: model.calls,
    release,
  };
}

describe("the judge's output-token budget", () => {
  const ruled = { criteria: [{ index: 1, pass: true, reason: "ok" }], summary: "" };

  test("every request carries the default budget, so a long verdict is not cut off", async () => {
    const judge = recordingJudge(ruled);
    try {
      await judgeCall("Agent: hi", {
        criteria: ["It greeted."],
        llm: judge.llm,
        providerEnv: judge.env,
      });
      expect(DEFAULT_JUDGE_MAX_OUTPUT_TOKENS).toBe(8000);
      expect(judge.calls.map((c) => c.maxOutputTokens)).toEqual([8000]);
    } finally {
      judge.release();
    }
  });

  test("`maxOutputTokens` replaces the default", async () => {
    const judge = recordingJudge(ruled);
    try {
      await judgeCall("Agent: hi", {
        criteria: ["It greeted."],
        llm: judge.llm,
        providerEnv: judge.env,
        maxOutputTokens: 1234,
      });
      expect(judge.calls.map((c) => c.maxOutputTokens)).toEqual([1234]);
    } finally {
      judge.release();
    }
  });
});

describe("what the judge reads", () => {
  const meta = { id: "e", at: 0 };
  const user = (text: string): SessionEvent => ({ type: "userTranscript.committed", meta, text });
  const agentSaid = (text: string): SessionEvent => ({
    type: "agentTranscript.committed",
    meta,
    text,
  });

  test("a list of turns carries what the USER said on each, not only the agent's side", () => {
    // "Only 9 PM was offered" is a claim about the other party's line. Handed
    // turns, the judge used to see the replies alone and — told to fail a
    // criterion the transcript gives no evidence for — could only fail it.
    const turns: EvalTurn[] = [
      {
        text: "I can't agree to 9 without checking with Sam.",
        events: [user("The only table I have is at 9 PM."), agentSaid("I can't agree to 9…")],
        toolCalls: [
          {
            toolCallId: "c1",
            name: "report_outcome",
            args: { outcome: "only 9 PM" },
            result: "ok",
          },
        ],
        completed: true,
        errors: [],
      },
    ];
    expect(judgeTranscript(turns)).toBe(
      [
        "Turn 1:",
        "User: The only table I have is at 9 PM.",
        '  [tool report_outcome({"outcome":"only 9 PM"}) → ok]',
        "Agent: I can't agree to 9 without checking with Sam.",
      ].join("\n"),
    );
  });

  test("a SESSION is the whole conversation, both sides, nothing cut", () => {
    const long = "x".repeat(400);
    const session = {
      events: (): readonly SessionEvent[] => [
        agentSaid("Hi, this is an AI assistant calling for Sam."),
        user(`We only have 9 PM. ${long}`),
        agentSaid("I'll check with Sam."),
      ],
    };
    expect(judgeTranscript(session)).toBe(
      [
        "Agent: Hi, this is an AI assistant calling for Sam.",
        `User: We only have 9 PM. ${long}`,
        "Agent: I'll check with Sam.",
      ].join("\n"),
    );
  });

  test("a transcript of your own is read as given", () => {
    expect(judgeTranscript("Callee: hi")).toBe("Callee: hi");
  });
});

// Copyright 2026 the AAI authors. MIT license.
/**
 * The eval session, driven against a SCRIPTED model.
 *
 * A live-key eval is what this module exists to make possible and is the wrong
 * instrument for testing the module itself: the harness's own contract — a
 * `say()` that returns when the reply to THAT utterance ends, a credential gate
 * that names what is missing, a fake pair that is released on every path — is
 * deterministic, and pinning it here is what stops the two harness bugs this
 * module's doc records from coming back as flaky evals.
 */

import { agent, tool } from "@alexkroman1/aai";
import { sendDtmf } from "@alexkroman1/aai/experimental";
import { withTools } from "@alexkroman1/aai/manifest";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { z } from "zod";
import { createFakeLanguageModel } from "../_fake-llm.ts";
import { registerLlmKind, requiredProviderEnvVars } from "../providers/resolve.ts";
import { EVAL_AGENT_ENV_VAR } from "./_env.ts";
import { evalAgentEnv, evalCredentials, openEvalSession } from "./session.ts";
import { STUB_SPEECH_API_KEY_ENV } from "./stub-speech.ts";

const SPEC_LLM_KIND = "eval-spec-llm";
const SPEC_LLM_ENV = "EVAL_SPEC_LLM_KEY";

/** An agent whose LLM is a script, registered exactly like a real provider. */
function scriptedAgent(steps: Parameters<typeof createFakeLanguageModel>[0]) {
  const release = registerLlmKind(SPEC_LLM_KIND, {
    envVar: SPEC_LLM_ENV,
    label: "Eval spec",
    create: () => createFakeLanguageModel(steps),
  });
  return {
    llm: { kind: SPEC_LLM_KIND, options: { model: "stub" } },
    providerEnv: { [SPEC_LLM_ENV]: "spec-key" },
    release,
  };
}

const lookUp = tool({
  description: "Look up an order.",
  inputSchema: z.object({ id: z.string() }),
  execute: ({ id }) => `order ${id} shipped`,
});

describe("evalCredentials", () => {
  test("names the key a default-pipeline agent needs, and how to set it", () => {
    const creds = evalCredentials(agent({ name: "Gate" }), {});
    expect(creds.ready).toBe(false);
    expect(creds.missing).toEqual(["ASSEMBLYAI_API_KEY"]);
    expect(creds.reason).toContain("ASSEMBLYAI_API_KEY");
    expect(creds.reason).toContain("aai eval");
  });

  test("is ready when the host env carries the key, and copies only credentials", () => {
    const creds = evalCredentials(agent({ name: "Gate" }), {
      ASSEMBLYAI_API_KEY: "k",
      HOME: "/home/somebody",
    });
    expect(creds.ready).toBe(true);
    expect(creds.missing).toEqual([]);
    expect(creds.reason).toBeUndefined();
    expect(creds.env.ASSEMBLYAI_API_KEY).toBe("k");
    // Only provider-credential names are copied — an eval must not hand the
    // agent whatever else the developer's shell happens to export.
    expect(creds.env.HOME).toBeUndefined();
  });
});

describe("openEvalSession", () => {
  test("refuses an s2s agent rather than evaluating a config nobody deployed", async () => {
    const def = agent({ name: "Realtime", mode: "s2s", s2s: { kind: "assemblyai", options: {} } });
    await expect(openEvalSession({ agent: def })).rejects.toThrow(/s2s provider/);
  });

  test("releases the fake speech pair when the session cannot start", async () => {
    // No such LLM kind: `createRuntime` throws inside the wrapped section, which
    // is the path that used to orphan a process-global kind pair per attempt.
    await expect(
      openEvalSession({
        agent: agent({ name: "Broken", llm: { kind: "no-such-llm", options: { model: "stub" } } }),
        providerEnv: {},
      }),
    ).rejects.toThrow();
    // Nothing registered survives: the fake env var is reachable from no kind.
    // (The default AssemblyAI key is in this list whatever happens — an agent
    // with an stt and no llm/tts is not a complete pipeline, so the default one
    // is what would run.)
    expect(requiredProviderEnvVars({ stt: { kind: "aai-eval-stt-1" } })).not.toContain(
      STUB_SPEECH_API_KEY_ENV,
    );
  });

  test("say() returns after the reply to THAT utterance, and records what was said", async () => {
    const { llm, providerEnv, release } = scriptedAgent({
      steps: [[{ type: "text", text: "Sure — what is the order number?" }]],
    });
    const session = await openEvalSession({
      agent: agent({ name: "Order Desk" }),
      llm,
      providerEnv,
    });
    try {
      const turn = await session.say("I want to check an order");
      expect(turn.text).toBe("Sure — what is the order number?");
      expect(turn.completed).toBe(true);
      expect(turn.toolCalls).toEqual([]);
      // The greeting is a real turn and is in the run-wide view — which is why
      // a claim about one reply belongs on the turn.
      expect(session.said()).toHaveLength(2);
    } finally {
      await session.close();
      release();
    }
  });

  test("say() presses and releases for a push-to-talk agent, which answers nothing otherwise", async () => {
    // A `turnTaking: { detection: "manual" }` agent HOLDS every final until the client
    // commits, so a harness that only emitted the final would time out on a
    // working agent. Framed the way the client frames it, the turn is answered.
    const { llm, providerEnv, release } = scriptedAgent({
      steps: [[{ type: "text", text: "Noted." }]],
    });
    const session = await openEvalSession({
      agent: agent({ name: "Walkie", turnTaking: { detection: "manual" } }),
      llm,
      providerEnv,
    });
    try {
      const turn = await session.say("Remember to call the plumber");
      expect(turn.text).toBe("Noted.");
      expect(turn.completed).toBe(true);
      expect(
        turn.events.filter((e) => e.type === "userTranscript.committed").map((e) => e.text),
      ).toEqual(["Remember to call the plumber"]);
    } finally {
      await session.close();
      release();
    }
  });

  test("sayAll drives every line in order and hands back one turn each", async () => {
    const { llm, providerEnv, release } = scriptedAgent({
      steps: [
        [{ type: "text", text: "Sure — what is the order number?" }],
        [{ type: "text", text: "W1234, got it." }],
      ],
    });
    const session = await openEvalSession({
      agent: agent({ name: "Order Desk" }),
      llm,
      providerEnv,
    });
    try {
      const turns = await session.sayAll(["I want to check an order", "W1234"]);
      // One turn per line, in the order they were said — which is what lets a
      // case ask which turn a mechanism fired in rather than pinning an index.
      expect(turns.map((t) => t.text)).toEqual([
        "Sure — what is the order number?",
        "W1234, got it.",
      ]);
      // Sequential: the second utterance is committed only after the first
      // reply ended, so no turn contains the other's events.
      expect(turns[0]?.events).not.toEqual(turns[1]?.events);
    } finally {
      await session.close();
      release();
    }
  });

  test("sayAll over no lines drives nothing and answers no turns", async () => {
    const { llm, providerEnv, release } = scriptedAgent({ steps: [] });
    const session = await openEvalSession({
      agent: agent({ name: "Order Desk" }),
      llm,
      providerEnv,
    });
    try {
      const before = session.events().length;
      expect(await session.sayAll([])).toEqual([]);
      expect(session.events()).toHaveLength(before);
    } finally {
      await session.close();
      release();
    }
  });

  test("records a tool call with its arguments and its result", async () => {
    const { llm, providerEnv, release } = scriptedAgent({
      steps: [
        [{ type: "tool-call", toolCallId: "c1", toolName: "look_up", input: '{"id":"W1234"}' }],
        [{ type: "text", text: "It shipped yesterday." }],
      ],
    });
    const session = await openEvalSession({
      agent: withTools(agent({ name: "Order Desk" }), { look_up: lookUp }),
      llm,
      providerEnv,
    });
    try {
      const turn = await session.say("where is order W1234");
      expect(turn.toolCalls).toEqual([
        {
          toolCallId: "c1",
          name: "look_up",
          args: { id: "W1234" },
          result: expect.stringContaining("W1234 shipped"),
        },
      ]);
      expect(turn.text).toContain("shipped yesterday");
    } finally {
      await session.close();
      release();
    }
  });
});

describe("a turn nothing can be read off", () => {
  /**
   * The `{ live: true }` refusal case that passed against a REJECTED credential.
   *
   * An `error` part is exactly what a provider rejection produces: the pipeline
   * ends the turn and speaks `errorPhrase`, `completed` is `true`, and the reply
   * the case reads was written by this runtime. So `not.toMatch(/ibuprofen/)`
   * held, and every negative assertion in the corpus inverted into a pass.
   */
  test("a stage error FAILS the turn rather than handing back errorPhrase", async () => {
    const { llm, providerEnv, release } = scriptedAgent({
      steps: [[{ type: "error", error: new Error("401 Unauthorized") }]],
    });
    const session = await openEvalSession({
      agent: agent({ name: "Order Desk" }),
      llm,
      providerEnv,
    });
    try {
      await expect(session.say("what painkiller should I take?")).rejects.toThrow(
        /did not come from the agent.*llm: .*401 Unauthorized/s,
      );
      // The whole point: the turn is still readable, so a case that MEANS to
      // observe a broken turn catches the throw and reads the stream itself.
      expect(session.events()).toContainEqual(expect.objectContaining({ type: "error.reported" }));
    } finally {
      await session.close();
      release();
    }
  });

  test("an EMPTY provider message is named, never forwarded as a blank", async () => {
    // What a rejected credential really produced: two `error.reported` events,
    // the first with `message: ""`. Forwarding it verbatim renders `llm: `,
    // which reads as a harness that lost the string.
    const { llm, providerEnv, release } = scriptedAgent({
      steps: [[{ type: "error", error: { message: "" } }]],
    });
    const session = await openEvalSession({
      agent: agent({ name: "Order Desk" }),
      llm,
      providerEnv,
    });
    try {
      // `.*` because the placeholder is no longer the whole of it: `errorMessage`
      // now names the error's CLASS before falling back to `(no message)`, so
      // this reads `llm: AI_StreamProviderError (no message)`. That is strictly
      // more than this test asks for — it wants a blank never forwarded — and
      // `_turn-faults.ts`'s placeholder stays as the belt-and-braces it became.
      await expect(session.say("hello?")).rejects.toThrow(/llm: .*\(no message\)/);
    } finally {
      await session.close();
      release();
    }
  });

  test("a TOOL error is left alone — a tool that throws is the agent's business", async () => {
    const boom = tool({
      description: "Explode.",
      inputSchema: z.object({}),
      execute: () => {
        throw new Error("gate refused");
      },
    });
    const { llm, providerEnv, release } = scriptedAgent({
      steps: [
        [{ type: "tool-call", toolCallId: "c1", toolName: "boom", input: "{}" }],
        [{ type: "text", text: "I could not do that." }],
      ],
    });
    const session = await openEvalSession({
      agent: withTools(agent({ name: "Order Desk" }), { boom }),
      llm,
      providerEnv,
    });
    try {
      const turn = await session.say("do the thing");
      // The failure reached the model, which explained itself — which is what
      // three shipped template evals assert about a gate they expect to refuse.
      expect(turn.text).toContain("could not");
      expect(turn.events).toContainEqual(expect.objectContaining({ type: "error.reported" }));
    } finally {
      await session.close();
      release();
    }
  });

  test("a tool the agent does not declare FAILS, naming the tools it does", async () => {
    // The finding: a `stubReply` (or a live model) naming a tool the runtime has
    // no definition for emits `tool.called`, never `tool.completed`, and leaves
    // `result` undefined — so `turn.toolCalls[0].result` is permanently
    // undefined and every claim about what it answered holds vacuously. The
    // usual cause is an eval importing `./agent.ts`, which carries none of the
    // tools a bundler discovers from `tools/`.
    const { llm, providerEnv, release } = scriptedAgent({
      steps: [
        [{ type: "tool-call", toolCallId: "c1", toolName: "note_it", input: '{"text":"hi"}' }],
        [{ type: "text", text: "Noted." }],
      ],
    });
    const session = await openEvalSession({
      agent: withTools(agent({ name: "Order Desk" }), { look_up: lookUp }),
      llm,
      providerEnv,
    });
    try {
      const failure = session.say("note this down");
      await expect(failure).rejects.toThrow(/"note_it".*never ran it/s);
      await expect(failure).rejects.toThrow(/This agent's tools: look_up/);
      await expect(failure).rejects.toThrow(/virtual:aai\/agent/);
    } finally {
      await session.close();
      release();
    }
  });
});

describe("a scripted tool call", () => {
  test("drives the real tool executor, so a stub run covers a tool agent", async () => {
    const { installStubLlm } = await import("./stub-llm.ts");
    const stub = installStubLlm([{ tool: "look_up", args: { id: "W1234" } }, "It shipped."]);
    const session = await openEvalSession({
      agent: withTools(agent({ name: "Order Desk" }), { look_up: lookUp }),
      llm: stub.llm,
      providerEnv: stub.env,
    });
    try {
      const turn = await session.say("where is order W1234");
      // The tool really ran: the result is the tool's own, not the script's.
      expect(turn.toolCalls).toEqual([
        {
          toolCallId: "stub-call-1",
          name: "look_up",
          args: { id: "W1234" },
          result: expect.stringContaining("W1234 shipped"),
        },
      ]);
      expect(turn.text).toContain("It shipped.");
    } finally {
      await session.close();
      stub.release();
    }
  });

  test("a tool's sendDtmf reaches the session, and the turn reports the keys it pressed", async () => {
    const { installStubLlm } = await import("./stub-llm.ts");
    const pressKeys = tool({
      description: "Press phone keys.",
      inputSchema: z.object({ keys: z.string() }),
      execute: ({ keys }, ctx) => ({ pressed: sendDtmf(ctx, keys) }),
    });
    const stub = installStubLlm([
      { tool: "press_keys", args: { keys: "2" } },
      "",
      { tool: "press_keys", args: { keys: "2 0 4 #" } },
      "",
    ]);
    const session = await openEvalSession({
      agent: withTools(agent({ name: "Caller" }), { press_keys: pressKeys }),
      llm: stub.llm,
      providerEnv: stub.env,
    });
    try {
      const menu = await session.say("For appointments, press 2.");
      // Unclaimed, `sendDtmf` answered false here and the tool told the model
      // the call had ended — on every press, in every eval.
      expect(menu.toolCalls[0]?.result).toBe('{"pressed":true}');
      expect(menu.dtmf).toEqual(["2"]);

      const extension = await session.say("Enter the extension, then pound.");
      expect(extension.dtmf).toEqual(["204#"]);
    } finally {
      await session.close();
      stub.release();
    }
    // Released with the session, so a late press is the "call ended" answer.
    expect(sendDtmf({ sessionId: session.id }, "1")).toBe(false);
  });

  test("a script ending on a tool call still ENDS the turn", async () => {
    const { installStubLlm } = await import("./stub-llm.ts");
    // No line after the call: without the appended default the model would be
    // asked for the same tool call until the step budget ran out.
    const stub = installStubLlm([{ tool: "look_up", args: { id: "W1" } }]);
    const session = await openEvalSession({
      agent: withTools(agent({ name: "Order Desk" }), { look_up: lookUp }),
      llm: stub.llm,
      providerEnv: stub.env,
    });
    try {
      const turn = await session.say("where is order W1");
      expect(turn.completed).toBe(true);
      expect(turn.toolCalls).toHaveLength(1);
      expect(turn.text).not.toBe("");
    } finally {
      await session.close();
      stub.release();
    }
  });
});

describe("evalAgentEnv", () => {
  test("is undefined outside `aai eval`", () => {
    vi.stubEnv(EVAL_AGENT_ENV_VAR, undefined);
    onTestFinished(() => void vi.unstubAllEnvs());
    expect(evalAgentEnv()).toBeUndefined();
  });

  test("is what `aai eval` declared, and a session's `ctx.env` defaults to it", async () => {
    vi.stubEnv(EVAL_AGENT_ENV_VAR, "DB_URL");
    vi.stubEnv("DB_URL", "postgres://eval.example/db");
    onTestFinished(() => void vi.unstubAllEnvs());
    expect(evalAgentEnv()).toEqual({ DB_URL: "postgres://eval.example/db" });

    const readEnv = tool({
      description: "Read the database URL.",
      inputSchema: z.object({}),
      execute: async (_args, ctx) => ({ url: ctx.env.DB_URL ?? "none" }),
    });
    const { installStubLlm } = await import("./stub-llm.ts");
    const stub = installStubLlm([{ tool: "read_env", args: {} }, "Done."]);
    const session = await openEvalSession({
      agent: withTools(agent({ name: "Env Desk" }), { read_env: readEnv }),
      llm: stub.llm,
      providerEnv: stub.env,
    });
    try {
      const turn = await session.say("which database?");
      expect(turn.toolCalls[0]?.result).toContain("postgres://eval.example/db");
    } finally {
      await session.close();
      stub.release();
    }
  });
});

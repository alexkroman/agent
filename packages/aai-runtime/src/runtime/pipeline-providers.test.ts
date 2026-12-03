// Copyright 2026 the AAI authors. MIT license.
/**
 * The runtime's pipeline-provider resolver: eager for a voice agent (an unknown
 * kind fails at creation; a key is checked per session, at open), deferred for
 * a workflow app, memoized either way —
 * `null`, an S2S agent's answer, included.
 */

import type { LlmProvider } from "@alexkroman1/aai/llm";
import { fallback } from "@alexkroman1/aai/stt";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, onTestFinished, test } from "vitest";
import {
  createFakeLanguageModel,
  createFakeSttProvider,
  createFakeTtsProvider,
  registerFakeProviders,
} from "../_pipeline-test-fakes.ts";
import { registerLlmKind } from "../providers/resolve.ts";
import { createPipelineProviderResolver } from "./pipeline-providers.ts";

function fakes() {
  return registerFakeProviders({
    stt: createFakeSttProvider(),
    tts: createFakeTtsProvider(),
    llm: createFakeLanguageModel({ script: [] }),
  });
}

describe("createPipelineProviderResolver", () => {
  test("a pipeline agent's providers resolve once, and every call answers the same", () => {
    const registered = fakes();
    const resolve = createPipelineProviderResolver({
      agent: {},
      effectiveProviders: { mode: "pipeline", ...registered },
      providerEnv: registered.env,
    });
    const first = resolve();
    expect(first?.stt.envVar).toBe("FAKE_STT_API_KEY");
    expect(first?.tts.envVar).toBe("FAKE_TTS_API_KEY");
    expect(resolve()).toBe(first);
  });

  test("carries the LLM descriptor's declared context window to the transport", () => {
    // What makes `llm({ contextWindow })` reach the context budget: without
    // this, a declared window is an inert knob.
    const registered = fakes();
    const { llm } = registered;
    if (!llm) throw new Error("the fakes register an llm");
    const declared = { kind: llm.kind, options: { ...llm.options, contextWindow: 131_072 } };
    const resolve = createPipelineProviderResolver({
      agent: {},
      effectiveProviders: { mode: "pipeline", ...registered, llm: declared },
      providerEnv: registered.env,
    });
    expect(resolve()?.llmContextWindow).toBe(131_072);
  });

  test("a missing key does not fail creation: the LLM, like STT and TTS, is keyed at open", () => {
    // What lets one runtime serve sessions on different keys: nothing at
    // resolution reads a key, so an env without one still resolves.
    const registered = fakes();
    const resolved = createPipelineProviderResolver({
      agent: {},
      effectiveProviders: { mode: "pipeline", ...registered },
      providerEnv: {},
    })();
    expect(resolved?.llm.envVar).toBe("FAKE_LLM_API_KEY");
    expect(() => resolved?.llm.opener.open({ apiKey: "" })).toThrow(
      /missing API key\. Set FAKE_LLM_API_KEY/,
    );
  });

  test("one LLM opener opens a model on each key it is given", () => {
    const registered = fakes();
    const keys: string[] = [];
    const model = createFakeLanguageModel({ script: [] });
    const unregister = registerLlmKind("keyed-fake", {
      envVar: "KEYED_FAKE_API_KEY",
      label: "Keyed fake",
      create: (apiKey) => {
        keys.push(apiKey);
        return model;
      },
    });
    onTestFinished(unregister);
    const resolved = createPipelineProviderResolver({
      agent: {},
      effectiveProviders: {
        mode: "pipeline",
        ...registered,
        llm: { kind: "keyed-fake", options: { model: "m" } },
      },
      providerEnv: {},
    })();
    resolved?.llm.opener.open({ apiKey: "key-a" });
    resolved?.llm.opener.open({ apiKey: "key-b" });
    expect(keys).toEqual(["key-a", "key-b"]);
  });

  test("a session's own env resolves its own stages: a fallback's members key from IT", () => {
    // A `fallback([...])` keys each member from the env it was RESOLVED with, so a
    // session on its client's keys must not reuse the runtime's resolution — its
    // second member would open on the operator's key.
    const registered = fakes();
    const keys: string[] = [];
    const model = new MockLanguageModelV4();
    for (const [kind, envVar] of [
      ["keyed-a", "KEYED_A_API_KEY"],
      ["keyed-b", "KEYED_B_API_KEY"],
    ] as const) {
      const unregister = registerLlmKind(kind, {
        envVar,
        label: kind,
        create: (apiKey) => {
          keys.push(apiKey);
          return model;
        },
      });
      onTestFinished(unregister);
    }
    const keyedA: LlmProvider = { kind: "keyed-a", options: { model: "m" } };
    const keyedB: LlmProvider = { kind: "keyed-b", options: { model: "m" } };
    const house = { ...registered.env, KEYED_A_API_KEY: "house-a", KEYED_B_API_KEY: "house-b" };
    const resolve = createPipelineProviderResolver({
      agent: {},
      effectiveProviders: {
        mode: "pipeline",
        ...registered,
        llm: fallback([keyedA, keyedB]),
      },
      providerEnv: house,
    });
    const alice = { ...registered.env, KEYED_A_API_KEY: "alice-a", KEYED_B_API_KEY: "alice-b" };
    const own = resolve(alice);
    // One resolution per session env object; the runtime's own is untouched.
    expect(resolve(alice)).toBe(own);
    expect(resolve(house)).toBe(resolve());
    expect(own).not.toBe(resolve());
    own?.llm.opener.open({ apiKey: "alice-a" });
    expect(keys).toEqual(["alice-a", "alice-b"]);
  });

  test("a workflow app defers the resolution until something asks", () => {
    const registered = fakes();
    // An unknown kind is what resolution still refuses, so it shows WHEN.
    const resolve = createPipelineProviderResolver({
      agent: { mode: "workflow-app" },
      effectiveProviders: {
        mode: "pipeline",
        ...registered,
        llm: { kind: "not-registered", options: { model: "m" } },
      },
      providerEnv: {},
    });
    expect(resolve).toThrow(/not-registered/);
  });

  test("an S2S agent, or a pipeline missing a stage, resolves to null", () => {
    const registered = fakes();
    const s2s = createPipelineProviderResolver({
      agent: {},
      effectiveProviders: { mode: "s2s", ...registered },
      providerEnv: registered.env,
    });
    expect(s2s()).toBeNull();
    const partial = createPipelineProviderResolver({
      agent: {},
      effectiveProviders: { mode: "pipeline", ...registered, tts: undefined },
      providerEnv: registered.env,
    });
    expect(partial()).toBeNull();
  });
});

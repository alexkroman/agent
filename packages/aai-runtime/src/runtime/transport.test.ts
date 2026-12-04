// Copyright 2026 the AAI authors. MIT license.
// Transport-selection specs: what each mode's sessionConfig actually carries.
// The wire shape of those fields lives in s2s.test.ts.

import type { AgentDef } from "@alexkroman1/aai";
import { ASSEMBLYAI_LLM_DEFAULT_MODEL, llm } from "@alexkroman1/aai/llm";
import { toAgentConfig } from "@alexkroman1/aai/manifest";
import { assemblyAIS2s } from "@alexkroman1/aai/s2s";
import { assemblyAIStt } from "@alexkroman1/aai/stt";
import { assemblyAITts } from "@alexkroman1/aai/tts";
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, test, vi } from "vitest";
import { makeAgent } from "../_agent-test-utils.ts";
import { makeLogger, silentLogger } from "../_logger-test-utils.ts";
import {
  createFailingProvider,
  createFakeLanguageModel,
  createFakeSttProvider,
  createFakeTtsProvider,
  FAKE_STT_API_KEY_ENV,
  FAKE_TTS_API_KEY_ENV,
} from "../_pipeline-test-fakes.ts";
import { makeClientSink } from "../_session-test-utils.ts";
import { fallbackLanguageModel } from "../providers/_fallback-llm.ts";
import { createFallbackSttOpener } from "../providers/fallback.ts";
import { DEFAULT_S2S_CONFIG } from "../s2s-config.ts";
import { PIPELINE_CAPABILITIES } from "../transports/capabilities.ts";
import * as pipelineTransport from "../transports/pipeline/index.ts";
import { _internals } from "../transports/s2s-transport.ts";
import type { Transport, TransportCallbacks } from "../transports/types.ts";
import { createTransportFactory, type TransportFactoryDeps } from "./transport.ts";

/**
 * A resolved LLM opener over a scripted model, recording each key it is opened
 * with — the LLM's `ResolvedOpener`, as the STT and TTS fixtures are.
 */
function fakeLlm(keys: string[] = []) {
  const model = createFakeLanguageModel({ script: [] });
  return {
    envVar: "FAKE_LLM_API_KEY",
    opener: {
      name: "fake",
      open: ({ apiKey }: { apiKey: string }) => {
        keys.push(apiKey);
        return model;
      },
    },
  };
}

/**
 * The factory's dependencies, TYPED.
 *
 * Every call site used to hand `createTransportFactory` an object literal
 * closed with `as never` — thirteen of them across this file — because two
 * required keys (`createWebSocket`, `createOpenaiRealtimeWebSocket`) were
 * absent. `as never` is assignable to every parameter position and, like
 * `as unknown as`, stops reporting the moment a field is ADDED or renamed: the
 * exact dropped-field class the specs below exist to catch, on the very builder
 * under test. One builder instead, so the checker sees the real shape.
 */
function transportDeps(overrides: Partial<TransportFactoryDeps> = {}): TransportFactoryDeps {
  const agent: AgentDef = overrides.agent ?? makeAgent();
  return {
    agent,
    // The REAL mapping, not the AgentDef standing in for it: `agentConfig` is
    // what the pipeline specs below read their forwarded fields out of.
    agentConfig: toAgentConfig(agent),
    toolSchemas: [],
    executeTool: vi.fn(),
    env: { ASSEMBLYAI_API_KEY: "k" },
    s2sConfig: DEFAULT_S2S_CONFIG,
    pipelineProviders: () => null,
    createWebSocket: undefined,
    createOpenaiRealtimeWebSocket: undefined,
    logger: silentLogger,
    ...overrides,
  };
}

/** One session's build arguments — `sessionOpts.client` is a real `ClientSink`. */
function buildArgs(): Parameters<ReturnType<typeof createTransportFactory>>[0] {
  return {
    sessionOpts: {
      id: "s1",
      agent: "a",
      client: makeClientSink(),
      greeting: { opening: () => undefined, line: () => undefined },
    },
    systemPrompt: "sp",
    callbacks: {} as TransportCallbacks,
  };
}

/** A `Transport` double for the pipeline builder's return. */
function fakeTransport(): Transport {
  return {
    capabilities: PIPELINE_CAPABILITIES,
    start: vi.fn(() => Promise.resolve()),
    stop: vi.fn(() => Promise.resolve()),
    sendUserAudio: vi.fn(),
    sendToolResult: vi.fn(),
    cancelReply: vi.fn(),
  };
}

async function buildS2sSessionConfig(agentOverrides: Record<string, unknown>) {
  const handle = {
    sendAudio: vi.fn(),
    sendToolResult: vi.fn(() => true),
    updateSession: vi.fn(),
    resumeSession: vi.fn(),
    close: vi.fn(),
  };
  vi.spyOn(_internals, "connectS2s").mockResolvedValue(handle);
  const agent = makeAgent({ mode: "s2s", s2s: assemblyAIS2s(), ...agentOverrides });
  const build = createTransportFactory(transportDeps({ agent }));
  const transport = build(buildArgs());
  // The connect is async — `updateSession` runs once it resolves, not at build.
  await transport.start();
  return handle;
}

/**
 * `sttPrompt` used to be read only by the pipeline branch, so an S2S agent that
 * set one got unbiased transcription and no warning — the dropped-field bug
 * class the SDK guide warns about. This asserts the forwarding at the exact
 * point it was missing.
 */
describe("createTransportFactory (S2S)", () => {
  test("forwards sttPrompt into the S2S session config", async () => {
    const handle = await buildS2sSessionConfig({ sttPrompt: "Expect spelled names." });
    expect(handle.updateSession).toHaveBeenCalledWith(
      expect.objectContaining({ sttPrompt: "Expect spelled names." }),
    );
  });

  test("warns when a dialog declares knobs this transport cannot apply", async () => {
    // The knob-by-knob check in `dialog-knobs.ts` runs before a transport
    // exists, so this is the only place that can say the other half: on S2S the
    // service assembles each request, and none of the three the pipeline honours
    // has a moment here to take effect.
    const logger = makeLogger();
    vi.spyOn(_internals, "connectS2s").mockResolvedValue({
      sendAudio: vi.fn(),
      sendToolResult: vi.fn(() => true),
      updateSession: vi.fn(),
      resumeSession: vi.fn(),
      close: vi.fn(),
    });
    const agent = makeAgent({ mode: "s2s", s2s: assemblyAIS2s() });
    const build = createTransportFactory(transportDeps({ agent, logger }));

    build({ ...buildArgs(), dialogTurn: () => ({ temperature: 0.3 }) });

    expect(logger.warn.mock.calls[0]?.[0]).toContain("AssemblyAI S2S transport applies none");
  });

  test("says nothing when no dialog declares one", async () => {
    const logger = makeLogger();
    vi.spyOn(_internals, "connectS2s").mockResolvedValue({
      sendAudio: vi.fn(),
      sendToolResult: vi.fn(() => true),
      updateSession: vi.fn(),
      resumeSession: vi.fn(),
      close: vi.fn(),
    });
    const build = createTransportFactory(
      transportDeps({ agent: makeAgent({ mode: "s2s", s2s: assemblyAIS2s() }), logger }),
    );

    build(buildArgs());

    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("omits sttPrompt entirely when the agent sets none", async () => {
    const handle = await buildS2sSessionConfig({});
    const sent = handle.updateSession.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty("sttPrompt");
  });

  // The descriptor took NO options until 2026-08-09, so voice/languages/keyterms
  // were unreachable in S2S while the pipeline had all three. These ride on
  // `s2s.options` rather than on top-level config fields, so the read is a
  // separate path from `sttPrompt` above and needs its own pin.
  test("forwards the descriptor's voice/languages/keyterms", async () => {
    const handle = await buildS2sSessionConfig({
      s2s: assemblyAIS2s({
        voice: "michael",
        languages: ["en"],
        keyterms: ["Acme Rewards"],
      }),
    });
    expect(handle.updateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        voice: "michael",
        languages: ["en"],
        keyterms: ["Acme Rewards"],
      }),
    );
  });

  test("omits each descriptor option the author did not set", async () => {
    const handle = await buildS2sSessionConfig({
      mode: "s2s",
      s2s: assemblyAIS2s({ voice: "michael" }),
    });
    const sent = handle.updateSession.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).toHaveProperty("voice", "michael");
    // An unset `languages` means "detect per turn" service-side — forwarding a
    // default would silently disable multilingual transcription for every agent.
    expect(sent).not.toHaveProperty("languages");
    expect(sent).not.toHaveProperty("keyterms");
  });

  test("drops a malformed descriptor option rather than putting it on the wire", async () => {
    // Descriptor options are `Record<string, unknown>` at the wire boundary, so
    // a stored config can carry anything. A non-string voice must read as
    // "unset" (service default) rather than becoming a rejected session.update
    // on a session that otherwise looks healthy.
    const handle = await buildS2sSessionConfig({
      s2s: {
        kind: "assemblyai",
        options: { voice: 42, languages: ["en", 7], keyterms: ["Acme Rewards"] },
      },
    });
    const sent = handle.updateSession.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent).not.toHaveProperty("voice");
    // A mixed-type array is rejected WHOLE — forwarding the string entries
    // would silently narrow the author's declared language set.
    expect(sent).not.toHaveProperty("languages");
    // The valid sibling still goes through, so this test cannot pass merely
    // because nothing was forwarded at all.
    expect(sent).toHaveProperty("keyterms", ["Acme Rewards"]);
  });
});

/**
 * The same dropped-field class on the pipeline branch: `errorPhrase` reached
 * the agent definition and this builder never read it, so an agent that set one
 * (including `""` to disable) silently got the default. Every pipeline-only
 * field needs an assertion at this exact seam.
 */
describe("createTransportFactory (pipeline)", () => {
  // [transport option, the agent fields that set it, the value it must arrive as]
  // — the GROUPS are the author's surface, the flat names the transport's.
  test.each<[string, Record<string, unknown>, unknown]>([
    ["preemptiveGeneration", { turnTaking: { preemptiveGeneration: true } }, true],
    ["errorPhrase", { errorPhrase: "" }, ""],
    ["resumeFalseInterruption", { interruption: { resumeFalseInterruption: false } }, false],
    ["minBargeInWords", { interruption: { minWords: 3 } }, 3],
    ["minBargeInWords", { interruption: "off" }, Number.POSITIVE_INFINITY],
    ["interruptionMinDurationMs", { interruption: { minDurationMs: 200 } }, 200],
    ["interruptionBackoffMs", { interruption: { backoffMs: 300 } }, 300],
    ["turnDetection", { turnTaking: { detection: "manual" } }, "manual"],
    ["startSpeakingFloorMs", { turnTaking: { startSpeakingFloorMs: 400 } }, 400],
    ["deadAirCoverMs", { silence: { deadAirCoverMs: 2500 } }, 2500],
    ["silenceTimeoutMs", { silence: { nudge: { afterMs: 8000 } } }, 8000],
    [
      "silencePrompt",
      { silence: { nudge: { afterMs: 8000, prompt: "Still there?" } } },
      "Still there?",
    ],
    [
      "userTurnLimit",
      { turnTaking: { userTurnLimit: { maxWords: 60, maxDurationMs: 20_000 } } },
      { maxWords: 60, maxDurationMs: 20_000 },
    ],
  ])("forwards %s into createPipelineTransport (%j)", async (field, fields, value) => {
    const build = vi
      .spyOn(pipelineTransport, "createPipelineTransport")
      .mockReturnValue(fakeTransport());
    const factory = createTransportFactory(
      transportDeps({
        // A genuinely PIPELINE agent. `makeAgent` injects an `s2s` descriptor
        // unless providers are declared, and `toAgentConfig` refuses these
        // three fields on an S2S agent — which the old `agentConfig: agent as
        // never` sailed straight past, mapping nothing at all.
        agent: makeAgent({
          stt: assemblyAIStt(),
          llm: llm({ provider: "assemblyai", model: ASSEMBLYAI_LLM_DEFAULT_MODEL }),
          tts: assemblyAITts(),
          ...fields,
        }),
        env: {
          ASSEMBLYAI_API_KEY: "k",
          [FAKE_STT_API_KEY_ENV]: "stt-key",
          [FAKE_TTS_API_KEY_ENV]: "tts-key",
        },
        // Real `ResolvedOpener`s. The literals here carried an `apiKey` the type
        // does not have and were MISSING the `envVar` it requires — invisible
        // for as long as the whole deps object went through `as never`.
        pipelineProviders: () => ({
          stt: { opener: createFakeSttProvider(), envVar: FAKE_STT_API_KEY_ENV },
          tts: { opener: createFakeTtsProvider(), envVar: FAKE_TTS_API_KEY_ENV },
          llm: fakeLlm(),
        }),
      }),
    );
    factory(buildArgs());
    expect(build).toHaveBeenCalledWith(expect.objectContaining({ [field]: value }));
  });

  test("opens the LLM per session, on the key its env names — as STT and TTS take theirs", () => {
    vi.spyOn(pipelineTransport, "createPipelineTransport").mockReturnValue(fakeTransport());
    const keys: string[] = [];
    const factory = createTransportFactory(
      transportDeps({
        agent: makeAgent({
          stt: assemblyAIStt(),
          llm: llm({ provider: "assemblyai", model: ASSEMBLYAI_LLM_DEFAULT_MODEL }),
          tts: assemblyAITts(),
        }),
        env: { FAKE_LLM_API_KEY: "llm-key" },
        pipelineProviders: () => ({
          stt: { opener: createFakeSttProvider(), envVar: FAKE_STT_API_KEY_ENV },
          tts: { opener: createFakeTtsProvider(), envVar: FAKE_TTS_API_KEY_ENV },
          llm: fakeLlm(keys),
        }),
      }),
    );
    factory(buildArgs());
    factory(buildArgs());
    expect(keys).toEqual(["llm-key", "llm-key"]);
  });

  test("a session's own provider env is what THAT session opens with", () => {
    const build = vi
      .spyOn(pipelineTransport, "createPipelineTransport")
      .mockReturnValue(fakeTransport());
    const keys: string[] = [];
    const factory = createTransportFactory(
      transportDeps({
        agent: makeAgent({
          stt: assemblyAIStt(),
          llm: llm({ provider: "assemblyai", model: ASSEMBLYAI_LLM_DEFAULT_MODEL }),
          tts: assemblyAITts(),
        }),
        env: { FAKE_LLM_API_KEY: "house", FAKE_STT_API_KEY: "house", FAKE_TTS_API_KEY: "house" },
        pipelineProviders: () => ({
          stt: { opener: createFakeSttProvider(), envVar: FAKE_STT_API_KEY_ENV },
          tts: { opener: createFakeTtsProvider(), envVar: FAKE_TTS_API_KEY_ENV },
          llm: fakeLlm(keys),
        }),
      }),
    );
    const mine = buildArgs();
    factory({
      ...mine,
      sessionOpts: {
        ...mine.sessionOpts,
        providerEnv: {
          FAKE_LLM_API_KEY: "alice",
          FAKE_STT_API_KEY: "alice-stt",
          FAKE_TTS_API_KEY: "house",
        },
      },
    });
    factory(buildArgs());
    expect(keys).toEqual(["alice", "house"]);
    expect(build.mock.calls.map(([o]) => o.providerKeys)).toEqual([
      { stt: "alice-stt", tts: "house" },
      { stt: "house", tts: "house" },
    ]);
  });

  test("a pipelineProviders thunk that throws reports ITS error, not 'no transport'", () => {
    // Why the dep is a thunk at all: `createRuntime` defers this resolution for
    // a `mode: "workflow-app"` agent, whose injected default providers must not be
    // dialled — and a static agent given a voice surface by an embedder
    // (`createServerForRuntime({ telephony: true })`) then resolves here. Passing a plain
    // `null` for that case would answer "no transport for session" and bury the
    // real cause.
    const factory = createTransportFactory(
      transportDeps({
        agent: makeAgent({ mode: "workflow-app" }),
        env: {},
        pipelineProviders: () => {
          throw new Error(
            "AssemblyAI LLM: missing API key. Set ASSEMBLYAI_API_KEY in the agent env.",
          );
        },
      }),
    );
    expect(() => factory(buildArgs())).toThrow(/missing API key/);
  });

  test("forwards a session's dialogTurn source, and omits it when there is none", () => {
    const build = vi
      .spyOn(pipelineTransport, "createPipelineTransport")
      .mockReturnValue(fakeTransport());
    const factory = createTransportFactory(
      transportDeps({
        agent: makeAgent({
          stt: assemblyAIStt(),
          llm: llm({ provider: "assemblyai", model: ASSEMBLYAI_LLM_DEFAULT_MODEL }),
          tts: assemblyAITts(),
        }),
        env: {
          ASSEMBLYAI_API_KEY: "k",
          [FAKE_STT_API_KEY_ENV]: "stt-key",
          [FAKE_TTS_API_KEY_ENV]: "tts-key",
        },
        pipelineProviders: () => ({
          stt: { opener: createFakeSttProvider(), envVar: FAKE_STT_API_KEY_ENV },
          tts: { opener: createFakeTtsProvider(), envVar: FAKE_TTS_API_KEY_ENV },
          llm: fakeLlm(),
        }),
      }),
    );
    const dialogTurn = () => ({ temperature: 0.3 });

    factory({ ...buildArgs(), dialogTurn });
    expect(build).toHaveBeenCalledWith(expect.objectContaining({ dialogTurn }));

    // ABSENT rather than `undefined`: the transport tests `=== undefined` to
    // decide whether to keep preemptive generation, and `exactOptionalPropertyTypes`
    // is what makes "absent" a thing this seam can say.
    factory(buildArgs());
    expect(build.mock.calls[1]?.[0]).not.toHaveProperty("dialogTurn");
  });

  test("is not called at construction — only when a transport is built", () => {
    // The deferral is the whole point: a workflow app builds a runtime, serves
    // its HTTP API, and never resolves a provider credential.
    const pipelineProviders = vi.fn(() => null);
    createTransportFactory(
      transportDeps({ agent: makeAgent({ mode: "workflow-app" }), env: {}, pipelineProviders }),
    );
    expect(pipelineProviders).not.toHaveBeenCalled();
  });

  test("routes a fallback stage's switch into THIS session as provider.failedOver", async () => {
    const build = vi
      .spyOn(pipelineTransport, "createPipelineTransport")
      .mockReturnValue(fakeTransport());
    const logger = makeLogger();
    const secondary = createFakeSttProvider();
    const stt = createFallbackSttOpener(
      [
        {
          opener: createFailingProvider("stt_connect_failed", "refused"),
          envVar: "A",
          kind: "a",
        },
        { opener: secondary, envVar: "B", kind: "b" },
      ],
      {},
    );
    const factory = createTransportFactory(
      transportDeps({
        agent: makeAgent({
          stt: assemblyAIStt(),
          llm: llm({ provider: "assemblyai", model: ASSEMBLYAI_LLM_DEFAULT_MODEL }),
          tts: assemblyAITts(),
        }),
        pipelineProviders: () => ({
          stt: { opener: stt, envVar: "A" },
          tts: { opener: createFakeTtsProvider(), envVar: FAKE_TTS_API_KEY_ENV },
          llm: fakeLlm(),
        }),
        logger,
      }),
    );
    const report = vi.fn();
    const callbacks: TransportCallbacks = {
      report,
      onAudioChunk: vi.fn(),
      onReplyStarted: vi.fn(),
    };
    factory({ ...buildArgs(), callbacks });
    const opener = build.mock.calls[0]?.[0].stt;
    await opener?.open({ sampleRate: 16_000, apiKey: "", signal: new AbortController().signal });
    expect(report).toHaveBeenCalledWith({
      type: "provider.failedOver",
      stage: "stt",
      from: "a",
      to: "b",
      reason: "refused",
    });
    expect(logger.warn).toHaveBeenCalledWith(
      "Provider failed over",
      expect.objectContaining({ stage: "stt", from: "a", to: "b", reason: "refused" }),
    );
    expect(secondary.sessions).toHaveLength(1);
  });

  test("an LLM switch between two models of ONE kind logs both model ids, and the event stays kind-only", async () => {
    const build = vi
      .spyOn(pipelineTransport, "createPipelineTransport")
      .mockReturnValue(fakeTransport());
    const logger = makeLogger();
    const primary = new MockLanguageModelV4({
      provider: "assemblyai",
      modelId: "gemma-4-31b-general",
      doStream: async () => {
        throw new Error("500 internal");
      },
    });
    const secondary = new MockLanguageModelV4({
      provider: "assemblyai",
      modelId: "claude-haiku-5-5",
      doStream: async () => ({ stream: new ReadableStream({ start: (c) => c.close() }) }),
    });
    const model = fallbackLanguageModel([
      { model: primary, kind: "assemblyai" },
      { model: secondary, kind: "assemblyai" },
    ]);
    const factory = createTransportFactory(
      transportDeps({
        pipelineProviders: () => ({
          stt: { opener: createFakeSttProvider(), envVar: FAKE_STT_API_KEY_ENV },
          tts: { opener: createFakeTtsProvider(), envVar: FAKE_TTS_API_KEY_ENV },
          llm: { envVar: "FAKE_LLM_API_KEY", opener: { name: "fallback", open: () => model } },
        }),
        logger,
      }),
    );
    const report = vi.fn();
    factory({
      ...buildArgs(),
      callbacks: { report, onAudioChunk: vi.fn(), onReplyStarted: vi.fn() },
    });
    const bound = build.mock.calls[0]?.[0].llm;
    if (bound === undefined || typeof bound === "string" || bound.specificationVersion !== "v4") {
      throw new Error("expected the session's LLM to be a v4 model object");
    }
    await bound.doStream({ prompt: [] });
    expect(report).toHaveBeenCalledWith({
      type: "provider.failedOver",
      stage: "llm",
      from: "assemblyai",
      to: "assemblyai",
      reason: "500 internal",
    });
    expect(logger.warn).toHaveBeenCalledWith(
      "Provider failed over",
      expect.objectContaining({
        stage: "llm",
        fromModel: "gemma-4-31b-general",
        toModel: "claude-haiku-5-5",
        reason: "500 internal",
      }),
    );
    expect(secondary.doStreamCalls).toHaveLength(1);
  });
});

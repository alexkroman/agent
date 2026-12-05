// Copyright 2026 the AAI authors. MIT license.
/**
 * Tool-surface wiring that depends on WHICH client socket is live.
 *
 * A tool call can outlive the connection that issued it — it runs for up to
 * TOOL_EXECUTION_TIMEOUT_MS, and a session survives a disconnect through the
 * resume grace window — so everything the runtime sends on a tool's behalf
 * (`ctx.send`, the `syncState` push) has to reach whichever sink holds the
 * session id when the send happens, not the one that held it at dispatch.
 */

import type { AgentDef, SessionEvent, ToolContext } from "@alexkroman1/aai";
import { clientTool, sessionSlot, speaker, tool } from "@alexkroman1/aai";
import {
  createOwnedMap,
  MAX_CLIENT_EVENT_PAYLOAD_BYTES,
  type OwnedMap,
} from "@alexkroman1/aai/internal";
import { toolset } from "@alexkroman1/aai/manifest";
import type { ClientSink } from "@alexkroman1/aai/protocol";
import { omitUndefined } from "@alexkroman1/aai/utils";
import { describe, expect, onTestFinished, test } from "vitest";
import { z } from "zod";
import { makeAgent, makeSpeech, makeUsageMeter } from "../_agent-test-utils.ts";
import { createScriptedOneShotModel, registerFakeProviders } from "../_pipeline-test-fakes.ts";
import { tick } from "../_timing-test-utils.ts";
import { consoleLogger, type Logger } from "../logger.ts";
import { registerLlmKind } from "../providers/resolve.ts";
import {
  createSessionEmitter,
  createSessionEventStream,
  type SessionEmitter,
  type ToolCallDialogs,
} from "../session/index.ts";
import { createMemoryStateBackend, createSessionStateStore } from "../session-state/store.ts";
import { createClientToolBroker, executeToolCall } from "../tools/index.ts";
import type { UsageMeter } from "../usage-meter.ts";
import { setupTools } from "./tools.ts";

/** The counter these cases bump — declared once, so both sinks project the same slot. */
const countSlot = sessionSlot("count", () => ({ count: 0 }));

const SID = "session-1";

function recordingSink(events: SessionEvent[]): ClientSink {
  return {
    open: true,
    event: (e: SessionEvent) => events.push(e),
    playAudioChunk: () => undefined,
  } as unknown as ClientSink;
}

/**
 * Claim one connection's emitter under `SID`, recording what its client sees.
 *
 * The map holds EMITTERS rather than sinks now, because `ctx.send` and a
 * `syncState` push are recorded in the session's event stream and seen by its
 * hooks like any other event. The resume race these cases are about is unchanged:
 * a claim replaces the previous one under the same id.
 */
function claimConnection(emitters: OwnedMap<string, SessionEmitter>, events: SessionEvent[]): void {
  const client = recordingSink(events);
  emitters.claim(
    SID,
    createSessionEmitter({
      sessionId: SID,
      client,
      stream: createSessionEventStream({ backend: createMemoryStateBackend() }),
    }),
  );
}

/**
 * A self-hosted tool surface whose single tool parks until released, so a
 * reconnect can land mid-call.
 */
function parkedToolRuntime(
  agentOverrides: Partial<AgentDef>,
  logger: Logger = consoleLogger,
  dialogs?: ToolCallDialogs,
) {
  const { promise: parked, resolve: release } = Promise.withResolvers<void>();
  const emitters = createOwnedMap<string, SessionEmitter>();
  const agent = makeAgent(agentOverrides);
  // No `as never` on the deps: the two keys that were missing (`llm`,
  // `workflows`) are spelled here instead. A cast over the whole object is the
  // dropped-field class — it keeps compiling when `ToolSetupDeps` grows a
  // required member, and the tool surface then quietly loses it.
  const { executeTool } = setupTools({
    agent,
    options: { agent, env: {} },
    llm: undefined,
    env: {},
    providerEnv: {},
    workflows: undefined,
    logger,
    sessions: {
      emitter: (id) => emitters.get(id),
      meter: () => undefined,
      turn: () => 0,
      workflows: () => undefined,
      providerEnv: () => undefined,
      dialogs: () => dialogs,
      speech: { of: () => makeSpeech() },
    },
    clientTools: createClientToolBroker(),
    stateStore: createSessionStateStore({ backend: createMemoryStateBackend() }),
  });
  return { executeTool, emitters, release, parked };
}

/**
 * The state pushes among `events`, with the envelope dropped.
 *
 * Every event carries a `meta` now, and these cases are about WHICH SOCKET saw
 * a push — so the id and timestamp are noise here. Read `meta` where it is the
 * subject (`session/event-stream.test.ts`), not here.
 */
const stateEvents = (events: SessionEvent[]): unknown[] =>
  events.filter((e) => e.type === "state.updated").map(({ meta: _meta, ...body }) => body);

/** The same, for `ctx.send`'s custom events. */
const customEvents = (events: SessionEvent[]): unknown[] =>
  events.filter((e) => e.type === "custom.emitted").map(({ meta: _meta, ...body }) => body);

describe("self-hosted tool surface: sends follow the live sink", () => {
  test("the syncState push after a mid-call reconnect reaches the new socket", async () => {
    const supersededEvents: SessionEvent[] = [];
    const resumedEvents: SessionEvent[] = [];
    const { executeTool, emitters, release, parked } = parkedToolRuntime({
      syncState: { count: countSlot.projected },
      tools: {
        bump: {
          description: "bump the counter",
          execute: async (_args: unknown, ctx: ToolContext) => {
            await parked;
            countSlot.update(ctx, (state) => ++state.count);
            return "ok";
          },
        },
      },
    });

    claimConnection(emitters, supersededEvents);
    const call = executeTool("bump", {}, SID, []);

    // The client reconnects with ?sessionId=<id> while the tool is still
    // running: runtime.createSession claims the same key for the new socket.
    claimConnection(emitters, resumedEvents);

    release();
    await call;

    expect(stateEvents(resumedEvents)).toEqual([
      { type: "state.updated", state: { count: { count: 1 } } },
    ]);
    // The superseded socket is gone; a push to it is silently lost AND marks
    // the projection as delivered, so the resumed client would never see it.
    expect(stateEvents(supersededEvents)).toEqual([]);
  });

  test("ctx.send after a mid-call reconnect reaches the new socket", async () => {
    const supersededEvents: SessionEvent[] = [];
    const resumedEvents: SessionEvent[] = [];
    const { executeTool, emitters, release, parked } = parkedToolRuntime({
      tools: {
        ping: {
          description: "emit a custom event",
          execute: async (_args: unknown, ctx: ToolContext) => {
            await parked;
            ctx.send("progress", { done: true });
            return "ok";
          },
        },
      },
    });

    claimConnection(emitters, supersededEvents);
    const call = executeTool("ping", {}, SID, []);
    claimConnection(emitters, resumedEvents);

    release();
    await call;

    expect(customEvents(resumedEvents)).toEqual([
      { type: "custom.emitted", event: "progress", data: { done: true } },
    ]);
    expect(supersededEvents).toEqual([]);
  });

  test("without a reconnect the session's own sink still receives both", async () => {
    const events: SessionEvent[] = [];
    const { executeTool, emitters, release } = parkedToolRuntime({
      syncState: { count: countSlot.projected },
      tools: {
        bump: {
          description: "bump the counter",
          execute: (_args: unknown, ctx: ToolContext) => {
            countSlot.update(ctx, (state) => ++state.count);
            ctx.send("progress", 1);
            return "ok";
          },
        },
      },
    });
    release();

    claimConnection(emitters, events);
    await executeTool("bump", {}, SID, []);

    // BOTH, in order: `ctx.send` fires inside the tool, the state push after it.
    expect(events.map(({ meta: _meta, ...body }) => body)).toEqual([
      { type: "custom.emitted", event: "progress", data: 1 },
      { type: "state.updated", state: { count: { count: 1 } } },
    ]);
  });
});

describe("ctx.send drops", () => {
  /** A logger that only remembers what it was warned about. */
  function capturingLogger(): { logger: Logger; warnings: string[] } {
    const warnings: string[] = [];
    return {
      warnings,
      logger: {
        ...consoleLogger,
        warn: (message: string) => warnings.push(message),
      },
    };
  }

  async function sendOne(event: string, data: unknown) {
    const events: SessionEvent[] = [];
    const { logger, warnings } = capturingLogger();
    const { executeTool, emitters, release } = parkedToolRuntime(
      {
        tools: {
          ping: {
            description: "emit a custom event",
            execute: (_args: unknown, ctx: ToolContext) => {
              // Never throws, whatever the payload: this runs on the tool's own
              // stack, and a throw would fail the call over a notification.
              ctx.send(event, data);
              return "ok";
            },
          },
        },
      },
      logger,
    );
    release();
    claimConnection(emitters, events);
    await executeTool("ping", {}, SID, []);
    return { emitted: customEvents(events), warnings };
  }

  test("an over-cap payload is dropped AND logged", async () => {
    // `ToolContext.send` has always documented "dropped (with a warning log)",
    // and this was the one drop with no log: nothing on the wire, nothing in
    // the log, so an author whose payload grew past the cap had no signal at
    // all — the failure this whole seam exists to make visible.
    const { emitted, warnings } = await sendOne("progress", {
      blob: "x".repeat(MAX_CLIENT_EVENT_PAYLOAD_BYTES),
    });
    expect(emitted).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining("too-large")]);
    expect(warnings[0]).toContain('ctx.send("progress")');
  });

  test("an over-long event name is dropped AND logged", async () => {
    const { emitted, warnings } = await sendOne("e".repeat(500), 1);
    expect(emitted).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining("name-too-long")]);
  });

  test("a payload with no JSON form is dropped AND logged", async () => {
    const { emitted, warnings } = await sendOne("progress", () => 1);
    expect(emitted).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining("no-json-form")]);
  });

  test("a send inside the caps still lands, with no warning", async () => {
    const { emitted, warnings } = await sendOne("progress", { done: true });
    expect(emitted).toEqual([{ type: "custom.emitted", event: "progress", data: { done: true } }]);
    expect(warnings).toEqual([]);
  });
});

/**
 * A gated tool moves a dialog through the call's OWN slot view, so the
 * executor is the only thing that can time that write and re-arm the deadline
 * it moved (`dialogs.ts`, "A TOOL's move re-arms too").
 */
describe("self-hosted tool surface: a tool call reaches its session's dialogs", () => {
  test("the call writes through the dialogs' view, and they settle once it returns", async () => {
    const seen: string[] = [];
    const dialogs: ToolCallDialogs = {
      watchTool: (slots) => ({
        read: (key) => slots.read(key),
        write: (key, value, options) => {
          seen.push(`write:${key}`);
          slots.write(key, value, options);
        },
      }),
      afterTool: () => seen.push("afterTool"),
    };
    const { executeTool, release } = parkedToolRuntime(
      {
        tools: {
          bump: {
            description: "bump the counter",
            execute: (_args: unknown, ctx: ToolContext) => {
              countSlot.update(ctx, (state) => ++state.count);
              seen.push("returned");
              return "ok";
            },
          },
        },
      },
      consoleLogger,
      dialogs,
    );
    release();

    await executeTool("bump", {}, SID, []);

    expect(seen).toEqual(["write:count", "returned", "afterTool"]);
  });
});

describe("a builtin shadowed by a tools/ file", () => {
  test("is announced, since the author declared it", async () => {
    // The file wins — that is the policy and it does not change. What was
    // missing is that nothing said so: `builtinTools: ["web_search"]` beside
    // `tools/web_search.ts` was simply inert, whether the author meant to
    // replace the builtin or collided with it by accident.
    const lines: string[] = [];
    const logger: Logger = { ...consoleLogger, info: (message: string) => lines.push(message) };
    const { executeTool, emitters, release } = parkedToolRuntime(
      {
        builtinTools: ["web_search"],
        tools: {
          web_search: {
            description: "my own search",
            execute: () => "mine",
          },
        },
      },
      logger,
    );
    release();
    const events: SessionEvent[] = [];
    claimConnection(emitters, events);
    // The agent's own tool is what runs.
    expect(await executeTool("web_search", {}, SID, [])).toContain("mine");
    expect(lines).toEqual([expect.stringContaining('builtinTools "web_search" is inert')]);
  });

  test("says nothing when no builtin is shadowed", async () => {
    const lines: string[] = [];
    const logger: Logger = { ...consoleLogger, info: (message: string) => lines.push(message) };
    const { release } = parkedToolRuntime({ builtinTools: ["web_search"] }, logger);
    release();
    expect(lines).toEqual([]);
  });
});

/**
 * The meter a tool call spends against is resolved BY SESSION ID, the same way
 * its emitter is — and this is the wiring that had no test.
 *
 * `ctx.generate` and `ctx.delegate` are dispatched by a per-RUNTIME executor
 * and spend on a per-SESSION budget, so the lookup is the whole mechanism: get
 * it wrong and the meter stays at zero while the model really runs, which is
 * exactly the failure `usageLimits` shipped with.
 */
describe("self-hosted tool surface: a tool's model call finds its session's meter", () => {
  test("ctx.generate from a tool moves the meter claimed under that session id", async () => {
    const model = createScriptedOneShotModel([{ text: "a summary" }, { text: "another summary" }]);
    const fakes = registerFakeProviders({ llm: model });
    if (!fakes.llm) throw new Error("fake llm descriptor missing");
    const meters = createOwnedMap<string, UsageMeter>();
    const { meter: usage } = makeUsageMeter();
    meters.claim(SID, usage);

    const agent = makeAgent({
      tools: {
        summarize: {
          description: "summarize",
          execute: async (_args: unknown, ctx: ToolContext) =>
            (await ctx.generate({ prompt: "summarize" })).text,
        },
      },
    });
    const { executeTool } = setupTools({
      agent,
      options: { agent, env: {} },
      llm: fakes.llm,
      env: fakes.env,
      providerEnv: fakes.env,
      workflows: undefined,
      logger: consoleLogger,
      sessions: {
        emitter: () => undefined,
        meter: (id) => meters.get(id),
        turn: () => 0,
        workflows: () => undefined,
        providerEnv: () => undefined,
        dialogs: () => undefined,
        speech: { of: () => makeSpeech() },
      },
      clientTools: createClientToolBroker(),
      stateStore: createSessionStateStore({ backend: createMemoryStateBackend() }),
    });

    expect(await executeTool("summarize", {}, SID, [])).toBe("a summary");
    expect(usage.snapshot().totalTokens).toBe(2);

    // A call on ANOTHER session does not spend this one's budget — the lookup
    // is by id, not "whatever meter the runtime last saw".
    expect(await executeTool("summarize", {}, "session-2", [])).toBe("another summary");
    expect(usage.snapshot().totalTokens).toBe(2);
  });

  test("ctx.generate opens on the SESSION's provider env, once per session", async () => {
    const keys: string[] = [];
    const model = createScriptedOneShotModel([{ text: "1" }, { text: "2" }, { text: "3" }]);
    onTestFinished(
      registerLlmKind("keyed-fake", {
        envVar: "KEYED_FAKE_API_KEY",
        label: "Keyed fake",
        create: (apiKey) => {
          keys.push(apiKey);
          return model;
        },
      }),
    );
    const agent = makeAgent({
      tools: {
        summarize: {
          description: "summarize",
          execute: async (_args: unknown, ctx: ToolContext) =>
            (await ctx.generate({ prompt: "summarize" })).text,
        },
      },
    });
    const aliceEnv = { KEYED_FAKE_API_KEY: "alice" };
    const { executeTool } = setupTools({
      agent,
      options: { agent, env: {} },
      llm: { kind: "keyed-fake", options: { model: "m" } },
      env: {},
      providerEnv: { KEYED_FAKE_API_KEY: "house" },
      workflows: undefined,
      logger: consoleLogger,
      sessions: {
        emitter: () => undefined,
        meter: () => undefined,
        turn: () => 0,
        workflows: () => undefined,
        providerEnv: (id) => (id === SID ? aliceEnv : undefined),
        dialogs: () => undefined,
        speech: { of: () => makeSpeech() },
      },
      clientTools: createClientToolBroker(),
      stateStore: createSessionStateStore({ backend: createMemoryStateBackend() }),
    });

    await executeTool("summarize", {}, SID, []);
    await executeTool("summarize", {}, SID, []);
    await executeTool("summarize", {}, "no-such-session", []);
    // Alice's session opens on her key, once; a sessionless call on the house's.
    expect(keys).toEqual(["alice", "house"]);
  });
});

describe("self-hosted tool surface: a clientTool waits for the page", () => {
  const getLocation = (timeoutMs?: number) =>
    clientTool({
      description: "the caller's location",
      inputSchema: z.object({ precise: z.boolean() }),
      ...omitUndefined({ timeoutMs }),
    });

  function clientToolRuntime(timeoutMs?: number, tools?: AgentDef["tools"]) {
    const agent = makeAgent({ tools: tools ?? { get_location: getLocation(timeoutMs) } });
    const clientTools = createClientToolBroker();
    const { executeTool } = setupTools({
      agent,
      options: { agent, env: {} },
      llm: undefined,
      env: {},
      providerEnv: {},
      workflows: undefined,
      logger: consoleLogger,
      sessions: {
        emitter: () => undefined,
        meter: () => undefined,
        turn: () => 0,
        workflows: () => undefined,
        providerEnv: () => undefined,
        dialogs: () => undefined,
        speech: { of: () => makeSpeech() },
      },
      clientTools,
      stateStore: createSessionStateStore({ backend: createMemoryStateBackend() }),
    });
    return { executeTool, clientTools };
  }

  test("the page's answer is the call's result", async () => {
    const { executeTool, clientTools } = clientToolRuntime();
    const call = executeTool("get_location", { precise: true }, SID, [], { toolCallId: "tc-1" });
    await tick();
    clientTools.answer(SID, { toolCallId: "tc-1", result: JSON.stringify({ lat: 1, lon: 2 }) });
    expect(JSON.parse(await call)).toEqual({ lat: 1, lon: 2 });
  });

  test("arguments are validated before anything waits on the page", async () => {
    const { executeTool } = clientToolRuntime();
    const result = await executeTool("get_location", { precise: "yes" }, SID, [], {
      toolCallId: "tc-1",
    });
    expect(JSON.parse(result).error).toMatch(/Invalid arguments for tool "get_location"/);
  });

  test("a page's error is a failure the model reads", async () => {
    const { executeTool, clientTools } = clientToolRuntime();
    clientTools.answer(SID, { toolCallId: "tc-1", result: "", error: "permission denied" });
    const result = await executeTool("get_location", { precise: false }, SID, [], {
      toolCallId: "tc-1",
    });
    expect(result).toMatch(/permission denied/);
  });

  test("no answer within the tool's own timeoutMs fails the call", async () => {
    const { executeTool } = clientToolRuntime(20);
    const result = await executeTool("get_location", { precise: false }, SID, [], {
      toolCallId: "tc-1",
    });
    expect(result).toMatch(/timed out after 20ms/);
  });

  test("a wrapper that gates the tool runs BEFORE the wait, the way a persona gate does", async () => {
    const inner = getLocation();
    let open = false;
    const gated = tool({
      ...inner,
      execute: (args, ctx) => (open ? inner.execute(args, ctx) : { error: "not your turn" }),
    });
    const { executeTool, clientTools } = clientToolRuntime(undefined, { get_location: gated });

    // Closed: the gate answers at once, and nothing waits on the page.
    expect(
      JSON.parse(
        await executeTool("get_location", { precise: true }, SID, [], { toolCallId: "a" }),
      ),
    ).toEqual({ error: "not your turn" });

    // Open: the wrapper hands the SAME context on, and the page's answer lands.
    open = true;
    clientTools.answer(SID, { toolCallId: "b", result: "42" });
    expect(await executeTool("get_location", { precise: true }, SID, [], { toolCallId: "b" })).toBe(
      "42",
    );
  });
});

test("ctx.delegate does not carry the parent call's clientTool wait into a subagent", async () => {
  let forwarded: string[] | undefined;
  await executeToolCall(
    "parent",
    {},
    {
      env: {},
      toolset: toolset("files", {
        parent: {
          description: "delegates",
          execute: (_args: unknown, ctx: ToolContext) =>
            ctx.delegate(speaker({ name: "helper", systemPrompt: "Help." }), { task: "t" }),
        },
      }),
      clientCall: () => Promise.resolve("never"),
      subagents: (_def, _opts, defaults) => {
        forwarded = Object.keys(defaults);
        return Promise.reject(new Error("recorded"));
      },
    },
  );
  // The forwarded bag is the parent's — its env, its signal — minus the wait.
  expect(forwarded).toContain("signal");
  expect(forwarded).not.toContain("clientCall");
});

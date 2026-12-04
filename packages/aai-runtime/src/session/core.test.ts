import type { Message } from "@alexkroman1/aai";
import type { ExecuteTool } from "@alexkroman1/aai/host-internal";
import { describe, expect, expectTypeOf, test, vi } from "vitest";
import { makeConfig } from "../_agent-test-utils.ts";
import { makeLogger } from "../_logger-test-utils.ts";
import { makeEmitter } from "../_session-test-utils.ts";
import { flush } from "../_timing-test-utils.ts";
import { ASSEMBLYAI_S2S_CAPABILITIES } from "../transports/capabilities.ts";
import type { Transport, TransportEventBody, TransportEventType } from "../transports/types.ts";
import { makeCore, makeSink } from "./_core-harness.ts";
import { createSessionCore } from "./core.ts";

describe("createSessionCore — lifecycle", () => {
  test("start/stop calls transport", async () => {
    const { core, transport } = makeCore();
    await core.start();
    expect(transport.start).toHaveBeenCalledTimes(1);
    await core.stop();
    expect(transport.stop).toHaveBeenCalledTimes(1);
  });
  test("stop is idempotent", async () => {
    const { core, transport } = makeCore();
    await core.start();
    await core.stop();
    await core.stop();
    expect(transport.stop).toHaveBeenCalledTimes(1);
  });
  test("transport events during stop()'s drain cannot start post-teardown tool work", async () => {
    // stop() aborts the current reply and then awaits transport.stop() — an
    // async drain during which the transport can still dispatch trailing
    // events. A reply.started + tool.call pair used to mint a fresh,
    // un-aborted controller and run the tool after teardown.
    const executeTool = vi.fn(async () => "ok");
    const stopGate = Promise.withResolvers<void>();
    const sink = makeSink();
    const transport: Transport = {
      capabilities: ASSEMBLYAI_S2S_CAPABILITIES,
      start: async () => undefined,
      stop: () => stopGate.promise,
      sendUserAudio: vi.fn(),
      sendToolResult: vi.fn(),
      cancelReply: vi.fn(),
    };
    const core = createSessionCore({
      id: "s-test",
      agent: "test-agent",
      client: sink.sink,
      emitter: makeEmitter(sink.sink, { sessionId: "s-test" }).emitter,
      agentConfig: makeConfig(),
      executeTool,
      transport,
    });
    await core.start();
    const stopping = core.stop();
    // Trailing transport events arrive mid-drain.
    core.onReplyStarted("late-reply");
    core.report({ type: "tool.called", toolCallId: "late-call", toolName: "lookup", args: {} });
    core.onAudioChunk(new Uint8Array([1]));
    stopGate.resolve();
    await stopping;
    expect(executeTool).not.toHaveBeenCalled();
    expect(sink.audioChunks).toHaveLength(0);
  });
  test("post-stop onAudio does not reschedule the idle timer", async () => {
    vi.useFakeTimers();
    try {
      const { core, sink } = makeCore({
        agentConfig: makeConfig({ idleTimeoutMs: 1000 }),
      });
      await core.start();
      await core.stop();
      core.onAudio(new Uint8Array([1]));
      vi.advanceTimersByTime(5000);
      expect(sink.events).not.toContainEqual(expect.objectContaining({ type: "session.timedOut" }));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("createSessionCore — announce", () => {
  test("hands the instruction to the transport's injected turn", () => {
    const { core, transport } = makeCore();
    const injectTurn = vi.fn();
    Object.assign(transport, {
      injectTurn,
      capabilities: { ...transport.capabilities, announce: true },
    });

    expect(core.announce("The research you started has finished.")).toBe(true);
    expect(injectTurn).toHaveBeenCalledWith("The research you started has finished.");
  });

  test("reports how the turn ENDED to onOutcome, once", async () => {
    // `true` is QUEUED, not told (#1704): an app that marks news as told on
    // `true` loses it when the model call then fails. The outcome is how it
    // learns to keep the news for a retry.
    const { core, transport } = makeCore();
    Object.assign(transport, {
      injectTurn: vi.fn(() => Promise.resolve("failed")),
      capabilities: { ...transport.capabilities, announce: true },
    });
    const onOutcome = vi.fn();

    expect(core.announce("finished", { onOutcome })).toBe(true);
    await vi.waitFor(() => expect(onOutcome).toHaveBeenCalledWith("failed"));
    expect(onOutcome).toHaveBeenCalledTimes(1);
  });

  test("a transport that rejects reads as dropped, and a throwing onOutcome is contained", async () => {
    const { core, transport } = makeCore();
    Object.assign(transport, {
      injectTurn: vi.fn(() => Promise.reject(new Error("broken"))),
      capabilities: { ...transport.capabilities, announce: true },
    });
    const outcomes: string[] = [];

    core.announce("finished", {
      onOutcome: (outcome) => {
        outcomes.push(outcome);
        throw new Error("handler bug");
      },
    });
    await vi.waitFor(() => expect(outcomes).toEqual(["dropped"]));
  });

  test("reports FALSE for a transport with no such verb", () => {
    // S2S: the service dispatches replies from its own session config and
    // there is nothing to inject. The caller is a run completing in the
    // background, so this has to be an answer rather than a throw.
    const { core, transport } = makeCore();
    expect(transport.injectTurn).toBeUndefined();
    expect(core.announce("finished")).toBe(false);
  });

  test("reports false once the session has stopped", async () => {
    const { core, transport } = makeCore();
    const injectTurn = vi.fn();
    Object.assign(transport, {
      injectTurn,
      capabilities: { ...transport.capabilities, announce: true },
    });
    await core.stop();

    expect(core.announce("finished")).toBe(false);
    expect(injectTurn).not.toHaveBeenCalled();
  });
});

describe("createSessionCore — client inbound", () => {
  test("onAudio forwards to transport", async () => {
    const { core, transport } = makeCore();
    await core.start();
    const audio = new Uint8Array([1, 2, 3]);
    core.onAudio(audio);
    expect(transport.sendUserAudio).toHaveBeenCalledWith(audio);
  });
  test("onCancel cancels the reply and emits cancelled", async () => {
    const { core, transport, sink } = makeCore();
    await core.start();
    core.command({ type: "cancel" });
    expect(transport.cancelReply).toHaveBeenCalledOnce();
    expect(sink.events).toContainEqual(expect.objectContaining({ type: "reply.cancelled" }));
  });
  test("onCancel aborts an in-flight tool's signal", async () => {
    // A user cancel must stop the tool's actual work — without the abort the
    // tool keeps running (network calls, db writes) into a turn the client
    // already displays as cancelled.
    let seenSignal: AbortSignal | undefined;
    const executeTool: ExecuteTool = async (_n, _a, _s, _m, callOpts) => {
      seenSignal = callOpts?.signal;
      return "ok";
    };
    const { core } = makeCore({ executeTool });
    await core.start();
    core.onReplyStarted("r1");
    core.report({ type: "tool.called", toolCallId: "c1", toolName: "lookup", args: {} });
    expect(seenSignal?.aborted).toBe(false);
    core.command({ type: "cancel" });
    expect(seenSignal?.aborted).toBe(true);
    await flush();
  });
  test("onCancel keeps the reply so aborted tool results still flush to the provider", async () => {
    // S2S has no cancel RPC: the provider is still awaiting tool.result for
    // the calls it issued, so the (error) results must go out on reply.done
    // or the provider-side turn stalls.
    const gate = Promise.withResolvers<string>();
    const executeTool: ExecuteTool = () => gate.promise;
    const { core, transport } = makeCore({ executeTool });
    await core.start();
    core.onReplyStarted("r1");
    core.report({ type: "tool.called", toolCallId: "c1", toolName: "lookup", args: {} });
    core.command({ type: "cancel" });
    gate.resolve("late result");
    core.report({ type: "reply.completed" });
    await vi.waitFor(() => {
      expect(transport.sendToolResult).toHaveBeenCalledWith("c1", "late result");
    });
  });
  test("onReset emits session.reset", async () => {
    const { core, sink } = makeCore();
    await core.start();
    core.command({ type: "reset" });
    expect(sink.events).toContainEqual(expect.objectContaining({ type: "session.reset" }));
  });
});

describe("createSessionCore — transport inbound (basic)", () => {
  test("onAudioChunk forwards to sink", async () => {
    const { core, sink } = makeCore();
    await core.start();
    const pcm = new Uint8Array([9, 8, 7]);
    core.onAudioChunk(pcm);
    expect(sink.audioChunks).toContain(pcm);
  });
  test("onUserTranscript pushes to history and emits", async () => {
    const { core, sink } = makeCore();
    await core.start();
    core.report({ type: "userTranscript.committed", text: "hello" });
    expect(sink.events).toContainEqual(
      expect.objectContaining({ type: "userTranscript.committed" }),
    );
  });
});

describe("createSessionCore — tool concurrency", () => {
  /** ExecuteTool mock that resolves only when its abort signal fires. */
  function abortSettledTool(): {
    executeTool: ExecuteTool;
    signals: AbortSignal[];
  } {
    const signals: AbortSignal[] = [];
    const executeTool: ExecuteTool = (_name, _args, _sid, _messages, callOpts) => {
      const signal = callOpts?.signal;
      if (!signal) throw new Error("expected a signal");
      signals.push(signal);
      return new Promise<string>((resolve) => {
        signal.addEventListener("abort", () => resolve('{"error":"cancelled"}'), { once: true });
      });
    };
    return { executeTool, signals };
  }

  test("tools receive a history snapshot, not the live array", async () => {
    let captured: readonly Message[] | undefined;
    const executeTool: ExecuteTool = async (_name, _args, _sid, messages) => {
      captured = messages;
      return "ok";
    };
    const { core } = makeCore({ executeTool });
    await core.start();
    core.report({ type: "userTranscript.committed", text: "first" });
    core.onReplyStarted("r1");
    core.report({ type: "tool.called", toolCallId: "cid", toolName: "t", args: {} });
    // Arrives while the tool is (conceptually) still running — must not
    // appear in the view the tool captured.
    core.report({ type: "userTranscript.committed", text: "second" });
    await flush();
    expect(captured?.map((m) => m.content)).toEqual(["first"]);
  });

  test("barge-in (onCancelled) aborts the in-flight tool's signal", async () => {
    const { executeTool, signals } = abortSettledTool();
    const { core } = makeCore({ executeTool });
    await core.start();
    core.onReplyStarted("r1");
    core.report({ type: "tool.called", toolCallId: "cid", toolName: "slow", args: {} });
    expect(signals[0]?.aborted).toBe(false);
    core.report({ type: "reply.cancelled" });
    expect(signals[0]?.aborted).toBe(true);
  });

  test("a new reply.started aborts the previous reply's in-flight tools", async () => {
    const { executeTool, signals } = abortSettledTool();
    const { core } = makeCore({ executeTool });
    await core.start();
    core.onReplyStarted("r1");
    core.report({ type: "tool.called", toolCallId: "cid", toolName: "slow", args: {} });
    core.onReplyStarted("r2");
    expect(signals[0]?.aborted).toBe(true);
  });

  test("stop() aborts in-flight tools so the drain settles promptly", async () => {
    const { executeTool, signals } = abortSettledTool();
    const { core, transport } = makeCore({ executeTool });
    await core.start();
    core.onReplyStarted("r1");
    core.report({ type: "tool.called", toolCallId: "cid", toolName: "slow", args: {} });
    // Resolves only because stop() aborts the reply's signal — otherwise this
    // await would hang on the never-resolving tool.
    await core.stop();
    expect(signals[0]?.aborted).toBe(true);
    expect(transport.stop).toHaveBeenCalledTimes(1);
  });
});

describe("createSessionCore — the handshake", () => {
  // `wireSessionSocket` decides WHEN to announce (zero RTT, before start); the
  // frame's contents are this module's, so they are asserted here. It used to be
  // a JSON literal written straight to the socket by the handler, which is what
  // kept the handshake out of the event stream.
  test("configure emits session.configured with the negotiated rates and the session id", () => {
    const { core, sink } = makeCore();

    core.configure({ audioFormat: "pcm16", sampleRate: 16_000, ttsSampleRate: 24_000 });

    expect(sink.events).toContainEqual(
      expect.objectContaining({
        type: "session.configured",
        audioFormat: "pcm16",
        sampleRate: 16_000,
        ttsSampleRate: 24_000,
        // What a client reconnects with (`?sessionId=`) and reads the stream by.
        sessionId: "s-test",
      }),
    );
  });

  test("the handshake is RECORDED in the session's stream, like any other event", async () => {
    const { core, stream } = makeCore();

    core.configure({ audioFormat: "pcm16", sampleRate: 16_000, ttsSampleRate: 24_000 });

    const page = await stream.read("s-test", 0);
    expect(page.events.map((e) => e.type)).toEqual(["session.configured"]);
    expect(page.tail).toBe(1);
  });
});

describe("createSessionCore — error logging", () => {
  // A provider ending a session (STT session cap, idle cutoff) used to reach the
  // client only, so the server's log showed the close and nothing about why.
  test("a fatal error is logged server-side, not just emitted", () => {
    const logger = makeLogger();
    const { core, sink } = makeCore({ logger });

    core.report({
      type: "error.reported",
      code: "stt",
      message: "socket closed 1000",
      fatal: true,
    });

    expect(logger.warn).toHaveBeenCalledWith("session error (fatal)", {
      sid: "s-test",
      code: "stt",
      message: "socket closed 1000",
    });
    // `objectContaining`, because every event carries an envelope now and this
    // spec is about the error, not the id it was stamped with.
    expect(sink.events).toContainEqual(
      expect.objectContaining({
        type: "error.reported",
        code: "stt",
        message: "socket closed 1000",
      }),
    );
  });

  test("a non-fatal error stays at debug level", () => {
    const logger = makeLogger();
    const { core } = makeCore({ logger });

    core.report({ type: "error.reported", code: "internal", message: "recoverable", fatal: false });

    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith("session error", {
      sid: "s-test",
      code: "internal",
      message: "recoverable",
    });
  });
});

/**
 * What `ws-handler.ts` reads before it claims a session is ready. Production
 * logged `session error (fatal)` for a missing TTS key and `Session ready` 400ms
 * later, on a session that could never speak.
 */
describe("createSessionCore — faultCode", () => {
  test("is undefined on a session that has reported nothing", () => {
    const { core } = makeCore({});
    expect(core.faultCode).toBeUndefined();
  });

  test("carries the code of a fatal error", () => {
    const { core } = makeCore({});
    core.report({ type: "error.reported", code: "tts", message: "missing API key", fatal: true });
    expect(core.faultCode).toBe("tts");
  });

  test("a non-fatal error leaves it undefined", () => {
    const { core } = makeCore({});
    core.report({ type: "error.reported", code: "internal", message: "recoverable", fatal: false });
    expect(core.faultCode).toBeUndefined();
  });

  /** The FIRST fatal is the cause; later ones are usually downstream of it. */
  test("keeps the first fatal code when several are reported", () => {
    const { core } = makeCore({});
    core.report({ type: "error.reported", code: "tts", message: "missing API key", fatal: true });
    core.report({ type: "error.reported", code: "stt", message: "socket closed", fatal: true });
    expect(core.faultCode).toBe("tts");
  });
});

describe("createSessionCore — report classification", () => {
  // The reports `handleReport` FORWARDS without acting on. Its switch names each
  // one and its `default` is `satisfies never`, so a new reportable event fails
  // to compile there until it is classified; this pins the runtime half — each
  // forwarded report reaches the client once, unchanged.
  type Forwarded =
    | "audio.completed"
    | "metrics.collected"
    | "speech.stopped"
    | "tool.completed"
    | "userTurn.exceeded";
  const forwarded: { [K in Forwarded]: TransportEventBody<K> } = {
    "audio.completed": { type: "audio.completed" },
    "metrics.collected": { type: "metrics.collected", interrupted: false },
    "speech.stopped": { type: "speech.stopped" },
    "tool.completed": { type: "tool.completed", toolCallId: "c1", result: "ok" },
    "userTurn.exceeded": {
      type: "userTurn.exceeded",
      limit: "words",
      words: 40,
      durationMs: 9000,
    },
  };

  test("the forwarded set is reportable (none is session-sourced)", () => {
    expectTypeOf<Forwarded>().toExtend<TransportEventType>();
  });

  test.each(Object.values(forwarded))("forwards $type verbatim, once", async (report) => {
    const { core, sink } = makeCore();
    await core.start();
    core.report(report);
    const out = sink.events.filter((e) => e.type === report.type);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject(report);
  });
});

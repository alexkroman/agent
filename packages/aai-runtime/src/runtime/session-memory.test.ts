// Copyright 2026 the AAI authors. MIT license.

import { type SessionEndContext, sessionClientLocation } from "@alexkroman1/aai";
import {
  setSessionCall,
  setSessionClient,
  setSessionLocation,
} from "@alexkroman1/aai/host-internal";
import { createSlotStore, createStubWorkflows } from "@alexkroman1/aai/testing";
import { describe, expect, test, vi } from "vitest";
import { makeLogger } from "../_logger-test-utils.ts";
import { bindClientSession, createSessionEventStream } from "../session/index.ts";
import { createMemoryStateBackend } from "../session-state/store.ts";
import { openSessionMemory } from "./session-memory.ts";

/** A fresh session id per case: the client map it reads is process-global. */
let n = 0;
const nextSid = () => `memory-spec-${process.pid}-${n++}`;

function wire(
  agent: Parameters<typeof openSessionMemory>[0]["agent"] = {},
  historySince?: number,
  now?: () => number,
) {
  const backend = createMemoryStateBackend();
  const stream = createSessionEventStream({ backend });
  const logger = makeLogger();
  const prompt = { setContext: vi.fn<(text: string) => void>() };
  const sessionId = nextSid();
  const history = { backend, stream, logger };
  const memory = openSessionMemory({
    agent,
    env: { MEMORY_URL: "http://memory" },
    workflows: undefined,
    history,
    prompt,
    slots: createSlotStore(),
    sessionId,
    logger,
    historySince,
    now,
  });
  return { backend, stream, logger, prompt, sessionId, history, memory };
}

describe("openSessionMemory", () => {
  test("a session that named no client binds nothing, loads nothing, but is still asked for context", async () => {
    const sessionContext = vi.fn(() => ({ instructions: "Be brief." }));
    const { memory, prompt, backend } = wire({ sessionContext });

    expect(await memory.open()).toEqual([]);

    expect(sessionContext).toHaveBeenCalledWith(
      expect.not.objectContaining({ clientId: expect.anything() }),
    );
    expect(prompt.setContext).toHaveBeenCalledWith("Be brief.");
    expect(await backend.clientSessions?.("anyone", { limit: 10 })).toEqual([]);
  });

  test("a client's session is BOUND, told its client, and seeded with its client's prior sessions", async () => {
    const sessionContext = vi.fn(() => undefined);
    const { memory, backend, stream, sessionId, history } = wire({ sessionContext });
    // A previous session of the same speaker.
    await bindClientSession(history, "earlier", "porch");
    stream.append("earlier", { type: "userTranscript.committed", text: "remind me at six" });
    await stream.flush("earlier");
    setSessionClient(sessionId, "porch");

    const prior = await memory.open();

    expect(prior.map((e) => e.type)).toEqual(["userTranscript.committed"]);
    expect(sessionContext).toHaveBeenCalledWith(expect.objectContaining({ clientId: "porch" }));
    const listed = await backend.clientSessions?.("porch", { limit: 10 });
    expect(listed?.map((s) => s.sessionId).sort()).toEqual(
      ["earlier", sessionId].sort((a, b) => Number(a > b) - Number(a < b)),
    );
  });

  test("the context's `historySince` narrows what is loaded", async () => {
    const { memory, stream, sessionId, history } = wire({
      sessionContext: () => ({ historySince: Date.now() + 60_000 }),
    });
    await bindClientSession(history, "earlier", "porch");
    stream.append("earlier", { type: "userTranscript.committed", text: "summarized already" });
    await stream.flush("earlier");
    setSessionClient(sessionId, "porch");

    expect(await memory.open()).toEqual([]);
  });

  test("the runtime's history floor drops what came before it, with no hook at all", async () => {
    // An `AAI_EVAL_REPEAT` repeat's floor: the previous repeat's conversation,
    // replayed into this one, was measured instead of the agent.
    const { memory, stream, sessionId, history } = wire({}, Date.now() + 60_000);
    await bindClientSession(history, "earlier", "porch");
    stream.append("earlier", {
      type: "userTranscript.committed",
      text: "the wifi is on the fridge",
    });
    await stream.flush("earlier");
    setSessionClient(sessionId, "porch");

    expect(await memory.open()).toEqual([]);
  });

  test("the later of the floor and the context's `historySince` wins, either way round", async () => {
    const past = Date.now() - 60_000;
    const future = Date.now() + 60_000;
    for (const [hook, floor] of [
      [past, future],
      [future, past],
    ] as const) {
      const { memory, stream, sessionId, history } = wire(
        { sessionContext: () => ({ historySince: hook }) },
        floor,
      );
      const earlier = `${sessionId}-earlier`;
      await bindClientSession(history, earlier, "porch");
      stream.append(earlier, { type: "userTranscript.committed", text: "said before both" });
      await stream.flush(earlier);
      setSessionClient(sessionId, "porch");

      expect(await memory.open()).toEqual([]);
    }
  });

  test("a floor in the past keeps what came after it", async () => {
    const { memory, stream, sessionId, history } = wire({}, Date.now() - 60_000);
    await bindClientSession(history, "earlier", "porch");
    stream.append("earlier", { type: "userTranscript.committed", text: "kept" });
    await stream.flush("earlier");
    setSessionClient(sessionId, "porch");

    expect((await memory.open()).map((e) => e.type)).toEqual(["userTranscript.committed"]);
  });

  test("the context's `location` replaces the one the socket reported", async () => {
    const { memory, sessionId } = wire({
      sessionContext: () => ({ location: "2 App Ave, Springfield" }),
    });
    setSessionLocation(sessionId, "1 Device Rd, Springfield");
    await memory.open();
    expect(sessionClientLocation({ sessionId })).toBe("2 App Ave, Springfield");
  });

  test("onSessionEnd is told the session, its client, the last index and a workflow client", async () => {
    const onSessionEnd = vi.fn<(ctx: SessionEndContext) => unknown>();
    const { memory, sessionId } = wire({ onSessionEnd });
    setSessionClient(sessionId, "porch");

    await memory.ended(7, []);

    const ctx = onSessionEnd.mock.calls[0]?.[0];
    expect(ctx).toMatchObject({
      sessionId,
      clientId: "porch",
      lastEventIndex: 7,
      env: { MEMORY_URL: "http://memory" },
      transcript: [],
    });
    // No workflows declared: the same rejecting client a tool would get.
    await expect(ctx?.workflows.start("memorize", {})).rejects.toThrow();
  });

  test("onSessionEnd is told when the session opened and when it stopped, off the runtime's clock", async () => {
    const onSessionEnd = vi.fn<(ctx: SessionEndContext) => unknown>();
    let clock = 1000;
    // Read as the session is BUILT: a voicemail line, a silent phone menu and
    // a goodbye cut off by the hang-up all count, transcript or not.
    const { memory } = wire({ onSessionEnd }, undefined, () => clock);
    clock = 30_000;
    await memory.open();
    clock = 75_000;

    await memory.ended(-1, []);

    expect(onSessionEnd.mock.calls[0]?.[0]).toMatchObject({ startedAt: 1000, endedAt: 75_000 });
  });

  test("onSessionEnd's end is never before its start, whatever the clock steps back to", async () => {
    const onSessionEnd = vi.fn<(ctx: SessionEndContext) => unknown>();
    let clock = 5000;
    const { memory } = wire({ onSessionEnd }, undefined, () => clock);
    clock = 4000;
    await memory.ended(-1, []);
    expect(onSessionEnd.mock.calls[0]?.[0]).toMatchObject({ startedAt: 5000, endedAt: 5000 });
  });

  test("onSessionEnd is handed the transcript the stream retained — the log is not re-read", async () => {
    const onSessionEnd = vi.fn<(ctx: SessionEndContext) => unknown>();
    const { memory, sessionId, stream, backend } = wire({ onSessionEnd });
    // No client named: a phone call's log is read by SESSION, which is the point.
    stream.append(sessionId, { type: "userTranscript.committed", text: "table for two" });
    stream.append(sessionId, {
      type: "agentTranscript.committed",
      text: "Sorry, something went wrong.",
      recovery: "turn-failed",
    });
    stream.append(sessionId, { type: "agentTranscript.committed", text: "Booked for seven." });
    // A backend that cannot be read does not matter: the lines are in memory.
    backend.readEvents = () => Promise.reject(new Error("store down"));

    await memory.ended(2, stream.transcript(sessionId));

    expect(onSessionEnd.mock.calls[0]?.[0].transcript).toEqual([
      { role: "user", text: "table for two", at: expect.any(Number) },
      { role: "assistant", text: "Booked for seven.", at: expect.any(Number) },
    ]);
  });

  test("onSessionEnd reads the session's slots — the view its tools and hooks wrote through", async () => {
    const onSessionEnd = vi.fn<(ctx: SessionEndContext) => unknown>();
    const { memory } = wire({ onSessionEnd });
    await memory.ended(0, []);
    expect(onSessionEnd.mock.calls[0]?.[0]?.slots).toBeDefined();
  });

  test("onSessionEnd gets the runtime's workflow client, starting runs for the session's client", async () => {
    const onSessionEnd = vi.fn<(ctx: SessionEndContext) => unknown>();
    const start = vi.fn(async () => "wrun_1");
    const workflows = createStubWorkflows({ start });
    const backend = createMemoryStateBackend();
    const logger = makeLogger();
    const sessionId = nextSid();
    const memory = openSessionMemory({
      agent: { onSessionEnd },
      env: {},
      workflows,
      history: { backend, stream: createSessionEventStream({ backend }) },
      prompt: { setContext: () => undefined },
      slots: createSlotStore(),
      sessionId,
      logger,
    });
    setSessionClient(sessionId, "porch");
    await memory.ended(-1, []);
    const handed = onSessionEnd.mock.calls[0]?.[0].workflows;
    // Reads are the runtime's own; a start works for the session's client.
    expect(handed?.find).toBe(workflows.find);
    await handed?.start("memorize", {}, { key: "k" });
    expect(start).toHaveBeenCalledWith("memorize", {}, { key: "k", client: "porch" });
    // An explicit client wins.
    await handed?.start("memorize", {}, { client: "other" });
    expect(start).toHaveBeenLastCalledWith("memorize", {}, { client: "other" });
  });

  test("a throwing or rejecting onSessionEnd is logged, never thrown", async () => {
    const thrower = wire({
      onSessionEnd: () => {
        throw new Error("boom");
      },
    });
    await expect(thrower.memory.ended(0, [])).resolves.toBeUndefined();
    expect(thrower.logger.warn).toHaveBeenCalledWith(
      "onSessionEnd failed",
      expect.objectContaining({ error: "boom" }),
    );

    const rejecter = wire({ onSessionEnd: () => Promise.reject(new Error("later")) });
    await rejecter.memory.ended(0, []);
    await vi.waitFor(() =>
      expect(rejecter.logger.warn).toHaveBeenCalledWith(
        "onSessionEnd failed",
        expect.objectContaining({ error: "later" }),
      ),
    );
  });

  test("a refusal installs nothing, loads no history, and silences onSessionEnd", async () => {
    const onSessionEnd = vi.fn();
    const { memory, prompt, sessionId, history } = wire({
      sessionContext: () => ({ refuse: "stranger", instructions: "never installed" }),
      onSessionEnd,
    });
    setSessionClient(sessionId, `refused-${sessionId}`);
    await bindClientSession(history, "earlier", `refused-${sessionId}`);

    expect(await memory.open()).toEqual([]);
    expect(memory.refused).toBe("stranger");
    expect(prompt.setContext).not.toHaveBeenCalled();
    await memory.ended(3, []);
    expect(onSessionEnd).not.toHaveBeenCalled();
  });

  test("a failed bind is reported as UNBOUND, loads no history, and silences onSessionEnd", async () => {
    const onSessionEnd = vi.fn<(ctx: SessionEndContext) => unknown>();
    const { memory, sessionId, history, stream } = wire({ onSessionEnd });
    await bindClientSession(history, "earlier", "porch");
    stream.append("earlier", { type: "userTranscript.committed", text: "remind me at six" });
    await stream.flush("earlier");
    const cause = Object.assign(new Error("relation does not exist"), { code: "42P01" });
    history.backend.bindClient = () => Promise.reject(cause);
    setSessionClient(sessionId, "porch");

    expect(await memory.open()).toEqual([]);
    // The start fails NAMING the backend's error, not only its consequence.
    expect(memory.unbound?.message).toBe(
      "the session could not be bound to its client (42P01: relation does not exist)",
    );
    expect(memory.unbound?.cause).toBe(cause);
    await memory.ended(0, []);
    expect(onSessionEnd).not.toHaveBeenCalled();
  });

  test("a session that named no client is never unbound", async () => {
    const { memory } = wire();
    await memory.open();
    expect(memory.unbound).toBeUndefined();
  });

  test("both hooks are handed the session's call", async () => {
    const call = { carrier: "twilio", callId: "CA1", parameters: { call: "c_1" } };
    const sessionContext = vi.fn(() => undefined);
    const ended: SessionEndContext[] = [];
    const { memory, sessionId } = wire({ sessionContext, onSessionEnd: (c) => void ended.push(c) });
    setSessionCall(sessionId, call);

    await memory.open();
    await memory.ended(0, []);
    expect(sessionContext).toHaveBeenCalledWith(expect.objectContaining({ call }));
    expect(ended[0]?.call).toEqual(call);
    expect(memory.refused).toBeUndefined();
  });
});

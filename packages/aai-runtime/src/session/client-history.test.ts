// Copyright 2026 the AAI authors. MIT license.

import type { SessionEventBody } from "@alexkroman1/aai";
import {
  stepEraseFromClientTranscript,
  stepSearchClientTranscript,
} from "@alexkroman1/aai/experimental";
import { setSessionClient } from "@alexkroman1/aai/host-internal";
import { stepClientTranscript } from "@alexkroman1/aai/step";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeLogger } from "../_logger-test-utils.ts";
import { createMemoryStateBackend, type SessionStateBackend } from "../session-state/store.ts";
import {
  bindClientSession,
  type ClientHistoryDeps,
  eraseFromClientTranscript,
  loadClientHistory,
  mayResumeSession,
  publishClientTranscripts,
  readClientTranscript,
  SESSION_START_RETRY_DELAYS_MS,
  unboundSessionError,
} from "./client-history.ts";
import { historyFromEvents } from "./event-history.ts";
import { createSessionEventStream } from "./event-stream.ts";

const CLIENT = "kitchen";
const T0 = Date.UTC(2026, 0, 1);

let deps: ClientHistoryDeps;

beforeEach(() => {
  // Only the clock: both the bind and the event stamps read `Date.now()`, and
  // the ordering these cases assert is the ordering of those stamps.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  const backend = createMemoryStateBackend();
  deps = { backend, stream: createSessionEventStream({ backend }), logger: makeLogger() };
});
afterEach(() => vi.useRealTimers());

/** A session of `CLIENT`'s, bound at `at` and holding `bodies`, one ms apart. */
async function session(sessionId: string, at: number, bodies: SessionEventBody[]): Promise<void> {
  vi.setSystemTime(at);
  await bindClientSession(deps, sessionId, CLIENT);
  for (const [i, body] of bodies.entries()) {
    vi.setSystemTime(at + i + 1);
    deps.stream.append(sessionId, body);
  }
  await deps.stream.flush(sessionId);
}

const said = (text: string): SessionEventBody => ({ type: "userTranscript.committed", text });
const replied = (text: string): SessionEventBody => ({ type: "agentTranscript.committed", text });

describe("loadClientHistory", () => {
  test("the client's prior sessions, OLDEST first, never the session being started", async () => {
    await session("s1", T0, [said("set a timer"), replied("Done.")]);
    await session("s2", T0 + 1000, [said("and the weather?"), replied("Sunny.")]);
    await session("now", T0 + 2000, [said("this one is resuming")]);

    const events = await loadClientHistory(deps, { clientId: CLIENT, excludeSessionId: "now" });

    expect(historyFromEvents(events).messages.map((m) => m.content)).toEqual([
      "set a timer",
      "Done.",
      "and the weather?",
      "Sunny.",
    ]);
  });

  test("the budget is spent NEWEST first, and the session it runs out in keeps its END", async () => {
    await session("old", T0, [said("x".repeat(50))]);
    await session("mid", T0 + 1000, [said("aaaa"), said("bbbb"), said("cccc")]);
    await session("new", T0 + 2000, [said("dddd")]);

    const events = await loadClientHistory(deps, {
      clientId: CLIENT,
      excludeSessionId: "none",
      budgetChars: 12,
    });

    // 4 for "dddd", then 8 of `mid`'s 12 — its last two lines — and `old` never read.
    expect(historyFromEvents(events).messages.map((m) => m.content)).toEqual([
      "bbbb",
      "cccc",
      "dddd",
    ]);
  });

  test("`since` drops whole sessions whose last event is older, and older events of one straddling it", async () => {
    await session("stale", T0, [said("long ago")]);
    await session("straddle", T0 + 1000, [said("before"), said("after")]);

    const events = await loadClientHistory(deps, {
      clientId: CLIENT,
      excludeSessionId: "none",
      since: T0 + 1002,
    });

    expect(historyFromEvents(events).messages.map((m) => m.content)).toEqual(["after"]);
  });

  test("a backend with no client log answers nothing, which is the platform's case", async () => {
    const {
      bindClient: _b,
      clientSessions: _c,
      sessionClient: _s,
      ...bare
    } = createMemoryStateBackend();
    const plain: SessionStateBackend = bare;
    const none = { ...deps, backend: plain };
    await bindClientSession(none, "s1", CLIENT);
    expect(await loadClientHistory(none, { clientId: CLIENT, excludeSessionId: "x" })).toEqual([]);
    expect(await readClientTranscript(none, CLIENT)).toEqual({ sessions: [], supported: false });
  });

  test("a failing read is a warning and answers what it had", async () => {
    const failing: SessionStateBackend = {
      ...createMemoryStateBackend(),
      clientSessions: () => Promise.reject(new Error("db down")),
    };
    const logger = makeLogger();
    const events = await loadClientHistory(
      { ...deps, backend: failing, logger },
      { clientId: CLIENT, excludeSessionId: "x" },
    );
    expect(events).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      "Client history not loaded",
      expect.objectContaining({ error: "db down" }),
    );
  });
});

describe("bindClientSession", () => {
  test("a failed bind is a warning and answers its cause: the caller fails the start", async () => {
    const logger = makeLogger();
    const cause = new Error("no table");
    const bindClient = vi.fn(() => Promise.reject(cause));
    const failing: SessionStateBackend = { ...createMemoryStateBackend(), bindClient };
    const bound = await bindClientSession(
      { ...deps, backend: failing, logger },
      "session-1",
      CLIENT,
    );
    expect(bound).toEqual({ bound: false, cause });
    // Not a connection error: not retried.
    expect(bindClient).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      "Session not bound to its client",
      expect.objectContaining({ error: "no table" }),
    );
  });

  /** A postgres.js-shaped connection error. */
  const dropped = (code: string): Error => Object.assign(new Error(`write ${code}`), { code });

  test.each(["CONNECT_TIMEOUT", "ETIMEDOUT"])(
    "a %s is not retried: the attempt already spent a whole timeout",
    async (code) => {
      const cause = dropped(code);
      const bindClient = vi.fn(() => Promise.reject(cause));
      const backend: SessionStateBackend = { ...createMemoryStateBackend(), bindClient };
      const outcome = await bindClientSession(
        { ...deps, backend, logger: makeLogger() },
        "session-1",
        CLIENT,
      );
      expect(outcome).toEqual({ bound: false, cause });
      expect(bindClient).toHaveBeenCalledTimes(1);
    },
  );

  test.each(["CONNECTION_CLOSED", "ECONNRESET"])(
    "a transient %s is retried, and a retry that lands binds the session",
    async (code) => {
      vi.useFakeTimers();
      const backend = createMemoryStateBackend();
      const real = backend.bindClient?.bind(backend);
      let calls = 0;
      backend.bindClient = (sessionId, clientId) => {
        calls++;
        return calls < 3
          ? Promise.reject(dropped(code))
          : (real?.(sessionId, clientId) ?? Promise.resolve());
      };
      const logger = makeLogger();
      const pending = bindClientSession({ ...deps, backend, logger }, "session-1", CLIENT);
      await vi.runAllTimersAsync();
      expect(await pending).toEqual({ bound: true });
      expect(calls).toBe(3);
      expect(await backend.sessionClient?.("session-1")).toBe(CLIENT);
      expect(logger.warn).not.toHaveBeenCalled();
    },
  );

  test("a connection error that outlasts the retries answers it as the cause", async () => {
    vi.useFakeTimers();
    const cause = dropped("CONNECTION_CLOSED");
    const bindClient = vi.fn(() => Promise.reject(cause));
    const backend: SessionStateBackend = { ...createMemoryStateBackend(), bindClient };
    const logger = makeLogger();
    const pending = bindClientSession({ ...deps, backend, logger }, "session-1", CLIENT);
    await vi.runAllTimersAsync();
    expect(await pending).toEqual({ bound: false, cause });
    expect(bindClient).toHaveBeenCalledTimes(1 + SESSION_START_RETRY_DELAYS_MS.length);
    expect(logger.warn).toHaveBeenCalledWith(
      "Session not bound to its client",
      expect.objectContaining({ code: "CONNECTION_CLOSED" }),
    );
  });
});

describe("mayResumeSession — transient connection errors", () => {
  test("the owner read is retried rather than costing the client its conversation", async () => {
    vi.useFakeTimers();
    await bindClientSession(deps, "owned", CLIENT);
    const { backend } = deps;
    const real = backend.sessionClient?.bind(backend);
    let calls = 0;
    backend.sessionClient = (sessionId) => {
      calls++;
      return calls === 1
        ? Promise.reject(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }))
        : (real?.(sessionId) ?? Promise.resolve(undefined));
    };
    const pending = mayResumeSession(deps, "owned", CLIENT);
    await vi.runAllTimersAsync();
    expect(await pending).toBe(true);
    expect(calls).toBe(2);
  });
});

describe("unboundSessionError", () => {
  test("names the cause's code and message, and carries the cause", () => {
    const cause = Object.assign(new Error("Connection terminated"), { code: "CONNECTION_CLOSED" });
    const err = unboundSessionError(cause);
    expect(err.message).toBe(
      "the session could not be bound to its client (CONNECTION_CLOSED: Connection terminated)",
    );
    expect(err.cause).toBe(cause);
  });

  test("does not repeat a code the message already names", () => {
    const err = unboundSessionError(
      Object.assign(new Error("write CONNECTION_CLOSED"), { code: "CONNECTION_CLOSED" }),
    );
    expect(err.message).toBe(
      "the session could not be bound to its client (write CONNECTION_CLOSED)",
    );
  });
});

describe("mayResumeSession", () => {
  test("only the client a session is bound to may resume it", async () => {
    await bindClientSession(deps, "s1", CLIENT);
    expect(await mayResumeSession(deps, "s1", CLIENT)).toBe(true);
    expect(await mayResumeSession(deps, "s1", "hallway")).toBe(false);
    // Naming no client is not naming its owner.
    expect(await mayResumeSession(deps, "s1", undefined)).toBe(false);
  });

  test("this process's owner is checked before the durable bind lands, or when it failed", async () => {
    // Recorded synchronously when the socket that opened it named a client; the
    // backend never bound it (a bind in flight, or one that failed).
    setSessionClient("live-unbound", CLIENT);
    expect(await mayResumeSession(deps, "live-unbound", "hallway")).toBe(false);
    expect(await mayResumeSession(deps, "live-unbound", undefined)).toBe(false);
    expect(await mayResumeSession(deps, "live-unbound", CLIENT)).toBe(true);
  });

  test("an ANONYMOUS session (opened with no client, so never bound) resumes as it always did", async () => {
    // A client-naming session cannot be in this state: a failed bind fails its
    // start (`session-stream.ts`), so it never holds a conversation.
    deps.stream.append("anonymous", said("hello"));
    await deps.stream.flush("anonymous");
    expect(await mayResumeSession(deps, "anonymous", undefined)).toBe(true);
  });

  test("an UNBOUND session id resumes as it always did, whoever asks", async () => {
    expect(await mayResumeSession(deps, "never-bound", "hallway")).toBe(true);
    expect(await mayResumeSession(deps, "never-bound", undefined)).toBe(true);
  });

  test("a backend with no client log has no owner to check", async () => {
    const {
      bindClient: _b,
      clientSessions: _c,
      sessionClient: _s,
      ...bare
    } = createMemoryStateBackend();
    expect(await mayResumeSession({ backend: bare }, "s1", "hallway")).toBe(true);
  });

  test("an owner that cannot be read fails CLOSED, with a warning", async () => {
    const logger = makeLogger();
    const failing: SessionStateBackend = {
      ...createMemoryStateBackend(),
      sessionClient: () => Promise.reject(new Error("db down")),
    };
    expect(await mayResumeSession({ backend: failing, logger }, "s1", CLIENT)).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      "Session owner not read; not resuming",
      expect.objectContaining({ error: "db down" }),
    );
    // And a backend that binds but cannot say to whom cannot vouch for one.
    const { sessionClient: _s, ...mute } = createMemoryStateBackend();
    expect(await mayResumeSession({ backend: mute }, "s1", CLIENT)).toBe(false);
  });
});

describe("readClientTranscript", () => {
  beforeEach(async () => {
    await session("s1", T0, [
      said("what's the weather in Portland"),
      { type: "tool.called", toolCallId: "c1", toolName: "weather", args: { city: "Portland" } },
      { type: "tool.completed", toolCallId: "c1", result: '{"temp":12}' },
      replied("Twelve degrees."),
    ]);
    await session("s2", T0 + 1000, [said("thanks"), replied("Any time.")]);
  });

  test("sessions oldest first, as lines and settled tool calls with their arguments", async () => {
    const { sessions } = await readClientTranscript(deps, CLIENT);

    expect(sessions.map((s) => s.sessionId)).toEqual(["s1", "s2"]);
    expect(sessions[0]).toEqual({
      sessionId: "s1",
      startedAt: T0,
      lastEventIndex: 3,
      messages: [
        { role: "user", text: "what's the weather in Portland", at: T0 + 1 },
        { role: "assistant", text: "Twelve degrees.", at: T0 + 4 },
      ],
      tools: [{ name: "weather", args: { city: "Portland" }, result: '{"temp":12}', at: T0 + 3 }],
    });
  });

  test("a cursor reads only what came after it — the rest of its session, and every later one", async () => {
    const { sessions } = await readClientTranscript(deps, CLIENT, {
      afterEventIndex: { sessionId: "s1", index: 2 },
    });
    expect(sessions.map((s) => [s.sessionId, s.messages.map((m) => m.text)])).toEqual([
      ["s1", ["Twelve degrees."]],
      ["s2", ["thanks", "Any time."]],
    ]);
  });

  test("a cursor at a session's end leaves that session out, and an unknown cursor reads it all", async () => {
    const atEnd = await readClientTranscript(deps, CLIENT, {
      afterEventIndex: { sessionId: "s1", index: 3 },
    });
    expect(atEnd.sessions.map((s) => s.sessionId)).toEqual(["s2"]);
    const unknown = await readClientTranscript(deps, CLIENT, {
      afterEventIndex: { sessionId: "gone", index: 99 },
    });
    expect(unknown.sessions.map((s) => s.sessionId)).toEqual(["s1", "s2"]);
  });

  test("`since` filters events by when they were recorded", async () => {
    const { sessions } = await readClientTranscript(deps, CLIENT, { since: T0 + 1002 });
    expect(sessions.map((s) => [s.sessionId, s.messages.map((m) => m.text)])).toEqual([
      ["s2", ["Any time."]],
    ]);
  });
});

describe("eraseFromClientTranscript", () => {
  beforeEach(async () => {
    await session("s1", T0, [
      said("my sister Dana lives on Elm Street"),
      {
        type: "tool.called",
        toolCallId: "c1",
        toolName: "remember",
        args: { fact: "dana: Elm Street" },
      },
      { type: "tool.completed", toolCallId: "c1", result: '{"saved":"Dana, Elm Street"}' },
      replied("Got it, Dana is on Elm Street."),
    ]);
    await session("s2", T0 + 1000, [said("what's the weather"), replied("Sunny.")]);
    await deps.backend.bindClient?.("other", "someone-else");
    deps.stream.append("other", said("Dana is my neighbour"));
    await deps.stream.flush("other");
  });

  test("blanks every phrase, case-insensitively, in lines, tool args and results; shapes stay", async () => {
    const erased = await eraseFromClientTranscript(deps, CLIENT, ["dana", "Elm Street"]);
    expect(erased).toEqual({ events: 4, supported: true });

    const { sessions } = await readClientTranscript(deps, CLIENT);
    expect(sessions[0]?.messages.map((m) => m.text)).toEqual([
      "my sister [forgotten] lives on [forgotten]",
      "Got it, [forgotten] is on [forgotten].",
    ]);
    expect(sessions[0]?.tools).toEqual([
      {
        name: "remember",
        args: { fact: "[forgotten]: [forgotten]" },
        result: '{"saved":"[forgotten], [forgotten]"}',
        at: T0 + 3,
      },
    ]);
    expect(sessions[1]?.messages.map((m) => m.text)).toEqual(["what's the weather", "Sunny."]);
  });

  test("the next session's replayed history no longer holds the phrase", async () => {
    await eraseFromClientTranscript(deps, CLIENT, ["Elm Street"]);
    const events = await loadClientHistory(deps, { clientId: CLIENT, excludeSessionId: "new" });
    expect(JSON.stringify(events)).not.toMatch(/elm street/i);
    expect(historyFromEvents(events).messages.length).toBeGreaterThan(0);
  });

  test("never reaches another client's log, and never blanks structure", async () => {
    await eraseFromClientTranscript(deps, CLIENT, ["Dana", "user", "remember"]);
    const theirs = await deps.backend.readEvents("other", 0, 10);
    expect(theirs[0]?.json).toContain("Dana is my neighbour");
    const { sessions } = await readClientTranscript(deps, CLIENT);
    expect(sessions[0]?.messages[0]?.role).toBe("user");
    expect(sessions[0]?.tools[0]?.name).toBe("remember");
  });

  test("matches a phrase literally, quotes and regex characters included", async () => {
    await session("s3", T0 + 2000, [said('the code is "a.b*c" (old)')]);
    await eraseFromClientTranscript(deps, CLIENT, ['"a.b*c" (old)']);
    const { sessions } = await readClientTranscript(deps, CLIENT);
    expect(sessions.at(-1)?.messages[0]?.text).toBe("the code is [forgotten]");
  });

  test("a backend that cannot edit its log answers unsupported", async () => {
    const { rewriteEvents: _dropped, ...readOnly } = deps.backend;
    const result = await eraseFromClientTranscript({ ...deps, backend: readOnly }, CLIENT, [
      "Dana",
    ]);
    expect(result).toEqual({ events: 0, supported: false });
  });

  test("the step wrappers: erase through the published eraser, search the lines", async () => {
    const unpublish = publishClientTranscripts(deps);
    try {
      const hits = await stepSearchClientTranscript(CLIENT, "elm DANA");
      expect(hits.map((h) => [h.sessionId, h.text])).toEqual([
        ["s1", "Got it, Dana is on Elm Street."],
        ["s1", "my sister Dana lives on Elm Street"],
      ]);
      await expect(stepSearchClientTranscript(CLIENT, "  ")).resolves.toEqual([]);

      await expect(stepEraseFromClientTranscript(CLIENT, { contains: ["Dana"] })).resolves.toEqual({
        events: 4,
        supported: true,
      });
      await expect(stepSearchClientTranscript(CLIENT, "dana")).resolves.toEqual([]);
      await expect(stepEraseFromClientTranscript(CLIENT, { contains: ["ab"] })).rejects.toThrow(
        /at least 3 characters/,
      );
      await expect(stepEraseFromClientTranscript(CLIENT, { contains: [] })).rejects.toThrow(
        /at least one/,
      );
    } finally {
      unpublish();
    }
    await expect(stepEraseFromClientTranscript(CLIENT, { contains: ["Dana"] })).rejects.toThrow(
      /no session log/,
    );
  });
});

describe("publishClientTranscripts", () => {
  test("is what `stepClientTranscript` reads through, and only unpublishes its own", async () => {
    await session("s1", T0, [said("hello")]);
    const unpublishFirst = publishClientTranscripts(deps);
    const { sessions } = await stepClientTranscript(CLIENT);
    expect(sessions.map((s) => s.sessionId)).toEqual(["s1"]);

    // A second runtime publishes over it; disposing the first leaves the second.
    const other = createMemoryStateBackend();
    const unpublishSecond = publishClientTranscripts({
      backend: other,
      stream: createSessionEventStream({ backend: other }),
    });
    unpublishFirst();
    await expect(stepClientTranscript(CLIENT)).resolves.toEqual({ sessions: [], supported: true });
    unpublishSecond();
    await expect(stepClientTranscript(CLIENT)).rejects.toThrow(/no session log/);
  });
});

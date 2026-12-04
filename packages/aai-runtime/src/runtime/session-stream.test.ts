// Copyright 2026 the AAI authors. MIT license.

import { describe, expect, test, vi } from "vitest";
import { makeMockCore } from "../_session-test-utils.ts";
import {
  createResumeFindings,
  createSessionEventStream,
  SESSION_EVENT_READ_LIMIT,
  SessionRefusedError,
} from "../session/index.ts";
import { createMemoryStateBackend } from "../session-state/store.ts";
import type { SessionMemory } from "./session-memory.ts";
import { attachSessionStream, readAllEvents } from "./session-stream.ts";

const SID = "s-1";

describe("attachSessionStream", () => {
  test("a RESUME restores the conversation from the server's own log", async () => {
    const backend = createMemoryStateBackend();
    // A previous connection's session, on a process that is now gone.
    const before = createSessionEventStream({ backend });
    before.append(SID, { type: "userTranscript.committed", text: "my order is 4471" });
    before.append(SID, { type: "agentTranscript.committed", text: "Found it." });
    await before.flush(SID);

    const stream = createSessionEventStream({ backend });
    const core = makeMockCore();
    attachSessionStream(core, { stream, sessionId: SID, resumed: true });

    await core.start();

    expect(core.restoreHistory).toHaveBeenCalledWith(
      [
        { role: "user", content: "my order is 4471" },
        { role: "assistant", content: "Found it." },
      ],
      // The tool-call half, empty for a conversation that used none.
      [],
    );
  });

  test("a resume restores the TOOL CALLS interleaved through it, anchored", async () => {
    // Without these a resumed conversation comes back as plain dialogue with
    // every tool row missing, which reads as the agent having done less than it
    // did. The anchor is an INDEX into the messages of the same restore, built by
    // the same walk so the two cannot disagree.
    const backend = createMemoryStateBackend();
    const before = createSessionEventStream({ backend });
    before.append(SID, { type: "userTranscript.committed", text: "where is order 4471" });
    before.append(SID, {
      type: "tool.called",
      toolCallId: "c1",
      toolName: "lookup_order",
      args: { id: "4471" },
    });
    before.append(SID, { type: "tool.completed", toolCallId: "c1", result: '{"eta":"tue"}' });
    before.append(SID, { type: "agentTranscript.committed", text: "Tuesday." });
    await before.flush(SID);

    const stream = createSessionEventStream({ backend });
    const core = makeMockCore();
    attachSessionStream(core, { stream, sessionId: SID, resumed: true });

    await core.start();

    expect(core.restoreHistory).toHaveBeenCalledWith(
      [
        { role: "user", content: "where is order 4471" },
        // The result a later tool reads through `ctx.messages` — the same
        // history a live session gives it. Filtered off before the restore
        // reaches the CLIENT, which renders the tool row from the join below.
        {
          role: "tool",
          content: '{"eta":"tue"}',
          toolName: "lookup_order",
          toolCallId: "c1",
        },
        { role: "assistant", content: "Tuesday." },
      ],
      [
        {
          callId: "c1",
          name: "lookup_order",
          args: { id: "4471" },
          // The settled JOIN of the two live events, not the events themselves.
          status: "done",
          result: '{"eta":"tue"}',
          // It followed the user turn and PRECEDED the reply, which is the
          // interleaving an index preserves and a flat list would lose.
          afterMessageIndex: 0,
        },
      ],
    );
  });

  test("a call with no completion stays PENDING", async () => {
    // It may genuinely have been in flight when the process died; reporting it as
    // done would invent a result.
    const backend = createMemoryStateBackend();
    const before = createSessionEventStream({ backend });
    before.append(SID, {
      type: "tool.called",
      toolCallId: "c9",
      toolName: "charge_card",
      args: {},
    });
    await before.flush(SID);

    const stream = createSessionEventStream({ backend });
    const core = makeMockCore();
    attachSessionStream(core, { stream, sessionId: SID, resumed: true });

    await core.start();

    // Restored even with NO messages: a turn that died mid-chain still has a row
    // to render, and `-1` puts it ahead of the transcript.
    expect(core.restoreHistory).toHaveBeenCalledWith(
      [],
      [
        {
          callId: "c9",
          name: "charge_card",
          args: {},
          status: "pending",
          afterMessageIndex: -1,
        },
      ],
    );
  });

  test("the log CONTINUES after a resume rather than overwriting itself", async () => {
    const backend = createMemoryStateBackend();
    const before = createSessionEventStream({ backend });
    before.append(SID, { type: "userTranscript.committed", text: "first" });
    await before.flush(SID);

    const stream = createSessionEventStream({ backend });
    // `start` is what hydrates; a resumed session that appended before it would
    // otherwise restart at index 0. (An orphan `attachSessionStream` over a core
    // nobody started stood here, discarded on the next line — it read as setup
    // that mattered and affected nothing.)
    const core = makeMockCore();
    attachSessionStream(core, { stream, sessionId: SID, resumed: true });
    await core.start();

    stream.append(SID, { type: "userTranscript.committed", text: "second" });
    await stream.flush(SID);

    const page = await stream.read(SID, 0);
    expect(page.tail).toBe(2);
  });

  test("a FRESH session restores nothing and pays no read", async () => {
    const backend = createMemoryStateBackend();
    const stream = createSessionEventStream({ backend });
    const read = vi.spyOn(stream, "read");
    const core = makeMockCore();
    attachSessionStream(core, { stream, sessionId: SID, resumed: false });

    await core.start();

    expect(core.restoreHistory).not.toHaveBeenCalled();
    // A fresh session's log is empty, so the read could only answer nothing.
    expect(read).not.toHaveBeenCalled();
  });

  test("a resume with an empty log does not restore an empty conversation", async () => {
    const stream = createSessionEventStream({ backend: createMemoryStateBackend() });
    const core = makeMockCore();
    attachSessionStream(core, { stream, sessionId: SID, resumed: true });

    await core.start();

    expect(core.restoreHistory).not.toHaveBeenCalled();
  });

  test("the underlying start still runs, and after the restore", async () => {
    const order: string[] = [];
    const backend = createMemoryStateBackend();
    const before = createSessionEventStream({ backend });
    before.append(SID, { type: "userTranscript.committed", text: "hi" });
    await before.flush(SID);

    const core = makeMockCore({
      restoreHistory: vi.fn(() => order.push("restore")),
      start: vi.fn(() => {
        order.push("start");
        return Promise.resolve();
      }),
    });
    attachSessionStream(core, {
      stream: createSessionEventStream({ backend }),
      sessionId: SID,
      resumed: true,
    });

    await core.start();

    // Inside the `session.start()` window and before the session is ready, so no
    // tool can observe a session that has not got its conversation back.
    expect(order).toEqual(["restore", "start"]);
  });

  test("stop FLUSHES the pending batch", async () => {
    const backend = createMemoryStateBackend();
    const stream = createSessionEventStream({ backend });
    const core = makeMockCore();
    attachSessionStream(core, { stream, sessionId: SID, resumed: false });
    // Below the flush threshold and not a boundary, so nothing is written yet.
    stream.append(SID, { type: "speech.started" });

    await core.stop();

    await expect(backend.countEvents(SID)).resolves.toBe(1);
  });

  test("stop flushes even when the session stopped by FAILING", async () => {
    const backend = createMemoryStateBackend();
    const stream = createSessionEventStream({ backend });
    const core = makeMockCore({ stop: vi.fn(() => Promise.reject(new Error("provider died"))) });
    attachSessionStream(core, { stream, sessionId: SID, resumed: false });
    stream.append(SID, { type: "error.reported", code: "stt", message: "gone", fatal: true });

    await expect(core.stop()).rejects.toThrow("provider died");

    // The events leading up to a failure are the ones most worth having.
    await expect(backend.countEvents(SID)).resolves.toBe(1);
  });
});

describe("attachSessionStream — a client's prior sessions (`memory`)", () => {
  /** A memory whose `open` answers these prior sessions' events. */
  function priorMemory(backendSid: string, texts: string[]) {
    const backend = createMemoryStateBackend();
    const other = createSessionEventStream({ backend });
    for (const text of texts) other.append(backendSid, { type: "userTranscript.committed", text });
    const ended = vi.fn<SessionMemory["ended"]>(async () => undefined);
    const memory: SessionMemory = {
      open: async () => (await readAllEvents(other, backendSid)).slice(),
      refused: undefined,
      unbound: undefined,
      greeting: undefined,
      ended,
    };
    return { memory, ended };
  }

  test("a client session that could not be BOUND fails its start: nothing restored, nothing started", async () => {
    // Unbound, it would look anonymous to another process, and an anonymous
    // session is resumable by anyone naming its id (`mayResumeSession`).
    const { memory } = priorMemory("earlier", ["remind me at six"]);
    const core = makeMockCore();
    const startCore = core.start;
    attachSessionStream(core, {
      stream: createSessionEventStream({ backend: createMemoryStateBackend() }),
      sessionId: SID,
      resumed: false,
      memory: { ...memory, unbound: new Error("the session could not be bound to its client") },
    });

    await expect(core.start()).rejects.toThrow("could not be bound to its client");
    expect(core.restoreHistory).not.toHaveBeenCalled();
    expect(startCore).not.toHaveBeenCalled();
  });

  test("a client whose keys refuse the session is refused with the reason, before any provider", async () => {
    // `{ refuse }` from `RuntimeOptions.credentials` — the same refusal a
    // `sessionContext` makes, so the caller is told why.
    const { memory } = priorMemory("earlier", ["remind me at six"]);
    const core = makeMockCore();
    const startCore = core.start;
    attachSessionStream(core, {
      stream: createSessionEventStream({ backend: createMemoryStateBackend() }),
      sessionId: SID,
      resumed: false,
      memory,
      refused: "sign in again",
    });

    await expect(core.start()).rejects.toThrow(SessionRefusedError);
    await expect(core.start()).rejects.toMatchObject({ reason: "sign in again" });
    expect(startCore).not.toHaveBeenCalled();
  });

  test("a FRESH connect naming a client is seeded with its prior sessions", async () => {
    const { memory } = priorMemory("earlier", ["remind me at six"]);
    const core = makeMockCore();
    const findings = createResumeFindings();
    attachSessionStream(core, {
      stream: createSessionEventStream({ backend: createMemoryStateBackend() }),
      sessionId: SID,
      resumed: false,
      findings,
      memory,
    });

    await core.start();

    expect(core.restoreHistory).toHaveBeenCalledWith(
      [{ role: "user", content: "remind me at six" }],
      [],
    );
    // A client's history is not a resume finding: `?sessionId=` named nothing.
    expect(findings.any()).toBe(false);
  });

  test("a resume restores prior sessions THEN its own log, in ONE call, never doubled", async () => {
    const backend = createMemoryStateBackend();
    const before = createSessionEventStream({ backend });
    before.append(SID, { type: "userTranscript.committed", text: "mine" });
    await before.flush(SID);
    const { memory } = priorMemory("earlier", ["theirs"]);
    const core = makeMockCore();
    const findings = createResumeFindings();
    attachSessionStream(core, {
      stream: createSessionEventStream({ backend }),
      sessionId: SID,
      resumed: true,
      findings,
      memory,
    });

    await core.start();

    expect(core.restoreHistory).toHaveBeenCalledTimes(1);
    expect(core.restoreHistory).toHaveBeenCalledWith(
      [
        { role: "user", content: "theirs" },
        { role: "user", content: "mine" },
      ],
      [],
    );
    expect(findings.any()).toBe(true);
  });

  test("stop tells the memory AFTER the flush, with the last index written", async () => {
    const backend = createMemoryStateBackend();
    const stream = createSessionEventStream({ backend });
    const { memory, ended } = priorMemory("earlier", []);
    const core = makeMockCore();
    attachSessionStream(core, { stream, sessionId: SID, resumed: false, memory });
    stream.append(SID, { type: "speech.started" });
    stream.append(SID, { type: "speech.started" });
    let storedWhenTold = -1;
    ended.mockImplementation(async () => {
      storedWhenTold = await backend.countEvents(SID);
    });

    await core.stop();

    expect(ended).toHaveBeenCalledWith(1, []);
    await vi.waitFor(() => expect(storedWhenTold).toBe(2));
  });

  test("the memory is handed the transcript from MEMORY: a resume's own log, then what this process said", async () => {
    const backend = createMemoryStateBackend();
    const before = createSessionEventStream({ backend });
    before.append(SID, { type: "userTranscript.committed", text: "earlier" });
    await before.flush(SID);
    const { memory, ended } = priorMemory("other", []);
    const core = makeMockCore();
    const stream = createSessionEventStream({ backend });
    attachSessionStream(core, { stream, sessionId: SID, resumed: true, memory });
    await core.start();
    stream.append(SID, { type: "agentTranscript.committed", text: "now" });
    // The backend is not consulted on the way out: the lines are already held.
    backend.readEvents = () => Promise.reject(new Error("store down"));

    await core.stop();

    expect(ended).toHaveBeenCalledWith(1, [
      { role: "user", text: "earlier", at: expect.any(Number) },
      { role: "assistant", text: "now", at: expect.any(Number) },
    ]);
  });

  test("a second stop — a superseded reconnect plus its socket closing — tells the memory ONCE", async () => {
    const { memory, ended } = priorMemory("earlier", []);
    const core = makeMockCore();
    attachSessionStream(core, {
      stream: createSessionEventStream({ backend: createMemoryStateBackend() }),
      sessionId: SID,
      resumed: false,
      memory,
    });
    await core.stop();
    await core.stop();
    expect(ended).toHaveBeenCalledTimes(1);
  });

  test("a session that recorded nothing ends at -1", async () => {
    const { memory, ended } = priorMemory("earlier", []);
    const core = makeMockCore();
    attachSessionStream(core, {
      stream: createSessionEventStream({ backend: createMemoryStateBackend() }),
      sessionId: SID,
      resumed: false,
      memory,
    });
    await core.stop();
    expect(ended).toHaveBeenCalledWith(-1, []);
  });
});

describe("readAllEvents", () => {
  test("pages through a log longer than one read", async () => {
    const stream = createSessionEventStream({ backend: createMemoryStateBackend() });
    const total = SESSION_EVENT_READ_LIMIT + 7;
    for (let i = 0; i < total; i++) {
      stream.append(SID, { type: "userTranscript.committed", text: `m${i}` });
    }

    const events = await readAllEvents(stream, SID);

    expect(events).toHaveLength(total);
    expect(events.at(-1)).toMatchObject({ text: `m${total - 1}` });
  });

  test("a session emitting while the read runs cannot keep the loop going", async () => {
    const stream = createSessionEventStream({ backend: createMemoryStateBackend() });
    for (let i = 0; i < 3; i++) stream.append(SID, { type: "speech.started" });

    const events = await readAllEvents(stream, SID);

    // Bounded by the first read's tail: anything appended after is by definition
    // not part of the conversation being restored.
    expect(events).toHaveLength(3);
  });
});

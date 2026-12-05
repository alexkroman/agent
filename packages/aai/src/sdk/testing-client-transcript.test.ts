// Copyright 2026 the AAI authors. MIT license.

import { afterEach, describe, expect, test } from "vitest";
import { stepClientTranscript } from "./step-client-transcript.ts";
import {
  createTranscriptSession,
  type StubClientTranscript,
  stubClientTranscript,
} from "./testing-client-transcript.ts";

let stub: StubClientTranscript | undefined;
afterEach(() => stub?.restore());

const session = (sessionId: string) => ({
  sessionId,
  startedAt: 1,
  lastEventIndex: 0,
  messages: [{ role: "assistant" as const, text: "done", at: 1 }],
  tools: [],
});

describe("stubClientTranscript", () => {
  test("every client has said nothing by default, and each read is recorded", async () => {
    stub = stubClientTranscript();
    await expect(stepClientTranscript("porch", { since: 5 })).resolves.toEqual({
      sessions: [],
      supported: true,
    });
    expect(stub.calls).toEqual([{ clientId: "porch", options: { since: 5 } }]);
  });

  test("answers a fixed transcript, or one computed per call", async () => {
    stub = stubClientTranscript(({ clientId }) => ({ sessions: [session(`${clientId}-1`)] }));
    const { sessions } = await stepClientTranscript("porch");
    expect(sessions.map((s) => s.sessionId)).toEqual(["porch-1"]);
  });

  test("supported defaults to true, and false pins a backend that keeps no client log", async () => {
    stub = stubClientTranscript({ sessions: [], supported: false });
    await expect(stepClientTranscript("porch")).resolves.toEqual({
      sessions: [],
      supported: false,
    });
  });

  test("restore unpublishes, so a step outside the stub has no reader", async () => {
    stubClientTranscript({ sessions: [session("s")] }).restore();
    await expect(stepClientTranscript("porch")).rejects.toThrow(/no session log/);
  });
});

describe("createTranscriptSession", () => {
  test("an empty session: no lines, no tools, cursor -1, a fixed start", () => {
    expect(createTranscriptSession({ sessionId: "s1" })).toEqual({
      sessionId: "s1",
      startedAt: Date.UTC(2026, 0, 1),
      lastEventIndex: -1,
      messages: [],
      tools: [],
    });
  });

  test("untimed lines are a second apart from the start; a timed one resets the clock", () => {
    const session = createTranscriptSession({
      sessionId: "s1",
      startedAt: 10_000,
      messages: [
        { role: "user", text: "a" },
        { role: "assistant", text: "b" },
        { role: "user", text: "c", at: 50_000 },
        { role: "assistant", text: "d" },
      ],
    });
    expect(session.messages.map((m) => m.at)).toEqual([10_000, 11_000, 50_000, 51_000]);
    expect(session.lastEventIndex).toBe(3);
  });

  test("starts at its first line's time, counts tools in the cursor, and an explicit cursor wins", () => {
    const tool = { name: "lookup", args: {}, result: "{}", at: 7000 };
    const session = createTranscriptSession({
      sessionId: "s1",
      messages: [{ role: "user", text: "a", at: 5000 }],
      tools: [tool],
    });
    expect([session.startedAt, session.lastEventIndex, session.tools]).toEqual([5000, 1, [tool]]);
    expect(createTranscriptSession({ sessionId: "s1", lastEventIndex: 41 }).lastEventIndex).toBe(
      41,
    );
  });

  test("is what stubClientTranscript answers with, unchanged", async () => {
    const built = createTranscriptSession({
      sessionId: "s1",
      messages: [{ role: "user", text: "hi" }],
    });
    stub = stubClientTranscript({ sessions: [built] });
    expect((await stepClientTranscript("kitchen")).sessions).toEqual([built]);
  });
});

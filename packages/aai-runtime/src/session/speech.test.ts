// Copyright 2026 the AAI authors. MIT license.
// The session half of `speech.say`/`interrupt` over a scripted transport: what
// reaches the transport, what `done` settles when it cannot, and that
// `interrupt()` is the client's cancel and nothing else.

import type { AnnouncementHandle } from "@alexkroman1/aai";
import { describe, expect, test, vi } from "vitest";
import { ASSEMBLYAI_S2S_CAPABILITIES } from "../transports/capabilities.ts";
import type { SpokenLine, SpokenLineOutcome, Transport } from "../transports/types.ts";
import { createSpeechVerbs, type SessionVerbs, speechDirectory } from "./speech.ts";

/** A transport with the two speech verbs scripted, and every other verb inert. */
function transport(overrides: Partial<Transport> = {}): Transport {
  return {
    // The flags follow the verbs scripted, as a real transport's do.
    capabilities: {
      ...ASSEMBLYAI_S2S_CAPABILITIES,
      say: overrides.speakLine !== undefined,
      replyState: overrides.isReplying !== undefined,
    },
    start: async () => undefined,
    stop: async () => undefined,
    sendUserAudio: () => undefined,
    sendToolResult: () => undefined,
    cancelReply: () => undefined,
    ...overrides,
  };
}

/** A `speakLine` that holds each line until the spec settles it. */
function heldSpeakLine() {
  const lines: { text: string; line: SpokenLine; settle: (o: SpokenLineOutcome) => void }[] = [];
  const speakLine = vi.fn(
    (text: string, line: SpokenLine) =>
      new Promise<SpokenLineOutcome>((settle) => {
        lines.push({ text, line, settle });
      }),
  );
  return { speakLine, lines };
}

function verbs(t: Transport, state: { stopped?: boolean } = {}) {
  const cancel = vi.fn();
  const speech = createSpeechVerbs({
    transport: t,
    stopped: () => state.stopped === true,
    cancel,
  });
  return { speech, cancel };
}

describe("say", () => {
  test("hands the trimmed text to the transport and settles with its outcome", async () => {
    const held = heldSpeakLine();
    const { speech } = verbs(transport({ speakLine: held.speakLine }));
    const handle = speech.say("  Your timer is done.  ");

    expect(held.lines.map((l) => l.text)).toEqual(["Your timer is done."]);
    held.lines[0]?.settle("played");
    await expect(handle.done).resolves.toBe("played");
  });

  test("interruptible and record reach the transport, defaulting to true", () => {
    const held = heldSpeakLine();
    const { speech } = verbs(transport({ speakLine: held.speakLine }));
    speech.say("Default.");
    speech.say("Held.", { interruptible: false, record: false });
    expect(held.lines.map(({ line }) => [line.interruptible, line.record])).toEqual([
      [true, true],
      [false, false],
    ]);
  });

  test("a transport without the `say` capability settles DROPPED, and says nothing per line", async () => {
    // The absence is said ONCE, at session start, from the capability row
    // (`reportSessionCapabilities`), never as a degraded branch here.
    const { speech } = verbs(transport());
    await expect(speech.say("one").done).resolves.toBe("dropped");
    await expect(speech.say("two").done).resolves.toBe("dropped");
  });

  test("the capability, not the verb's presence, decides", async () => {
    const held = heldSpeakLine();
    const t = transport({ speakLine: held.speakLine });
    const { speech } = verbs({ ...t, capabilities: { ...t.capabilities, say: false } });
    await expect(speech.say("one").done).resolves.toBe("dropped");
    expect(held.lines).toEqual([]);
  });

  test("blank text and a stopped session settle DROPPED without reaching the transport", async () => {
    const held = heldSpeakLine();
    const state = { stopped: false };
    const { speech } = verbs(transport({ speakLine: held.speakLine }), state);
    await expect(speech.say("   ").done).resolves.toBe("dropped");
    state.stopped = true;
    await expect(speech.say("Hello.").done).resolves.toBe("dropped");
    expect(held.speakLine).not.toHaveBeenCalled();
  });

  test("a transport that breaks the never-rejects contract still settles DROPPED", async () => {
    const { speech } = verbs(
      transport({ speakLine: () => Promise.reject(new Error("socket gone")) }),
    );
    await expect(speech.say("Hello.").done).resolves.toBe("dropped");
  });

  test("{ interrupt: true } cuts the agent BEFORE the line is queued", () => {
    const order: string[] = [];
    const { speech, cancel } = verbs(
      transport({
        isReplying: () => true,
        speakLine: (text) => {
          order.push(`speak:${text}`);
          return Promise.resolve("played");
        },
      }),
    );
    cancel.mockImplementation(() => order.push("cancel"));
    speech.say("Now.", { interrupt: true });
    expect(order).toEqual(["cancel", "speak:Now."]);
  });

  test("the handle takes back a QUEUED line through its signal, without cutting anything", () => {
    const held = heldSpeakLine();
    const { speech, cancel } = verbs(transport({ speakLine: held.speakLine }));
    const handle = speech.say("Later.");
    handle.interrupt();
    expect(held.lines[0]?.line.signal.aborted).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
  });

  test("the handle cuts a PLAYING line with the session's interrupt", () => {
    const held = heldSpeakLine();
    const { speech, cancel } = verbs(transport({ speakLine: held.speakLine }));
    const handle = speech.say("Now playing.");
    held.lines[0]?.line.onStart();
    handle.interrupt();
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(held.lines[0]?.line.signal.aborted).toBe(false);
  });

  test("the handle is inert once the line has settled", async () => {
    const held = heldSpeakLine();
    const { speech, cancel } = verbs(transport({ speakLine: held.speakLine }));
    const handle = speech.say("Done.");
    held.lines[0]?.line.onStart();
    held.lines[0]?.settle("played");
    await handle.done;
    handle.interrupt();
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe("interrupt", () => {
  test("is the client cancel while the agent is replying", () => {
    const { speech, cancel } = verbs(transport({ isReplying: () => true }));
    expect(speech.interrupt()).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test("answers false, and cancels nothing, while the agent is silent", () => {
    const { speech, cancel } = verbs(transport({ isReplying: () => false }));
    expect(speech.interrupt()).toBe(false);
    expect(cancel).not.toHaveBeenCalled();
  });

  test("a transport that cannot tell (S2S) is interrupted blind", () => {
    const { speech, cancel } = verbs(transport());
    expect(speech.interrupt()).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test("answers false once the session has stopped", () => {
    const { speech, cancel } = verbs(transport({ isReplying: () => true }), { stopped: true });
    expect(speech.interrupt()).toBe(false);
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe("speechDirectory", () => {
  function session(): SessionVerbs {
    return {
      say: vi.fn(() => ({ done: Promise.resolve("played" as const), interrupt: vi.fn() })),
      interrupt: vi.fn(() => true),
      announce: vi.fn((): AnnouncementHandle | false => ({
        done: Promise.resolve("told" as const),
      })),
    };
  }

  test("live() is undefined for an id no live session holds", () => {
    const directory = speechDirectory(new Map());
    expect(directory.live("gone")).toBeUndefined();
  });

  test("of() resolves the session at each CALL, so it follows a resume", () => {
    const sessions = new Map<string, ReturnType<typeof session>>();
    const directory = speechDirectory(sessions);
    const speech = directory.of("s-1");
    const first = session();
    const resumed = session();

    sessions.set("s-1", first);
    speech.say("One.");
    sessions.set("s-1", resumed);
    speech.say("Two.");

    expect(first.say).toHaveBeenCalledWith("One.", undefined);
    expect(resumed.say).toHaveBeenCalledWith("Two.", undefined);
  });

  test("an ended session answers as a stopped one: DROPPED, and interrupt false", async () => {
    const directory = speechDirectory(new Map());
    const speech = directory.of("gone");
    await expect(speech.say("Hello?").done).resolves.toBe("dropped");
    expect(speech.interrupt()).toBe(false);
    expect(speech.announce("Tell them.")).toBe(false);
    expect(directory.announce("gone", "Tell them.")).toBe(false);
  });

  test("a held speech's announce reaches the session's, trimmed, and follows a resume", () => {
    const sessions = new Map<string, ReturnType<typeof session>>();
    const speech = speechDirectory(sessions).of("s-1");
    const first = session();
    const resumed = session();

    sessions.set("s-1", first);
    expect(speech.announce("  Their report is ready.  ")).not.toBe(false);
    sessions.set("s-1", resumed);
    speech.announce("Their alert fired.");

    expect(first.announce).toHaveBeenCalledWith("Their report is ready.");
    expect(resumed.announce).toHaveBeenCalledWith("Their alert fired.");
  });

  test("announce answers the session's own false (S2S, stopped)", () => {
    const refusing = { ...session(), announce: vi.fn((): AnnouncementHandle | false => false) };
    const speech = speechDirectory(new Map([["s-1", refusing]])).of("s-1");
    expect(speech.announce("Tell them.")).toBe(false);
  });

  test("a blank instruction is false and never reaches the session", () => {
    const live = session();
    const speech = speechDirectory(new Map([["s-1", live]])).live("s-1");
    expect(speech?.announce("   ")).toBe(false);
    expect(live.announce).not.toHaveBeenCalled();
  });
});

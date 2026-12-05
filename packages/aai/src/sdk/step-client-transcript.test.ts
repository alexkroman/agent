// Copyright 2026 the AAI authors. MIT license.

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CLIENT_TRANSCRIPT_UNAVAILABLE_MESSAGE,
  type ClientTranscriptReader,
  publishClientTranscriptEraser,
  publishClientTranscriptReader,
  publishedClientTranscriptEraser,
  publishedClientTranscriptReader,
  stepClientTranscript,
  stepEraseFromClientTranscript,
  stepSearchClientTranscript,
  stubClientTranscriptEraser,
} from "./step-client-transcript.ts";
import { FatalError } from "./step-error-classes.ts";

afterEach(() => {
  publishClientTranscriptReader(undefined);
  publishClientTranscriptEraser(undefined);
});

describe("stepClientTranscript", () => {
  test("hands the published reader the client and the options, and answers what it read", async () => {
    const transcript = {
      sessions: [
        {
          sessionId: "s1",
          startedAt: 1,
          lastEventIndex: 4,
          messages: [{ role: "user" as const, text: "hi", at: 2 }],
          tools: [],
        },
      ],
      supported: true,
    };
    const reader = vi.fn<ClientTranscriptReader>(async () => transcript);
    publishClientTranscriptReader(reader);
    const cursor = { sessionId: "s0", index: 9 };

    await expect(stepClientTranscript("kitchen", { afterEventIndex: cursor })).resolves.toBe(
      transcript,
    );
    expect(reader).toHaveBeenCalledWith("kitchen", { afterEventIndex: cursor });
  });

  test("defaults the options to none", async () => {
    const reader = vi.fn<ClientTranscriptReader>(async () => ({ sessions: [], supported: true }));
    publishClientTranscriptReader(reader);
    await stepClientTranscript("kitchen");
    expect(reader).toHaveBeenCalledWith("kitchen", {});
  });

  test("with nothing published it is FATAL, naming the fix", async () => {
    const err = await stepClientTranscript("kitchen").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FatalError);
    expect((err as Error).message).toBe(CLIENT_TRANSCRIPT_UNAVAILABLE_MESSAGE);
  });

  test("a malformed client id is refused before the reader is asked", async () => {
    const reader = vi.fn<ClientTranscriptReader>(async () => ({ sessions: [], supported: true }));
    publishClientTranscriptReader(reader);
    await expect(stepClientTranscript("a b")).rejects.toBeInstanceOf(FatalError);
    expect(reader).not.toHaveBeenCalled();
  });

  test("the slot is global, so a second copy of this module reads the same reader", () => {
    const reader: ClientTranscriptReader = async () => ({ sessions: [], supported: true });
    publishClientTranscriptReader(reader);
    const slot = Symbol.for("@alexkroman1/aai.clientTranscriptReader");
    expect((globalThis as Record<symbol, unknown>)[slot]).toBe(reader);
    expect(publishedClientTranscriptReader()).toBe(reader);
    publishClientTranscriptReader(undefined);
    expect(publishedClientTranscriptReader()).toBeUndefined();
  });
});

describe("stepEraseFromClientTranscript", () => {
  test("hands the published eraser the client and the TRIMMED phrases", async () => {
    const stub = stubClientTranscriptEraser({ events: 2 });
    await expect(
      stepEraseFromClientTranscript("kitchen", { contains: ["  Dana ", "Elm Street"] }),
    ).resolves.toEqual({ events: 2, supported: true });
    expect(stub.calls).toEqual([{ clientId: "kitchen", phrases: ["Dana", "Elm Street"] }]);
    stub.restore();
    expect(publishedClientTranscriptEraser()).toBeUndefined();
  });

  test("refuses a malformed client id, a short phrase and an empty list, all FATAL", async () => {
    const stub = stubClientTranscriptEraser();
    await expect(
      stepEraseFromClientTranscript("no spaces!", { contains: ["Dana"] }),
    ).rejects.toThrow(FatalError);
    await expect(
      stepEraseFromClientTranscript("kitchen", { contains: ["Dana", " ab "] }),
    ).rejects.toThrow(/at least 3 characters \("ab" has fewer\)/);
    await expect(stepEraseFromClientTranscript("kitchen", { contains: [] })).rejects.toThrow(
      /at least one is needed/,
    );
    expect(stub.calls).toEqual([]);
    stub.restore();
  });

  test("with nothing published it is FATAL, naming the fix", async () => {
    await expect(stepEraseFromClientTranscript("kitchen", { contains: ["Dana"] })).rejects.toThrow(
      CLIENT_TRANSCRIPT_UNAVAILABLE_MESSAGE,
    );
  });
});

describe("stepSearchClientTranscript", () => {
  const session = (sessionId: string, lines: [string, number][]) => ({
    sessionId,
    startedAt: 0,
    lastEventIndex: lines.length - 1,
    messages: lines.map(([text, at]) => ({ role: "user" as const, text, at })),
    tools: [],
  });

  test("every word, case-insensitive, anywhere in the line; newest first; capped", async () => {
    const reader = vi.fn<ClientTranscriptReader>(async () => ({
      sessions: [
        session("s1", [
          ["Call the plumber Tuesday", 1],
          ["the weather", 2],
        ]),
        session("s2", [["plumber said TUESDAY works", 3]]),
      ],
      supported: true,
    }));
    publishClientTranscriptReader(reader);

    const hits = await stepSearchClientTranscript("kitchen", "tuesday Plumber", { since: 5 });
    expect(hits.map((h) => [h.sessionId, h.text])).toEqual([
      ["s2", "plumber said TUESDAY works"],
      ["s1", "Call the plumber Tuesday"],
    ]);
    expect(reader).toHaveBeenCalledWith("kitchen", { since: 5 });
    await expect(
      stepSearchClientTranscript("kitchen", "plumber", { limit: 1 }),
    ).resolves.toHaveLength(1);
  });

  test("a blank query answers nothing without reading the log", async () => {
    const reader = vi.fn<ClientTranscriptReader>(async () => ({ sessions: [], supported: true }));
    publishClientTranscriptReader(reader);
    await expect(stepSearchClientTranscript("kitchen", "   ")).resolves.toEqual([]);
    expect(reader).not.toHaveBeenCalled();
  });
});

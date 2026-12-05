// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test, vi } from "vitest";
import { pinVoiceAudioSession } from "./_audio-session.ts";

describe("pinVoiceAudioSession", () => {
  test("pins an iOS audio session to play-and-record, so opening the mic switches nothing", () => {
    const audioSession = { type: "auto" };
    vi.stubGlobal("navigator", { ...globalThis.navigator, audioSession });
    try {
      pinVoiceAudioSession();
      expect(audioSession.type).toBe("play-and-record");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("does nothing where the Audio Session API, or navigator, is absent", () => {
    expect(() => pinVoiceAudioSession()).not.toThrow();
    vi.stubGlobal("navigator", undefined);
    try {
      expect(() => pinVoiceAudioSession()).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

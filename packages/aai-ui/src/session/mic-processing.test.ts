// @vitest-environment jsdom
// Copyright 2026 the AAI authors. MIT license.
/**
 * `micProcessing` through the real session: the caller's choice reaches the
 * `getUserMedia` call on both bring-ups (pre-connect and after `config`), a
 * getter is read again by the next connection, and a throwing getter falls
 * back to the defaults instead of losing the microphone.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AudioMockContext, installAudioMocks } from "../_react-test-utils.ts";
import {
  lastSocket,
  MockWebSocketConstructor,
  makeConfig,
  resetLastSocket,
} from "../_session-core-test-utils.ts";
import type { MicProcessing, VoiceSessionOptions } from "../types.ts";
import { createBrowserSession } from "./browser-session.ts";
import type { BrowserSession } from "./types.ts";

describe("BrowserSession micProcessing", () => {
  let core: BrowserSession | undefined;
  let audio: AudioMockContext;

  beforeEach(() => {
    resetLastSocket();
    sessionStorage.clear();
    audio = installAudioMocks();
  });

  afterEach(() => {
    core?.disconnect();
    core = undefined;
  });

  function session(options: Partial<VoiceSessionOptions>): BrowserSession {
    core = createBrowserSession({
      platformUrl: "ws://localhost:3000",
      WebSocket: MockWebSocketConstructor,
      ...options,
    });
    return core;
  }

  async function configured(current: BrowserSession): Promise<void> {
    lastSocket?.simulateOpen();
    lastSocket?.simulateMessage(makeConfig());
    await vi.waitFor(() => {
      if (!current.getSnapshot().recording) throw new Error("audio path not up yet");
    });
  }

  const opened = () => audio.lastAudioConstraints() as Record<string, unknown> | undefined;

  it.each([true, false])(
    "the chosen flags reach getUserMedia (preConnectAudio: %s)",
    async (preConnectAudio) => {
      const s = session({
        preConnectAudio,
        micProcessing: { voiceIsolation: true, noiseSuppression: true },
      });
      s.connect();
      await configured(s);
      expect(opened()).toMatchObject({
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
        voiceIsolation: true,
      });
    },
  );

  it("left unset, the mic opens with the defaults", async () => {
    const s = session({});
    s.connect();
    await configured(s);
    expect(opened()).toMatchObject({
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: false,
      voiceIsolation: false,
    });
  });

  it("a getter is asked again when the next conversation opens the mic", async () => {
    let current: MicProcessing = { autoGainControl: false };
    const s = session({ micProcessing: () => current });
    s.connect();
    await configured(s);
    expect(opened()?.autoGainControl).toBe(false);

    s.disconnect();
    current = { autoGainControl: true };
    s.connect();
    await configured(s);
    expect(opened()?.autoGainControl).toBe(true);
  });

  it("a getter that throws gets the defaults, and the mic still opens", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const s = session({
      micProcessing: () => {
        throw new Error("settings store unavailable");
      },
    });
    s.connect();
    await configured(s);
    expect(opened()?.voiceIsolation).toBe(false);
    expect(s.getSnapshot().error).toBeNull();
    expect(warn).toHaveBeenCalled();
  });
});

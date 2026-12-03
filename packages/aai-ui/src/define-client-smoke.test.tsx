// Copyright 2025 the AAI authors. MIT license.
// @vitest-environment jsdom

/** @jsxImportSource react */

// Wiring smoke test: unlike define-client.test.tsx this file does NOT mock
// createBrowserSession — the real mountClient() → session-core → WebSocket path runs,
// with only the socket constructor injected. The shared `MockWebSocket` never
// opens or errors on its own, so the socket stays CONNECTING throughout.

import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MockWebSocket, recordingWebSocketClass } from "./_session-core-test-utils.ts";
import { mountClient } from "./define-client.tsx";

describe("mountClient (unmocked session core)", () => {
  let container: HTMLElement;
  let sockets: MockWebSocket[];

  beforeEach(() => {
    // A mount with no `name` looks the display name up from `platformUrl`;
    // answered here so the lookup never dials `test.local` for real.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
    sockets = [];
    container = document.createElement("div");
    container.id = "app";
    document.body.appendChild(container);
  });

  afterEach(() => {
    document.body.textContent = "";
  });

  it("clicking the start button opens a socket to the /websocket endpoint", () => {
    using _handle = mountClient({
      target: "#app",
      platformUrl: "http://test.local",
      WebSocket: recordingWebSocketClass((socket) => {
        sockets.push(socket);
      }),
    });
    // The default shell mounts on the StartScreen; no socket yet.
    expect(sockets).toHaveLength(0);
    const button = container.querySelector("button");
    expect(button).toHaveTextContent(/^Start Conversation$/);

    act(() => {
      button?.click();
    });

    expect(sockets).toHaveLength(1);
    // The browser's own zone rides along by default.
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(sockets[0]?.url).toBe(`ws://test.local/websocket?tz=${encodeURIComponent(zone)}`);
  });

  it("forwards `timeZone` to the session — a zone, or `false` for none", () => {
    for (const timeZone of ["America/New_York", false] as const) {
      using handle = mountClient({
        target: "#app",
        platformUrl: "http://test.local",
        timeZone,
        WebSocket: recordingWebSocketClass((socket) => {
          sockets.push(socket);
        }),
      });
      act(() => {
        handle.session.start();
      });
      const tz = new URL(sockets.at(-1)?.url ?? "").searchParams.get("tz");
      expect(tz).toBe(timeZone === false ? null : timeZone);
    }
  });

  it("forwards `location` to the session, so the socket URL carries it", () => {
    // Picked through `ClientConfig` like `resumeSessionId`: a field declared on
    // the options and dropped at the mount would compile and send nothing.
    using handle = mountClient({
      target: "#app",
      platformUrl: "http://test.local",
      location: "Portland, Oregon",
      WebSocket: recordingWebSocketClass((socket) => {
        sockets.push(socket);
      }),
    });
    act(() => {
      handle.session.start();
    });
    expect(new URL(sockets[0]?.url ?? "").searchParams.get("location")).toBe("Portland, Oregon");
  });

  it("forwards `phone` to the session, so the socket URL carries it", () => {
    using handle = mountClient({
      target: "#app",
      platformUrl: "http://test.local",
      phone: "+15035550123",
      WebSocket: recordingWebSocketClass((socket) => {
        sockets.push(socket);
      }),
    });
    act(() => {
      handle.session.start();
    });
    expect(new URL(sockets[0]?.url ?? "").searchParams.get("phone")).toBe("+15035550123");
  });

  it("forwards `client` to the session, so the socket URL carries it", () => {
    using handle = mountClient({
      target: "#app",
      platformUrl: "http://test.local",
      client: "kitchen-speaker",
      WebSocket: recordingWebSocketClass((socket) => {
        sockets.push(socket);
      }),
    });
    act(() => {
      handle.session.start();
    });
    expect(new URL(sockets[0]?.url ?? "").searchParams.get("client")).toBe("kitchen-speaker");
  });
});

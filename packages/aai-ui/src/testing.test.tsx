// @vitest-environment jsdom
// Copyright 2026 the AAI authors. MIT license.
/**
 * `@alexkroman1/aai-ui/testing` as a consumer uses it: the REAL session hooks,
 * rendered under a `createTestSession()`'s own `wrapper`.
 */

import { act, renderHook } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { useSession } from "./context.ts";
import { useEvent } from "./hooks.ts";
import { createTestSession, type TestSession } from "./testing.ts";
import { useInbox } from "./use-inbox.ts";
import { useSessionId } from "./use-session-id.ts";

function wrapperFor(session: TestSession) {
  return session.wrapper;
}

describe("createTestSession", () => {
  test("dials what a real session would: a ws:// apiUrl for its platformUrl", () => {
    expect(createTestSession().getSnapshot().apiUrl).toBe("ws://localhost/websocket");
    const hosted = createTestSession({ identity: { platformUrl: "https://agents.example/a1/" } });
    expect(hosted.getSnapshot().apiUrl).toBe("wss://agents.example/a1/websocket");
  });

  test("starts idle and never started", () => {
    const { result } = renderHook(useSession, { wrapper: wrapperFor(createTestSession()) });
    expect(result.current).toMatchObject({
      state: "disconnected",
      started: false,
      running: false,
      messages: [],
      error: null,
    });
  });

  test("update moves what a mounted hook reads, and bumps contentVersion", () => {
    const session = createTestSession({ snapshot: { state: "listening" } });
    const { result } = renderHook(useSession, { wrapper: wrapperFor(session) });
    expect(result.current.state).toBe("listening");
    act(() => session.update({ state: "speaking" }));
    expect([result.current.state, result.current.contentVersion]).toEqual(["speaking", 1]);
  });

  test("records each call, and the lifecycle moves the flags a page reads", () => {
    const session = createTestSession();
    const { result } = renderHook(useSession, { wrapper: wrapperFor(session) });
    act(() => result.current.start());
    expect([result.current.started, result.current.running]).toEqual([true, true]);
    act(() => result.current.toggle());
    expect(result.current.running).toBe(false);
    act(() => result.current.sendText("hi", { connect: true }));
    act(() => result.current.setMicMuted(true));
    expect(result.current.micMuted).toBe(true);
    act(() => result.current.restart());
    expect(session.calls).toEqual([
      { method: "start", args: [] },
      { method: "toggle", args: [] },
      { method: "sendText", args: ["hi", { connect: true }] },
      { method: "setMicMuted", args: [true] },
      { method: "restart", args: [] },
      { method: "end", args: [] },
      { method: "start", args: [] },
    ]);
  });

  test("identity reaches useSessionId, read through the getter each time", () => {
    let id: string | undefined = "sess-1";
    const session = createTestSession({ identity: { sessionId: () => id } });
    const { result } = renderHook(useSessionId, { wrapper: wrapperFor(session) });
    expect(result.current).toBe("sess-1");
    id = "sess-2";
    act(() => session.update({}));
    expect(result.current).toBe("sess-2");
  });

  test("a custom event set on the snapshot reaches useEvent", () => {
    const session = createTestSession();
    const heard: unknown[] = [];
    renderHook(() => useEvent("order", (data) => heard.push(data)), {
      wrapper: wrapperFor(session),
    });
    act(() => session.update({ customEvents: [{ id: 1, event: "order", data: { total: 18 } }] }));
    expect(heard).toEqual([{ total: 18 }]);
  });

  test("useInbox mounts over it without a client and stays disconnected", () => {
    const { result, unmount } = renderHook(() => useInbox(), {
      wrapper: wrapperFor(createTestSession()),
    });
    expect(result.current.connected).toBe(false);
    unmount();
  });
});

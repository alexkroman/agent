// @vitest-environment jsdom
// Copyright 2026 the AAI authors. MIT license.
/**
 * `@alexkroman1/aai-ui/testing` as a consumer uses it: the REAL session hooks,
 * rendered under a `createTestSession()`'s own `wrapper`.
 */

import { act, render, renderHook } from "@testing-library/react";
import { createElement, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { browserLocation } from "./browser-location.ts";
import { useSession } from "./context.ts";
import { useEvent } from "./hooks.ts";
import {
  createTestSession,
  type GeolocationStub,
  stubGeolocation,
  type TestSession,
} from "./testing.ts";
import { type UseInboxOptions, useInbox } from "./use-inbox.ts";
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
    expect(() => createTestSession().inbox.deliver({ event: "x" })).toThrow(/no useInbox/);
    unmount();
  });
});

describe("createTestSession's inbox", () => {
  const identity = { clientId: () => "kitchen" };

  /** A page that shows each notice it hears, and whether its inbox is open. */
  function ReminderBanner() {
    const [heard, setHeard] = useState<string[]>([]);
    const { connected } = useInbox({
      onNotice: (notice) => setHeard((prev) => [...prev, String(notice.data?.text)]),
    });
    return createElement("p", null, `${connected ? "on" : "off"}: ${heard.join(", ") || "none"}`);
  }

  test("delivers through the real useInbox: acked and shown while idle", () => {
    const session = createTestSession({ identity });
    const page = render(createElement(ReminderBanner), { wrapper: session.wrapper });
    expect(page.container.textContent).toBe("on: none");
    let reply: string | undefined;
    act(() => {
      reply = session.inbox.deliver({ event: "reminder", data: { text: "plumber" } });
    });
    expect(reply).toBe("ack");
    expect(page.container.textContent).toBe("on: plumber");
    page.unmount();
  });

  test("busy while the session runs, so a reminder never talks over a reply", () => {
    const session = createTestSession({ identity, snapshot: { running: true } });
    const onNotice = vi.fn();
    renderHook(() => useInbox({ onNotice }), { wrapper: session.wrapper });
    expect(session.inbox.deliver({ id: "r1", event: "reminder" })).toBe("busy");
    expect(onNotice).not.toHaveBeenCalled();
    act(() => session.end());
    expect(session.inbox.deliver({ id: "r1", event: "reminder" })).toBe("ack");
    expect(onNotice).toHaveBeenCalledOnce();
  });

  test("a repeat is acked without reaching onNotice twice, even while busy", () => {
    const session = createTestSession({ identity });
    const onNotice = vi.fn();
    renderHook(() => useInbox({ onNotice }), { wrapper: session.wrapper });
    const pcm = new Uint8Array([1, 0, 2, 0]);
    expect(session.inbox.deliver({ id: "r1", event: "reminder", pcm })).toBe("ack");
    act(() => session.start());
    expect(session.inbox.deliver({ id: "r1", event: "reminder", pcm })).toBe("ack");
    expect(onNotice).toHaveBeenCalledOnce();
    expect(onNotice.mock.calls[0]?.[0]).toMatchObject({ id: "r1", event: "reminder", pcm });
  });

  test("the hook's own busy wins over the default", () => {
    const session = createTestSession({ identity, snapshot: { running: true } });
    renderHook(() => useInbox({ busy: () => false }), { wrapper: session.wrapper });
    expect(session.inbox.deliver({ event: "reminder" })).toBe("ack");
  });

  test("connected can be dropped and restored, and a dropped inbox receives nothing", () => {
    const session = createTestSession({ identity });
    const { result } = renderHook(() => useInbox(), { wrapper: session.wrapper });
    expect(result.current.connected).toBe(true);
    act(() => {
      session.inbox.connected = false;
    });
    expect(result.current.connected).toBe(false);
    expect(() => session.inbox.deliver({ event: "reminder" })).toThrow(/not connected/);
    act(() => {
      session.inbox.connected = true;
    });
    expect(result.current.connected).toBe(true);
  });

  test("options holds the last render's UseInboxOptions", () => {
    const session = createTestSession({ identity });
    expect(session.inbox.options).toBeUndefined();
    const initialProps: UseInboxOptions = { play: false };
    const { rerender } = renderHook((props: UseInboxOptions) => useInbox(props), {
      wrapper: session.wrapper,
      initialProps,
    });
    expect(session.inbox.options).toEqual({ play: false });
    rerender({ play: true, events: false });
    expect(session.inbox.options).toEqual({ play: true, events: false });
  });

  test("refuses audio a real inbox would refuse", () => {
    const session = createTestSession({ identity });
    renderHook(() => useInbox(), { wrapper: session.wrapper });
    expect(() => session.inbox.deliver({ event: "x", pcm: new Uint8Array([1, 2, 3]) })).toThrow(
      RangeError,
    );
    expect(session.inbox.deliver({ event: "x" })).toBe("ack");
  });

  test("inbox: false leaves useInbox on its real socket", () => {
    const sockets: string[] = [];
    vi.stubGlobal(
      "WebSocket",
      class {
        binaryType = "";
        constructor(url: string) {
          sockets.push(url);
        }
        addEventListener() {
          /* never opens */
        }
        close() {
          /* nothing to close */
        }
      },
    );
    try {
      const session = createTestSession({ identity, inbox: false });
      const { unmount } = renderHook(() => useInbox(), { wrapper: session.wrapper });
      expect(sockets).toEqual(["ws://localhost/inbox?client=kitchen&holder=holder-test"]);
      expect(() => session.inbox.deliver({ event: "x" })).toThrow(/inbox: false/);
      unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("stubGeolocation", () => {
  const stubs: GeolocationStub[] = [];
  const stub = (...args: Parameters<typeof stubGeolocation>) => {
    const geo = stubGeolocation(...args);
    stubs.push(geo);
    return geo;
  };
  afterEach(() => {
    for (const geo of stubs.splice(0).reverse()) geo.restore();
  });

  const query = () => navigator.permissions.query({ name: "geolocation" });

  test("replaces geolocation and permissions, and keeps the rest of navigator", async () => {
    const before = navigator;
    const userAgent = navigator.userAgent;
    stub("granted");
    expect(navigator).toBe(before);
    expect(navigator.userAgent).toBe(userAgent);
    expect((await query()).state).toBe("granted");
  });

  test("records each ask and answers only on cue", () => {
    const geo = stub("granted");
    const seen: unknown[] = [];
    navigator.geolocation.getCurrentPosition(
      (p) => seen.push([p.coords.latitude, p.coords.longitude, p.coords.accuracy]),
      (e) => seen.push(e.code),
      { timeout: 10 },
    );
    navigator.geolocation.getCurrentPosition(
      () => seen.push("ok"),
      (e) => seen.push(e.code),
    );
    expect(geo.asks).toEqual([{ timeout: 10 }, {}]);
    expect(seen).toEqual([]);
    geo.pending[0]?.ok(48.85, 2.35);
    geo.pending[0]?.fail(); // a second answer is ignored, as in a browser
    geo.pending[1]?.fail(3);
    expect(seen).toEqual([[48.85, 2.35, 10], 3]);
  });

  test("the permission can be changed, and a prompt follows its answer", async () => {
    const geo = stub("prompt");
    geo.permission = "denied";
    expect((await query()).state).toBe("denied");
    geo.permission = "prompt";
    navigator.geolocation.getCurrentPosition(() => undefined);
    geo.pending[0]?.ok(1, 2);
    expect(geo.permission).toBe("granted");
    geo.permission = "prompt";
    navigator.geolocation.getCurrentPosition(
      () => undefined,
      () => undefined,
    );
    geo.pending[1]?.fail(1);
    expect(geo.permission).toBe("denied");
  });

  test("'unsupported' removes the Permissions API; geolocation: false removes geolocation", () => {
    const geo = stub("unsupported", { geolocation: false });
    expect(navigator.permissions).toBeUndefined();
    expect(navigator.geolocation).toBeUndefined();
    geo.permission = "granted";
    expect(navigator.permissions).toBeDefined();
  });

  test("other permission names go to the API it replaced, or reject", async () => {
    stub("granted");
    await expect(navigator.permissions.query({ name: "notifications" })).rejects.toThrow(TypeError);
  });

  test("drives browserLocation end to end", async () => {
    const geo = stub("granted");
    const here = browserLocation();
    const done = here.refresh();
    await vi.waitFor(() => expect(geo.asks).toHaveLength(1));
    geo.pending[0]?.ok(48.8566, 2.3522);
    await done;
    expect(here.current()).toBe("48.8566,2.3522");
  });

  test("restore puts back exactly what navigator had, once", () => {
    const own = (key: string) => Object.getOwnPropertyDescriptor(navigator, key);
    const before = { geolocation: own("geolocation"), permissions: own("permissions") };
    const outer = stubGeolocation("granted");
    const inner = stubGeolocation("denied");
    inner.restore();
    expect(navigator.geolocation).toBeDefined();
    outer.restore();
    outer.restore();
    inner[Symbol.dispose]();
    expect({ geolocation: own("geolocation"), permissions: own("permissions") }).toEqual(before);
  });
});

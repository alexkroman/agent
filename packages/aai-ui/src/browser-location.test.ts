// Copyright 2026 the AAI authors. MIT license.
import { afterEach, describe, expect, test, vi } from "vitest";
import { browserLocation } from "./browser-location.ts";

type Answer = { ok: (lat: number, lng: number) => void; fail: () => void };

/**
 * `navigator` with a permissions API answering `state` (an Error: it rejects)
 * and a geolocation that answers only when the spec says so.
 */
function fakeNavigator(
  state: PermissionState | Error,
  { geolocation = true }: { geolocation?: boolean } = {},
) {
  const fake = { asks: [] as PositionOptions[], pending: [] as Answer[] };
  const geo = {
    getCurrentPosition(
      ok: (p: { coords: { latitude: number; longitude: number } }) => void,
      fail: () => void,
      options: PositionOptions,
    ) {
      fake.asks.push(options);
      fake.pending.push({
        ok: (latitude, longitude) => ok({ coords: { latitude, longitude } }),
        fail,
      });
    },
  };
  vi.stubGlobal("navigator", {
    permissions: {
      query: () => (state instanceof Error ? Promise.reject(state) : Promise.resolve({ state })),
    },
    ...(geolocation ? { geolocation: geo } : {}),
  });
  return fake;
}

/** Settle promise chains that wait on nothing but microtasks. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("refresh (page load)", () => {
  test("a granted permission is read silently, rounded to about ten metres", async () => {
    const nav = fakeNavigator("granted");
    const here = browserLocation();
    const done = here.refresh();
    await settle();
    expect(nav.asks).toEqual([{ timeout: 8000, maximumAge: 600_000, enableHighAccuracy: false }]);
    nav.pending[0]?.ok(51.507_351, -0.127_758);
    await done;
    expect(here.current()).toBe("51.5074,-0.1278");
  });

  test("never prompts: an unanswered permission, or no permissions API, is left alone", async () => {
    for (const state of ["prompt", new TypeError("unsupported")] as const) {
      const nav = fakeNavigator(state);
      const here = browserLocation();
      await here.refresh();
      expect(nav.asks).toEqual([]);
      expect(here.current()).toBeUndefined();
    }
  });

  test("a failed read, or no geolocation at all, leaves no location", async () => {
    const nav = fakeNavigator("granted");
    const here = browserLocation();
    const done = here.refresh();
    await settle();
    nav.pending[0]?.fail();
    await done;
    expect(here.current()).toBeUndefined();

    const bare = fakeNavigator("granted", { geolocation: false });
    await browserLocation().refresh();
    expect(bare.asks).toEqual([]);
  });
});

describe("request (going live)", () => {
  test("the first time, it asks and waits for the answer", async () => {
    const nav = fakeNavigator("prompt");
    const here = browserLocation({ timeoutMs: 5000 });
    let ready = false;
    const done = here.request().then(() => {
      ready = true;
    });
    await settle();
    expect(nav.asks).toHaveLength(1);
    expect(nav.asks[0]?.timeout).toBe(5000);
    expect(ready).toBe(false);
    nav.pending[0]?.ok(40.7128, -74.006);
    await done;
    expect(here.current()).toBe("40.7128,-74.0060");
  });

  test("a refusal is never asked again", async () => {
    const nav = fakeNavigator("denied");
    await browserLocation().request();
    expect(nav.asks).toEqual([]);
  });

  test("once granted, a fresh fix is kept and a stale one is refreshed without waiting", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const nav = fakeNavigator("granted");
    const here = browserLocation({ maxAgeMs: 60_000 });
    const first = here.refresh();
    await settle();
    nav.pending[0]?.ok(1, 2);
    await first;

    await here.request();
    expect(nav.asks).toHaveLength(1); // still fresh

    vi.setSystemTime(Date.now() + 61_000);
    await here.request(); // resolves without waiting on the read
    expect(nav.asks).toHaveLength(2);
    expect(here.current()).toBe("1.0000,2.0000");
    nav.pending[1]?.ok(3, 4);
    expect(here.current()).toBe("3.0000,4.0000");
  });

  test("without a permissions API it reads once to find out, then only when stale", async () => {
    const nav = fakeNavigator(new TypeError("unsupported"));
    const here = browserLocation();
    const done = here.request();
    await settle();
    expect(nav.asks).toHaveLength(1);
    nav.pending[0]?.ok(5, 6);
    await done;
    await here.request();
    expect(nav.asks).toHaveLength(1);
  });
});

// Copyright 2026 the AAI authors. MIT license.

import { afterEach, describe, expect, test, vi } from "vitest";
import { recordSessionIdentity } from "./_session-identity-store.ts";
import { createToolContext } from "./_testing-context.ts";
import {
  normalizeTimeZone,
  sessionClientTimeZone,
  setSessionTimeZone,
} from "./session-time-zone.ts";

afterEach(() => vi.useRealTimers());

describe("normalizeTimeZone", () => {
  test("a known zone comes back canonical; anything else is none", () => {
    expect(normalizeTimeZone("America/Los_Angeles")).toBe("America/Los_Angeles");
    expect(normalizeTimeZone("  europe/paris ")).toBe("Europe/Paris");
    expect(normalizeTimeZone("UTC")).toBe("UTC");
    expect(normalizeTimeZone("Mars/Olympus_Mons")).toBeUndefined();
    expect(normalizeTimeZone("")).toBeUndefined();
    expect(normalizeTimeZone(null)).toBeUndefined();
    expect(normalizeTimeZone(undefined)).toBeUndefined();
  });
});

describe("sessionClientTimeZone", () => {
  test("answers the zone recorded for the session; an unknown one is never recorded", () => {
    setSessionTimeZone("tz-a", "America/New_York");
    expect(sessionClientTimeZone({ sessionId: "tz-a" })).toBe("America/New_York");
    setSessionTimeZone("tz-a", "Not/A_Zone");
    expect(sessionClientTimeZone({ sessionId: "tz-a" })).toBe("America/New_York");
    expect(sessionClientTimeZone({ sessionId: "tz-never" })).toBeUndefined();
  });

  test("a record without a zone keeps the one reported before", () => {
    recordSessionIdentity("tz-b", { timeZone: "Asia/Tokyo" });
    recordSessionIdentity("tz-b", { clientId: "kitchen" });
    expect(sessionClientTimeZone({ sessionId: "tz-b" })).toBe("Asia/Tokyo");
  });

  test("the store is shared through globalThis, so the agent bundle's copy reads it", () => {
    setSessionTimeZone("tz-c", "Europe/London");
    const store = (globalThis as Record<symbol, Map<string, { timeZone: string }> | undefined>)[
      Symbol.for("@alexkroman1/aai.sessionTimeZones")
    ];
    expect(store?.get("tz-c")?.timeZone).toBe("Europe/London");
  });

  test("an entry expires after a day", () => {
    vi.useFakeTimers();
    setSessionTimeZone("tz-d", "Europe/Berlin");
    vi.advanceTimersByTime(86_400_001);
    expect(sessionClientTimeZone({ sessionId: "tz-d" })).toBeUndefined();
  });

  test("createToolContext({ clientTimeZone }) seeds it for the context's session", () => {
    expect(sessionClientTimeZone(createToolContext({ clientTimeZone: "america/chicago" }))).toBe(
      "America/Chicago",
    );
    expect(sessionClientTimeZone(createToolContext())).toBeUndefined();
  });
});

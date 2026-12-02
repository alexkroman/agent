// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { civilDateIn, clockTimeIn, isTimeZone, zonedInstant } from "./zoned-time.ts";

const LA = "America/Los_Angeles";

describe("isTimeZone", () => {
  test("accepts IANA zones and refuses anything else", () => {
    expect(isTimeZone(LA)).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(isTimeZone("")).toBe(false);
    expect(isTimeZone(42)).toBe(false);
    expect(isTimeZone("A".repeat(65))).toBe(false);
  });
});

describe("civilDateIn / clockTimeIn", () => {
  test("read the instant on the zone's own calendar and clock", () => {
    const at = Date.UTC(2026, 5, 9, 3, 5); // 03:05 UTC, June 9th
    expect(civilDateIn(at, LA)).toBe("2026-06-08");
    expect(clockTimeIn(at, LA)).toBe("20:05");
    expect(civilDateIn(new Date(at), "UTC")).toBe("2026-06-09");
    expect(clockTimeIn(new Date(at), "UTC")).toBe("03:05");
  });

  test("midnight is 00:00, never 24:00", () => {
    expect(clockTimeIn(Date.UTC(2026, 0, 1, 0, 0), "UTC")).toBe("00:00");
  });

  test("an unknown zone throws", () => {
    expect(() => civilDateIn(0, "Mars/Olympus_Mons")).toThrow(RangeError);
  });
});

describe("zonedInstant", () => {
  test("is the instant those clocks read that time", () => {
    expect(zonedInstant("2026-06-08", "17:00", LA)).toBe(Date.UTC(2026, 5, 9, 0, 0));
    expect(zonedInstant("2026-01-08", "17:00", LA)).toBe(Date.UTC(2026, 0, 9, 1, 0));
    expect(zonedInstant("2026-06-08", "17:00", "UTC")).toBe(Date.UTC(2026, 5, 8, 17, 0));
  });

  test("round-trips through civilDateIn / clockTimeIn across the year", () => {
    for (let month = 0; month < 12; month++) {
      const at = Date.UTC(2026, month, 15, 12, 30);
      const date = civilDateIn(at, LA);
      const time = clockTimeIn(at, LA);
      expect(zonedInstant(date, time, LA)).toBe(at);
    }
  });

  test("a time the zone skips lands past the gap; a repeated one is the first", () => {
    // US spring-forward 2026-03-08: 02:00 PST → 03:00 PDT, so 02:30 never shows.
    const skipped = zonedInstant("2026-03-08", "02:30", LA);
    expect(clockTimeIn(skipped, LA)).toBe("03:30");
    // US fall-back 2026-11-01: 01:30 shows twice, first in PDT (UTC-7).
    expect(zonedInstant("2026-11-01", "01:30", LA)).toBe(Date.UTC(2026, 10, 1, 8, 30));
    // Southern hemisphere, spring-forward 2026-10-04 in Sydney.
    const sydney = zonedInstant("2026-10-04", "02:30", "Australia/Sydney");
    expect(clockTimeIn(sydney, "Australia/Sydney")).toBe("03:30");
  });

  test("a half-hour DST shift (Lord Howe) still round-trips", () => {
    const tz = "Australia/Lord_Howe";
    for (const at of [Date.UTC(2026, 0, 10, 4, 15), Date.UTC(2026, 6, 10, 4, 15)]) {
      expect(zonedInstant(civilDateIn(at, tz), clockTimeIn(at, tz), tz)).toBe(at);
    }
  });

  test("refuses a date or time calendar.ts would refuse", () => {
    expect(() => zonedInstant("2026-02-30", "10:00", LA)).toThrow(RangeError);
    expect(() => zonedInstant("2026-02-03", "9:30", LA)).toThrow(RangeError);
  });
});

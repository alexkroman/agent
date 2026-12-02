// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import {
  civilDateIn,
  clockTimeIn,
  firstOccurrence,
  isTimeZone,
  nextClockTime,
  nextOccurrence,
  spokenWhen,
  zonedInstant,
} from "./zoned-time.ts";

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

describe("nextClockTime", () => {
  // Monday 2026-09-28, 14:00 in Los Angeles.
  const now = zonedInstant("2026-09-28", "14:00", LA);

  test("today when the time is still ahead there, tomorrow when it has passed", () => {
    expect(nextClockTime(now, "17:00", LA)).toBe(zonedInstant("2026-09-28", "17:00", LA));
    expect(nextClockTime(new Date(now), "09:30", LA)).toBe(zonedInstant("2026-09-29", "09:30", LA));
    expect(nextClockTime(now, "14:00", LA)).toBe(zonedInstant("2026-09-29", "14:00", LA));
  });

  test("reads the CALLER's day: 6 PM in LA is already tomorrow in UTC", () => {
    const evening = zonedInstant("2026-06-08", "18:00", LA);
    expect(nextClockTime(evening, "17:00", LA)).toBe(zonedInstant("2026-06-09", "17:00", LA));
  });

  test("refuses a time isClockTime refuses", () => {
    for (const at of ["", "5pm", "9:30", "24:00", "12:60"]) {
      expect(() => nextClockTime(now, at, LA), at).toThrow(RangeError);
    }
  });
});

describe("firstOccurrence / nextOccurrence", () => {
  // Friday 2026-12-04, 8:00 AM in LA.
  const fri8am = zonedInstant("2026-12-04", "08:00", LA);

  test("daily: the same time tomorrow", () => {
    const next = nextOccurrence(fri8am, "daily", LA);
    expect(civilDateIn(next, LA)).toBe("2026-12-05");
    expect(clockTimeIn(next, LA)).toBe("08:00");
  });

  test("weekdays: Friday's next is Monday, and a Saturday start begins Monday", () => {
    expect(civilDateIn(nextOccurrence(fri8am, "weekdays", LA), LA)).toBe("2026-12-07");
    const sat = zonedInstant("2026-12-05", "08:00", LA);
    expect(civilDateIn(firstOccurrence(sat, "weekdays", LA), LA)).toBe("2026-12-07");
    expect(firstOccurrence(fri8am, "weekdays", LA)).toBe(fri8am);
  });

  test("weekly: a week later; the first lands on the named day, or stays on it", () => {
    expect(civilDateIn(nextOccurrence(fri8am, "weekly", LA), LA)).toBe("2026-12-11");
    expect(civilDateIn(firstOccurrence(fri8am, "weekly", LA, "tuesday"), LA)).toBe("2026-12-08");
    expect(firstOccurrence(fri8am, "weekly", LA, "friday")).toBe(fri8am);
    expect(firstOccurrence(fri8am, "daily", LA)).toBe(fri8am);
  });

  test("8 AM stays 8 AM across the spring DST change", () => {
    const before = zonedInstant("2027-03-13", "08:00", LA);
    const after = nextOccurrence(before, "daily", LA);
    expect(civilDateIn(after, LA)).toBe("2027-03-14");
    expect(clockTimeIn(after, LA)).toBe("08:00");
    expect(after - before).toBe(23 * 60 * 60 * 1000);
  });
});

describe("spokenWhen", () => {
  // Monday 2026-09-28, 14:00 in Los Angeles.
  const now = zonedInstant("2026-09-28", "14:00", LA);
  const at = (date: string, time: string) => zonedInstant(date, time, LA);

  test("under an hour it says how long, not a clock time", () => {
    expect(spokenWhen(now, now + 60_000, LA)).toBe("in a minute");
    expect(spokenWhen(new Date(now), now + 20 * 60_000, LA)).toBe("in 20 minutes");
  });

  test("says today's time bare, and names tomorrow or the weekday", () => {
    expect(spokenWhen(now, at("2026-09-28", "17:00"), LA)).toBe("5 PM");
    expect(spokenWhen(now, at("2026-09-28", "17:30"), LA)).toBe("5:30 PM");
    expect(spokenWhen(now, at("2026-09-29", "07:00"), LA)).toBe("tomorrow at 7 AM");
    expect(spokenWhen(now, at("2026-09-30", "07:05"), LA)).toBe("Wednesday at 7:05 AM");
    expect(spokenWhen(now, at("2026-10-04", "09:00"), LA)).toBe("Sunday at 9 AM");
  });

  test("a week out is today's weekday again, so it says the date too", () => {
    expect(spokenWhen(now, at("2026-10-05", "09:00"), LA)).toBe("Monday, October 5 at 9 AM");
  });

  test("midnight and noon", () => {
    expect(spokenWhen(now, at("2026-09-29", "00:00"), LA)).toBe("tomorrow at 12 AM");
    expect(spokenWhen(now, at("2026-09-29", "12:00"), LA)).toBe("tomorrow at 12 PM");
  });

  test("counts days on the caller's calendar, not the host's", () => {
    // 11 PM in LA and 1 AM there the next night: one calendar day, though UTC agrees.
    const late = zonedInstant("2026-09-28", "23:00", LA);
    expect(spokenWhen(late, at("2026-09-29", "08:00"), LA)).toBe("tomorrow at 8 AM");
  });
});

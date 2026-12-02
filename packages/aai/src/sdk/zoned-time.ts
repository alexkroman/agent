// Copyright 2026 the AAI authors. MIT license.
/**
 * Instants ↔ the civil date and clock time a PERSON reads in their own time
 * zone — the one conversion `calendar.ts` deliberately does not make.
 *
 * A deployed agent runs in UTC; someone in Oregon who says "remind me at five"
 * means 5 PM in Oregon. So a tool that turns what was SAID into a timestamp
 * (a reminder, a callback, "my next meeting") needs the caller's IANA zone —
 * typically reported by their browser
 * (`Intl.DateTimeFormat().resolvedOptions().timeZone`) and saved with them —
 * and these three conversions:
 *
 * - {@link civilDateIn} / {@link clockTimeIn}: an instant as the
 *   `"YYYY-MM-DD"` / `"HH:MM"` strings `calendar.ts` and `spokenDate` /
 *   `spokenTime` take;
 * - {@link zonedInstant}: those two strings back to epoch milliseconds,
 *   DST-safe.
 *
 * **An omitted zone is the HOST's**, which is right only for an agent running
 * on a machine in the caller's home. Pass the caller's zone everywhere else.
 *
 * @module zoned-time
 */

import { addDays, daysBetween, isClockTime, isIsoDate } from "./calendar.ts";
import { omitUndefined } from "./omit-undefined.ts";
import { spokenDate, spokenTime } from "./spoken-render.ts";

/** The longest IANA zone name accepted (the longest real one is 32). */
const MAX_TIME_ZONE_LENGTH = 64;

/**
 * Whether `tz` is an IANA time zone this runtime knows
 * (`"America/Los_Angeles"`). Use it on a zone a browser or a request reported
 * before saving it: an unknown one makes every later conversion throw.
 *
 * @example
 * ```ts
 * import { isTimeZone } from "@alexkroman1/aai/experimental";
 *
 * isTimeZone("America/Los_Angeles"); // true
 * isTimeZone("Mars/Olympus_Mons"); // false
 * ```
 *
 * @public
 */
export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > MAX_TIME_ZONE_LENGTH) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function wallClock(at: Date | number, timeZone: string | undefined): WallClock {
  const parts = new Intl.DateTimeFormat("en-US", {
    ...omitUndefined({ timeZone }),
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(at);
  const n = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  return {
    year: n("year"),
    month: n("month"),
    day: n("day"),
    hour: n("hour"),
    minute: n("minute"),
  };
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/**
 * The calendar day `at` falls on in `timeZone`, as `"YYYY-MM-DD"`.
 *
 * @throws RangeError for a zone {@link isTimeZone} refuses.
 *
 * @example
 * ```ts
 * import { civilDateIn } from "@alexkroman1/aai/experimental";
 *
 * const at = Date.UTC(2026, 5, 9, 3, 0); // 03:00 UTC on June 9th
 * civilDateIn(at, "America/Los_Angeles"); // "2026-06-08" — still the 8th there
 * ```
 *
 * @public
 */
export function civilDateIn(at: Date | number, timeZone?: string): string {
  const w = wallClock(at, timeZone);
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}`;
}

/**
 * The 24-hour clock time `at` shows in `timeZone`, as `"HH:MM"`.
 *
 * @throws RangeError for a zone {@link isTimeZone} refuses.
 *
 * @example
 * ```ts
 * import { clockTimeIn } from "@alexkroman1/aai/experimental";
 *
 * clockTimeIn(Date.UTC(2026, 5, 9, 3, 0), "America/Los_Angeles"); // "20:00"
 * ```
 *
 * @public
 */
export function clockTimeIn(at: Date | number, timeZone?: string): string {
  const w = wallClock(at, timeZone);
  return `${pad(w.hour)}:${pad(w.minute)}`;
}

/**
 * The instant (epoch ms) at which the clocks in `timeZone` read `date` at
 * `time` — "5 PM on the 8th, their time".
 *
 * DST-safe: the zone's offset is measured AT that instant, not now. A time the
 * zone skips (02:30 on a spring-forward night) lands an hour later, on the far
 * side of the gap; a time it repeats (01:30 on a fall-back night) is the first.
 *
 * @throws RangeError when `date` is not a date `isIsoDate` accepts, `time`
 * not one `isClockTime` accepts, or the zone one {@link isTimeZone} refuses.
 *
 * @example
 * ```ts
 * import { zonedInstant } from "@alexkroman1/aai/experimental";
 *
 * zonedInstant("2026-06-08", "17:00", "America/Los_Angeles"); // Date.UTC(2026, 5, 9, 0, 0)
 * ```
 *
 * @public
 */
export function zonedInstant(date: string, time: string, timeZone?: string): number {
  if (!isIsoDate(date)) throw new RangeError(`zonedInstant: ${date} is not a YYYY-MM-DD date`);
  if (!isClockTime(time)) throw new RangeError(`zonedInstant: ${time} is not an HH:MM time`);
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const [hour, minute] = time.split(":").map(Number) as [number, number];
  const asUtc = Date.UTC(year, month - 1, day, hour, minute);
  // The zone's offset a day either side: no zone changes offset twice in two
  // days, so the instant is `asUtc` minus one of these. Each candidate is
  // checked by reading its wall clock back. Iterating "move by the difference"
  // instead oscillates inside a spring-forward gap and lands an hour EARLY.
  const before = offsetAt(asUtc - DAY_MS, timeZone);
  const after = offsetAt(asUtc + DAY_MS, timeZone);
  const shows = (t: number) => wallUtc(t, timeZone) === asUtc;
  const candidates = [asUtc - before, asUtc - after].filter(shows).sort((a, b) => a - b);
  // Repeated (fall-back): the first. Skipped (spring-forward): the
  // pre-change offset, which carries the time past the gap.
  return candidates[0] ?? asUtc - before;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The wall clock `t` shows in the zone, written as if it were UTC. */
function wallUtc(t: number, timeZone: string | undefined): number {
  const w = wallClock(t, timeZone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
}

/** The zone's offset from UTC at `t` (minute-aligned `t`), in ms. */
function offsetAt(t: number, timeZone: string | undefined): number {
  return wallUtc(t, timeZone) - t;
}

/**
 * The next instant, after `now`, at which the clocks in `timeZone` read `time`
 * (`"HH:MM"`, 24-hour) — "remind me at five": today at five, or tomorrow at
 * five when five has already passed there.
 *
 * A model does not know the time, so a tool takes what the caller SAID
 * (`"17:00"`) and this does the arithmetic, DST-safe through
 * {@link zonedInstant}.
 *
 * @throws RangeError when `time` is not one `isClockTime` accepts, or the zone
 * one {@link isTimeZone} refuses.
 *
 * @example
 * ```ts
 * import { nextClockTime } from "@alexkroman1/aai/experimental";
 *
 * const now = Date.UTC(2026, 5, 9, 1, 0); // 6 PM on the 8th in Los Angeles
 * nextClockTime(now, "17:00", "America/Los_Angeles"); // 5 PM on the 9th there
 * ```
 *
 * @public
 */
export function nextClockTime(now: Date | number, time: string, timeZone?: string): number {
  const at = typeof now === "number" ? now : now.getTime();
  const today = civilDateIn(at, timeZone);
  const due = zonedInstant(today, time, timeZone);
  return due > at ? due : zonedInstant(addDays(today, 1), time, timeZone);
}

/**
 * How a recurring reminder or check repeats, always at the same wall-clock
 * time in the caller's zone: every day, Monday to Friday, or once a week.
 *
 * @public
 */
export type Repeat = "daily" | "weekdays" | "weekly";

/**
 * A day of the week, lowercase, as a tool argument carries it.
 *
 * @public
 */
export type Weekday =
  | "sunday"
  | "monday"
  | "tuesday"
  | "wednesday"
  | "thursday"
  | "friday"
  | "saturday";

const WEEKDAY_NAMES: readonly Weekday[] = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];

/** 0 (Sunday) to 6 for a `YYYY-MM-DD`. */
const weekdayOf = (iso: string): number => new Date(`${iso}T00:00:00Z`).getUTCDay();

/** `iso`, or the Monday after it when it falls on a weekend. */
function onOrAfterWeekday(iso: string): string {
  let day = iso;
  while (weekdayOf(day) === 0 || weekdayOf(day) === 6) day = addDays(day, 1);
  return day;
}

/**
 * The first time a repeating schedule fires, given `due` — the first instant
 * asked for (typically {@link nextClockTime}'s answer). `"weekdays"` moves a
 * weekend `due` to Monday; `"weekly"` with `on` moves it to the next `on`
 * (`due`'s own day when it already is one). The clock time is kept.
 *
 * @throws RangeError for a zone {@link isTimeZone} refuses.
 *
 * @example
 * ```ts
 * import { firstOccurrence, nextClockTime } from "@alexkroman1/aai/experimental";
 *
 * const tz = "America/New_York";
 * // "Every Monday at 9", asked on a Saturday:
 * firstOccurrence(nextClockTime(Date.now(), "09:00", tz), "weekly", tz, "monday");
 * ```
 *
 * @public
 */
export function firstOccurrence(
  due: number,
  repeat: Repeat,
  timeZone?: string,
  on?: Weekday,
): number {
  let day = civilDateIn(due, timeZone);
  if (repeat === "weekdays") day = onOrAfterWeekday(day);
  else if (repeat === "weekly" && on !== undefined) {
    const target = WEEKDAY_NAMES.indexOf(on);
    while (weekdayOf(day) !== target) day = addDays(day, 1);
  }
  return zonedInstant(day, clockTimeIn(due, timeZone), timeZone);
}

/**
 * The occurrence after `after` (an instant the schedule fired at), at the same
 * wall-clock time in `timeZone` — so "every day at 8 AM" stays 8 AM across a
 * DST change rather than drifting by the hour a fixed 24 h would.
 *
 * @throws RangeError for a zone {@link isTimeZone} refuses.
 *
 * @example
 * ```ts
 * import { nextOccurrence } from "@alexkroman1/aai/experimental";
 *
 * const friday8am = Date.UTC(2026, 5, 12, 15, 0); // 08:00 in Los Angeles
 * nextOccurrence(friday8am, "weekdays", "America/Los_Angeles"); // Monday 08:00 there
 * ```
 *
 * @public
 */
export function nextOccurrence(after: number, repeat: Repeat, timeZone?: string): number {
  const day = addDays(civilDateIn(after, timeZone), repeat === "weekly" ? 7 : 1);
  return zonedInstant(
    repeat === "weekdays" ? onOrAfterWeekday(day) : day,
    clockTimeIn(after, timeZone),
    timeZone,
  );
}

/**
 * When `at` is, as a voice agent says it back to someone in `timeZone`:
 * `"in 5 minutes"`, `"5:30 PM"`, `"tomorrow at 7 AM"`, `"Wednesday at 7 AM"`,
 * or `"Monday, October 5 at 2 PM"` a week or more out.
 *
 * Under an hour away it says how long, since a clock time misleads there ("1
 * PM" for a minute from 12:59). Days are counted on the caller's CALENDAR, not
 * in 24 h blocks. The clock time is `spokenTime`'s, which drops `:00` on the
 * hour so a TTS voice never reads "zero zero".
 *
 * @throws RangeError for a zone {@link isTimeZone} refuses.
 *
 * @example
 * ```ts
 * import { spokenWhen } from "@alexkroman1/aai/experimental";
 *
 * const now = Date.UTC(2026, 5, 8, 16, 0); // Monday 9 AM in Los Angeles
 * spokenWhen(now, now + 10 * 60_000, "America/Los_Angeles"); // "in 10 minutes"
 * spokenWhen(now, Date.UTC(2026, 5, 9, 14, 0), "America/Los_Angeles"); // "tomorrow at 7 AM"
 * ```
 *
 * @public
 */
export function spokenWhen(now: Date | number, at: number, timeZone?: string): string {
  const from = typeof now === "number" ? now : now.getTime();
  const minutes = Math.ceil((at - from) / 60_000);
  if (minutes < 60) return minutes <= 1 ? "in a minute" : `in ${minutes} minutes`;
  const time = spokenTime(clockTimeIn(at, timeZone));
  const day = civilDateIn(at, timeZone);
  const days = daysBetween(civilDateIn(from, timeZone), day);
  if (days === 0) return time;
  if (days === 1) return `tomorrow at ${time}`;
  // spokenDate is "Monday, June 8": its weekday is everything before the comma.
  const date = spokenDate(day);
  return `${days < 7 ? date.split(",")[0] : date} at ${time}`;
}

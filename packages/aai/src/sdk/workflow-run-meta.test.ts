// Copyright 2026 the AAI authors. MIT license.
/**
 * `checkRunMeta` (every writer's refusal) and `readStoredRunMeta` (every
 * store's lenient read).
 */

import { describe, expect, test } from "vitest";
import {
  checkRunMeta,
  MAX_WORKFLOW_RUN_META_BYTES,
  MAX_WORKFLOW_RUN_META_KEYS,
  readStoredRunMeta,
} from "./workflow-run-meta.ts";

const keys = (n: number) => Object.fromEntries([...new Array(n)].map((_, i) => [`k${i}`, i]));

describe("checkRunMeta", () => {
  test("keeps every flat kind, as a frozen copy", () => {
    const sent = { text: "plumber", dueAt: 5, daily: false, tz: null };
    const kept = checkRunMeta(sent);
    expect(kept).toEqual(sent);
    expect(kept).not.toBe(sent);
    expect(Object.isFrozen(kept)).toBe(true);
  });

  test("absent and empty mean none", () => {
    expect(checkRunMeta(undefined)).toBeUndefined();
    expect(checkRunMeta({})).toBeUndefined();
  });

  test("accepts exactly the caps", () => {
    expect(checkRunMeta(keys(MAX_WORKFLOW_RUN_META_KEYS))).toBeDefined();
    // `{"t":""}` is 8 bytes.
    expect(checkRunMeta({ t: "x".repeat(MAX_WORKFLOW_RUN_META_BYTES - 8) })).toBeDefined();
  });

  test("counts BYTES, not characters", () => {
    // 700 three-byte characters are 2,100 bytes in 700 code units.
    expect(() => checkRunMeta({ t: "€".repeat(700) })).toThrow(/bytes as JSON/);
  });

  test.each([
    ["one key over", keys(MAX_WORKFLOW_RUN_META_KEYS + 1), /17 keys/],
    ["one byte over", { t: "x".repeat(MAX_WORKFLOW_RUN_META_BYTES - 7) }, /2049 bytes/],
    ["a nested object", { when: { at: 5 } }, /"when" must be/],
    ["an array value", { tags: ["a"] }, /"tags" must be/],
    ["NaN", { n: Number.NaN }, /"n" must be/],
    ["Infinity", { n: Number.POSITIVE_INFINITY }, /"n" must be/],
    ["undefined", { n: undefined }, /"n" must be/],
    ["an array", ["a"], /plain object/],
    ["a Date", new Date(0), /plain object/],
    ["a string", "meta", /plain object/],
    ["null", null, /plain object/],
  ])("refuses %s with a TypeError naming it", (_label, value, message) => {
    expect(() => checkRunMeta(value)).toThrow(TypeError);
    expect(() => checkRunMeta(value)).toThrow(message);
  });
});

describe("readStoredRunMeta", () => {
  test("reads JSON text or a record back", () => {
    expect(readStoredRunMeta('{"a":1,"b":null}')).toEqual({ a: 1, b: null });
    expect(readStoredRunMeta({ a: "x" })).toEqual({ a: "x" });
  });

  test.each([
    ["absent", undefined],
    ["SQL NULL", null],
    ["not JSON", "{"],
    ["an array", "[1]"],
    ["empty", "{}"],
    ["nested", '{"a":{"b":1}}'],
  ])("reads %s as no meta, never a throw", (_label, stored) => {
    expect(readStoredRunMeta(stored)).toBeUndefined();
  });
});

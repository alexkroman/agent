// Copyright 2026 the AAI authors. MIT license.
/**
 * Specs for the label normalization every run writer applies (the rules are
 * this module's doc). The end-to-end half — a tool's label reaching every read
 * of the run — is `aai-runtime`'s `workflow/run-label.test.ts`.
 */

import { describe, expect, test } from "vitest";
import { MAX_WORKFLOW_RUN_LABEL_CHARS, normalizeRunLabel } from "./workflow-run-label.ts";

describe("normalizeRunLabel", () => {
  test("keeps an ordinary label as written", () => {
    expect(normalizeRunLabel("call the plumber, due 5 PM")).toBe("call the plumber, due 5 PM");
  });

  test("turns control characters into spaces and trims", () => {
    // A newline in a label forges a second row in a CLI table or a log line.
    expect(normalizeRunLabel("  call\nthe\tplumber\u001b[2J  ")).toBe("call the plumber [2J");
  });

  test("an empty, blank or non-string label is NO label", () => {
    expect(normalizeRunLabel("")).toBeUndefined();
    expect(normalizeRunLabel(" \n\t ")).toBeUndefined();
    expect(normalizeRunLabel(42)).toBeUndefined();
    expect(normalizeRunLabel(undefined)).toBeUndefined();
  });

  test("cuts at the cap in code points, never inside a surrogate pair", () => {
    expect(normalizeRunLabel("x".repeat(500))).toHaveLength(MAX_WORKFLOW_RUN_LABEL_CHARS);
    // Every emoji is two UTF-16 units; a `slice` on units would leave half of
    // the last one, which Postgres refuses as invalid UTF-8.
    const cut = normalizeRunLabel("🔧".repeat(MAX_WORKFLOW_RUN_LABEL_CHARS + 5)) ?? "";
    expect(Array.from(cut)).toHaveLength(MAX_WORKFLOW_RUN_LABEL_CHARS);
    expect(cut.isWellFormed()).toBe(true);
  });
});

// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />
/**
 * `pr-issue-link.yml` fails a PR whose body names no issue (#2015). The rule is
 * `scripts/_pr-issue-link.mjs` (pure, imported here as a real value), held in
 * pairs: each body that passes beside the near-miss that must not.
 */

import { describe, expect, test } from "vitest";
import { sole, withoutYamlComments } from "./_gate-support.ts";

const { linksIssue, exemptBranch } =
  sole(
    import.meta.glob<{
      linksIssue: (body: string | null | undefined) => boolean;
      exemptBranch: (headRef: string | null | undefined) => boolean;
    }>("../../../scripts/_pr-issue-link.mjs", { eager: true }),
  ) ?? {};

const workflow =
  sole(
    import.meta.glob<string>("../../../.github/workflows/pr-issue-link.yml", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  ) ?? "";

describe("linksIssue", () => {
  test("a closing keyword, a Refs, or an explicit No issue passes", () => {
    expect(linksIssue?.("Fixes #2015")).toBe(true);
    expect(linksIssue?.("This closes alexkroman/agent#12.")).toBe(true);
    expect(linksIssue?.("Refs: #1941 (partial)")).toBe(true);
    expect(linksIssue?.("Resolves https://github.com/o/r/issues/9")).toBe(true);
    expect(linksIssue?.("No issue: a typo fix.")).toBe(true);
  });

  test("a bare mention, the template's commented hint, or nothing fails", () => {
    expect(linksIssue?.("Follows up on #2015.")).toBe(false);
    expect(linksIssue?.("<!-- Why is this change needed? Link to issue: Fixes #123 -->")).toBe(
      false,
    );
    expect(linksIssue?.("prefixes #12")).toBe(false);
    expect(linksIssue?.("")).toBe(false);
    expect(linksIssue?.(null)).toBe(false);
  });
});

describe("exemptBranch", () => {
  test("only the release bot's branch is exempt", () => {
    expect(exemptBranch?.("changeset-release/main")).toBe(true);
    expect(exemptBranch?.("claude/fix-thing")).toBe(false);
  });
});

describe("pr-issue-link.yml", () => {
  test("runs the rule on body edits, reading the body through the environment", () => {
    const steps = withoutYamlComments(workflow);
    expect(steps).toMatch(/types: \[[^\]]*\bedited\b/);
    expect(steps).toContain("node scripts/pr-issue-link.mjs");
    expect(steps).toContain(["PR_BODY: $", "{{ github.event.pull_request.body }}"].join(""));
    expect(steps, "the body is interpolated into a run script").not.toMatch(
      /run:[^\n]*pull_request\.body/,
    );
  });
});

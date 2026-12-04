// Copyright 2026 the AAI authors. MIT license.
/**
 * The pre-push hook runs `pnpm check:local --skip-if-passed`, which skips a tree
 * that already passed (#1966, merged into #1993). Skipping a run is the one
 * thing a gate must never do by mistake, so the rule that decides it,
 * `_check-pass.mjs`, is imported here as a real value (it imports nothing) and
 * held in pairs: each reuse it allows beside the change that must force a run.
 */

import { describe, expect, test } from "vitest";
import { sole } from "./_gate-support.ts";

type State = { dirty: boolean; tree: string | null; base: string | null };

const { passKey, maySkipCheck, mayRecordPass } =
  sole(
    import.meta.glob<{
      passKey: (state: State) => string | null;
      maySkipCheck: (input: {
        key: string | null;
        recorded: string | null;
        force: boolean;
      }) => boolean;
      mayRecordPass: (before: string | null, after: string | null) => boolean;
    }>("../../../scripts/_check-pass.mjs", { eager: true }),
  ) ?? {};

const clean: State = { dirty: false, tree: "t1", base: "m1" };
const key = (state: State) => passKey?.(state) ?? null;

describe("passKey", () => {
  test("a clean tree has a key naming its tree and origin/main", () => {
    expect(key(clean)).toContain("t1");
    expect(key(clean)).toContain("m1");
  });

  test("a dirty tree, or an unreadable tree or origin/main, has none", () => {
    expect(key({ ...clean, dirty: true })).toBeNull();
    expect(key({ ...clean, tree: null })).toBeNull();
    expect(key({ ...clean, base: null })).toBeNull();
  });

  test("a new commit or a newer origin/main changes the key", () => {
    expect(key({ ...clean, tree: "t2" })).not.toBe(key(clean));
    expect(key({ ...clean, base: "m2" })).not.toBe(key(clean));
  });
});

describe("maySkipCheck", () => {
  const skip = (input: { key: string | null; recorded: string | null; force?: boolean }) =>
    maySkipCheck?.({ force: false, ...input });

  test("the recorded key skips; any other key runs", () => {
    expect(skip({ key: key(clean), recorded: `${key(clean)}\n` })).toBe(true);
    expect(skip({ key: key({ ...clean, base: "m2" }), recorded: key(clean) })).toBe(false);
  });

  test("no key, no record, or AAI_FORCE_CHECK runs", () => {
    expect(skip({ key: null, recorded: "anything" })).toBe(false);
    expect(skip({ key: key(clean), recorded: null })).toBe(false);
    expect(skip({ key: key(clean), recorded: key(clean), force: true })).toBe(false);
  });
});

describe("mayRecordPass", () => {
  test("records only when the tree did not move during the run", () => {
    expect(mayRecordPass?.(key(clean), key(clean))).toBe(true);
    expect(mayRecordPass?.(key(clean), key({ ...clean, dirty: true }))).toBe(false);
    expect(mayRecordPass?.(null, null)).toBe(false);
  });
});

// Copyright 2026 the AAI authors. MIT license.
/**
 * The git and filesystem half of `_check-pass.mjs`: where a passing
 * `check:local` records its key, and the key of the tree as it is now. Shared
 * by `check.mjs` (which writes and reads the stamp) and the Claude Code
 * `before-git-commit.sh` hook (which stays quiet when the tree already passed,
 * #2023), so the two cannot disagree about what "already passed" means.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { passKey } from "./_check-pass.mjs";

/** Where a passing run records its key; under `node_modules`, so a fresh install forgets it. */
export const passStampPath = (root) => join(root, "node_modules/.cache/aai-check/passed");

/**
 * {@link passKey} for the tree as it is now. The tree is the INDEX's
 * (`git write-tree`), and the state counts as dirty only with an unstaged or
 * untracked change: then the files a run reads are exactly the index, so a run
 * over staged work records the very tree the commit will carry, and the
 * pre-push hook (and the commit reminder) can recognise it after the commit.
 * With nothing staged the index tree IS `HEAD^{tree}`.
 *
 * @param {string} root
 * @returns {string | null}
 */
export function currentPassKey(root) {
  const git = (...args) => {
    const out = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    return out.status === 0 ? out.stdout : null;
  };
  const status = git("status", "--porcelain");
  return passKey({
    // `XY path`: Y is the worktree column (`?` for untracked); X alone is staged.
    dirty: status === null || status.split("\n").some((line) => line.length > 1 && line[1] !== " "),
    tree: git("write-tree")?.trim() || null,
    base: git("rev-parse", "--verify", "--quiet", "origin/main")?.trim() || null,
  });
}

/**
 * The recorded key, or `null` when nothing has passed yet.
 *
 * @param {string} root
 * @returns {string | null}
 */
export function readPassStamp(root) {
  try {
    return readFileSync(passStampPath(root), "utf8");
  } catch {
    return null;
  }
}

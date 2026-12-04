// Copyright 2026 the AAI authors. MIT license.
/**
 * When may the pre-push hook skip `pnpm check:local`? The decision, with every
 * effect injected (git and the stamp file live in `check.mjs`).
 *
 * Imports nothing, so `aai-gates` imports it as a real value
 * (`check-pass.test.ts`).
 *
 * The documented flow runs `pnpm check:local` before the first commit, and the
 * pre-push hook ran it again on the same tree: two runs of several minutes each
 * for one push (#1966, merged into #1993). A passing run now records a KEY, and
 * `--skip-if-passed` (the pre-push job) skips when the key is unchanged.
 *
 * The key is the index tree plus the `origin/main` it was checked against, and
 * only exists with no unstaged or untracked change: then the files the run read
 * are exactly that tree, which is `HEAD^{tree}` once it is committed — so a run
 * over STAGED work is recognised after the commit (`_check-pass-state.mjs`).
 * Any edit, rebase, merge or newer `origin/main` changes it, so a stale pass is
 * never reused. `AAI_FORCE_CHECK=1` forces a run.
 */

/**
 * The key a run of this tree records or looks up, or `null` when there is none:
 * a dirty tree (the run did not read the tree it would record) or an unreadable `git`.
 *
 * @param {{ dirty: boolean, tree: string | null, base: string | null }} state
 * @returns {string | null}
 */
export function passKey({ dirty, tree, base }) {
  if (dirty || !tree || !base) return null;
  return `tree ${tree} against origin/main ${base}`;
}

/**
 * @param {{ key: string | null, recorded: string | null, force: boolean }} input
 * @returns {boolean}
 */
export function maySkipCheck({ key, recorded, force }) {
  if (force || key === null || recorded === null) return false;
  return recorded.trim() === key;
}

/**
 * Whether a finished run may record its key: only when the tree did not move
 * while it ran, since the key read at the start is the one that passed.
 *
 * @param {string | null} before
 * @param {string | null} after
 * @returns {boolean}
 */
export function mayRecordPass(before, after) {
  return before !== null && before === after;
}

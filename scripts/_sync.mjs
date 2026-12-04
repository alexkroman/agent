// Copyright 2026 the AAI authors. MIT license.
/**
 * The write-or-check skeleton every `scripts/sync-*.mjs` that renders whole
 * files shares (#1949).
 *
 * Each one rendered its copy, then repeated the same twenty lines: read the
 * target (a missing file is just stale), compare, write and say "rewritten" or
 * "already current" — or, under `--check`, say what is stale, why a stale copy
 * matters, name the `pnpm sync:*` command and exit 1. When
 * `sync-env-example.mjs` was added, `check:duplication` flagged its header as
 * a clone, and the "fix" was to write the same logic in a different style,
 * which only hid the duplication. So it lives here once, and a sync script
 * keeps only its renderer and its explanation of why the copy exists.
 *
 * The flag is parsed by the caller (`parseCheckFlag(import.meta.url)`), so the
 * strict-argv rule in `_args.mjs` names the right script.
 *
 * Scripts whose result is not "these bytes at this path" stay on their own
 * shape: `sync-agent-guide.mjs` (problems found while rendering, deletions),
 * `sync-scaffold-versions.mjs` (a list of field changes) and
 * `sync-guest-toolchain.mjs` (npm writes the lockfile; the check compares
 * parsed JSON).
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * @typedef {object} SyncTarget
 * @property {string} path      absolute path written
 * @property {string} label     the path as printed (repo-relative)
 * @property {string} expected  the full rendered content
 */

/** A file's text, or `null` when it does not exist. */
function readOrNull(/** @type {string} */ path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Write each stale target, or under `check` report them and exit 1.
 *
 * @param {object} options
 * @param {string} options.name          the script's name, prefixed to every line
 * @param {boolean} options.check        `--check` was passed
 * @param {SyncTarget[]} options.targets
 * @param {string} options.matches       what a current copy matches, for the ✓ line
 * @param {string} options.why           why a stale copy matters (a paragraph)
 * @param {string} options.fix           the command that regenerates them
 * @returns {never}
 */
export function syncFiles({ name, check, targets, matches, why, fix }) {
  const stale = targets.filter((target) => readOrNull(target.path) !== target.expected);
  const labels = stale.map((target) => target.label).join(", ");

  if (!check) {
    for (const target of stale) {
      mkdirSync(dirname(target.path), { recursive: true });
      writeFileSync(target.path, target.expected);
    }
    console.log(
      stale.length === 0
        ? `${name}: ${targets.map((t) => t.label).join(", ")} already current.`
        : `${name}: rewrote ${labels}.`,
    );
    process.exit(0);
  }

  if (stale.length === 0) {
    console.log(`${name}: ${targets.map((t) => t.label).join(", ")} ${matches}. ✓`);
    process.exit(0);
  }

  console.error(
    `\n${name}: ${labels} ${stale.length === 1 ? "is" : "are"} stale or missing.\n\n` +
      `${why.trimEnd()}\n\n` +
      `Run \`${fix}\` and commit the result.\n`,
  );
  process.exit(1);
}

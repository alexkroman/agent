// Copyright 2026 the AAI authors. MIT license.
/**
 * The decision behind `_assert-deps-in-sync.mjs`, with every effect injected.
 *
 * Imports nothing, so `aai-gates` can import it as a real value
 * (`deps-drift.test.ts`) without reaching a `node:` builtin; the file reads and
 * the `pnpm install` subprocess live in the caller.
 *
 * pnpm copies the lockfile it installed from to `node_modules/.pnpm/lock.yaml`,
 * byte for byte. When that copy differs from `pnpm-lock.yaml`, `node_modules`
 * was installed for another commit: a pull, rebase or branch switch moved the
 * lockfile and nothing re-installed (#2018). `pnpm-workspace.yaml` sets
 * `verifyDepsBeforeRun: false` for the reason it documents, so pnpm itself does
 * not notice, and the first symptom is a test failing to resolve an import.
 */

/** The command that repairs a drifted `node_modules`. */
export const INSTALL_COMMAND = "pnpm install --frozen-lockfile";

/**
 * Why `node_modules` does not match the checked-out lockfile, or `null`.
 *
 * A missing installed copy is not drift: either nothing is installed (every
 * import fails, loudly, on its own) or a linker that writes no copy was used.
 * A missing `pnpm-lock.yaml` is not ours to judge either.
 *
 * @param {string | null} installed `node_modules/.pnpm/lock.yaml`, or null when absent
 * @param {string | null} wanted `pnpm-lock.yaml`, or null when absent
 * @returns {string | null}
 */
export function depsDrift(installed, wanted) {
  if (installed === null || wanted === null) return null;
  if (installed === wanted) return null;
  return "node_modules was installed from a different pnpm-lock.yaml than the one checked out";
}

/**
 * Decide, and repair when allowed.
 *
 * `autoInstall` is for a Claude Code cloud session (`CLAUDE_CODE_REMOTE=true`)
 * and the lefthook `post-checkout` / `post-merge` jobs: there is nobody to read
 * a message before the next command runs. Everywhere else the caller is told
 * to run {@link INSTALL_COMMAND} itself.
 *
 * @param {{
 *   read: () => { installed: string | null, wanted: string | null },
 *   install: () => boolean,
 *   autoInstall: boolean,
 *   log: (line: string) => void,
 * }} deps
 * @returns {"in-sync" | "installed" | "drifted"}
 */
export function decideDepsSync({ read, install, autoInstall, log }) {
  const before = read();
  const reason = depsDrift(before.installed, before.wanted);
  if (reason === null) return "in-sync";
  if (!autoInstall) {
    log(`${reason}.`);
    log(`  Run: ${INSTALL_COMMAND}`);
    return "drifted";
  }
  log(`${reason}; running ${INSTALL_COMMAND}`);
  if (!install()) {
    log(`  ${INSTALL_COMMAND} failed; run it yourself and read its output.`);
    return "drifted";
  }
  const after = read();
  if (depsDrift(after.installed, after.wanted) !== null) {
    log(`  ${INSTALL_COMMAND} succeeded, but node_modules still differs from pnpm-lock.yaml.`);
    return "drifted";
  }
  return "installed";
}

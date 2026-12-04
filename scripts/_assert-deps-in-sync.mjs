// Copyright 2026 the AAI authors. MIT license.
/**
 * Fail early, naming the fix, when `node_modules` was installed for another
 * commit (#2018). The decision is `_deps-drift.mjs`'s; this module owns the
 * reads and the install.
 *
 * Called by `check.mjs` (every mode), `with-worker-budget.mjs` (`pnpm test`
 * and the other turbo test wrappers), the root `vitest.config.ts`'s
 * `globalSetup` (a bare `pnpm vitest run …`) and `deps-in-sync.mjs` (the
 * lefthook `post-checkout` / `post-merge` jobs). Two ~500 KB reads, so it is
 * cheap enough to run on every one.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decideDepsSync } from "./_deps-drift.mjs";

/** @param {string} path */
function readOrNull(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/**
 * @param {string} root the repo root
 * @param {{ autoInstall?: boolean, log?: (line: string) => void }} [options]
 *   `autoInstall` defaults to `CLAUDE_CODE_REMOTE === "true"`.
 * @returns {"in-sync" | "installed" | "drifted"}
 */
export function checkDepsInSync(root, options = {}) {
  const autoInstall = options.autoInstall ?? process.env.CLAUDE_CODE_REMOTE === "true";
  return decideDepsSync({
    read: () => ({
      installed: readOrNull(join(root, "node_modules/.pnpm/lock.yaml")),
      wanted: readOrNull(join(root, "pnpm-lock.yaml")),
    }),
    install: () =>
      spawnSync("pnpm", ["install", "--frozen-lockfile"], { cwd: root, stdio: "inherit" })
        .status === 0,
    autoInstall,
    log: options.log ?? ((line) => console.error(line)),
  });
}

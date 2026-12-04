#!/usr/bin/env node
// Copyright 2026 the AAI authors. MIT license.
/**
 * Is `node_modules` installed from the checked-out `pnpm-lock.yaml`?
 *
 *   node scripts/deps-in-sync.mjs            # exit 1 on drift, naming the fix
 *   node scripts/deps-in-sync.mjs --install  # run `pnpm install --frozen-lockfile` on drift
 *
 * `--install` is what the lefthook `post-checkout` and `post-merge` jobs run, so
 * a pull, rebase or branch switch that moves the lockfile re-installs at once
 * (#2018). A git hook of that kind cannot block anything, so a failed install
 * still exits 0 there, after saying so.
 */

import { parseScriptArgs } from "./_args.mjs";
import { checkDepsInSync } from "./_assert-deps-in-sync.mjs";
import { repoRoot } from "./_fs.mjs";

const { values } = parseScriptArgs({
  script: import.meta.url,
  options: { install: { type: "boolean" } },
});
const install = values.install === true;

const outcome = checkDepsInSync(repoRoot(import.meta.url), {
  autoInstall: install,
  log: (line) => console.error(`deps-in-sync: ${line}`),
});
process.exit(outcome === "drifted" && !install ? 1 : 0);

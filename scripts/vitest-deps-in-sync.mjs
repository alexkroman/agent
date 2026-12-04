// Copyright 2026 the AAI authors. MIT license.
/**
 * The root `vitest.config.ts`'s `globalSetup`: a bare `pnpm vitest run …` from
 * the repo root refuses a `node_modules` installed for another commit before any
 * suite fails to resolve an import because of it (#2018). In a cloud session it
 * re-installs instead. Package configs do not carry it: `pnpm test` reaches them
 * through `with-worker-budget.mjs`, which already checked.
 */

import { checkDepsInSync } from "./_assert-deps-in-sync.mjs";
import { repoRoot } from "./_fs.mjs";

export default function setup() {
  if (checkDepsInSync(repoRoot(import.meta.url)) === "drifted") {
    throw new Error("node_modules is out of date: run pnpm install --frozen-lockfile");
  }
}

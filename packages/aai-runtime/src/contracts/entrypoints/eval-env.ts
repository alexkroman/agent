// Copyright 2026 the AAI authors. MIT license.
/**
 * Capability contract: `eval-env`.
 *
 * The agent env `aai eval` declared for a run: `evalAgentEnv()`, which the
 * eval openers default `env` to, for a case that calls the agent's own helpers
 * directly.
 *
 * Its own capability rather than part of `eval`: a new feature, and `eval` is
 * at its export budget (`check:api-shape`).
 *
 * Re-exported from `@alexkroman1/aai-runtime/eval`, `/eval/vitest` and
 * `/testing/vitest`. This file is not shipped and nothing imports it — it
 * exists so `pnpm check:api-contracts` can extract a report for this
 * capability alone, hash it, and hold it to a committed epoch. See
 * `scripts/api-contracts.mjs`.
 */

export { evalAgentEnv } from "../../eval-barrel.ts";

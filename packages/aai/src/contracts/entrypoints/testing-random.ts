// Copyright 2026 the AAI authors. MIT license.
/**
 * Capability contract: `testing-random`.
 *
 * `scriptedRandom` — a `RandomSource` for `createToolContext({ random })` that
 * yields chosen outcomes (die faces, list indices) in order, and throws when
 * the script runs out, when an outcome is out of range, or when the code draws
 * a different `randomInt(n)` than the one scripted.
 *
 * Split off `testing` because it is the inverse of `randomInt`'s floor, and
 * moves with `random.ts` rather than with a tool's context. Part of the
 * `testing` family: `aai-runtime`'s `testing-stubs` door mirrors the whole
 * family.
 *
 * This file is not shipped and nothing imports it — it exists so
 * `pnpm check:api-contracts` can extract a report for this capability alone,
 * hash it, and hold it to a committed epoch. See `scripts/api-contracts.mjs`.
 */

export {
  type ScriptedDraw,
  type ScriptedRandom,
  scriptedRandom,
} from "../../sdk/testing-barrel.ts";

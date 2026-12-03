// Copyright 2026 the AAI authors. MIT license.
/**
 * The run's `StartOptions.client` — which signed-in client it works for —
 * journaled as ONE step entry, exactly as the run key is (`run-key.ts`, whose
 * module doc argues the home): `start` appends it before the first dispatch,
 * under a key in the `!` space no author's `ctx.step` can mint, and the walk's
 * opening read carries it for free.
 *
 * What it buys is the step env's per-client overlay: the walk resolves the
 * client's own provider credentials once (`RuntimeOptions.credentials`) and
 * every step of the run reads its keys there before the published env.
 *
 * Reached like the key, so the divergence watch does not count it as skipped
 * work. A run with NO entry — started by nothing that knew a client, or before
 * this existed — reads `undefined` and runs on the published env alone.
 *
 * @internal
 */

import type { StepEntry } from "../journal/types.ts";
import type { DivergenceWatch } from "./divergence.ts";
import { readStartEntry, startEntry } from "./run-key.ts";

/** The journal key the run's client is stored under. */
export const RUN_CLIENT_STEP = "client!";

/** The entry `start` appends for `client`. */
export function runClientEntry(client: string, now: number = Date.now()): StepEntry {
  return startEntry(RUN_CLIENT_STEP, "client", client, now);
}

/**
 * The run's client out of the walk's opening snapshot, reached, or `undefined`.
 *
 * @internal
 */
export function readRunClient(
  settled: ReadonlyMap<string, StepEntry>,
  divergence: DivergenceWatch,
): string | undefined {
  return readStartEntry(settled, divergence, RUN_CLIENT_STEP, "client");
}

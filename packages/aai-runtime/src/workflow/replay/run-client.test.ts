// Copyright 2026 the AAI authors. MIT license.
/**
 * The run's client as a journal entry: minted by `start`, read and REACHED by
 * the walk, and absent (or blank) for a run that never had one.
 */

import { describe, expect, test } from "vitest";
import { watchDivergence } from "./divergence.ts";
import { RUN_CLIENT_STEP, readRunClient, runClientEntry } from "./run-client.ts";
import { RUN_KEY_STEP } from "./run-key.ts";

describe("runClientEntry", () => {
  test("is an `ok` entry in the `!` key space, charged no attempt", () => {
    expect(runClientEntry("u_1", 5)).toEqual({
      key: "client!",
      name: "client",
      status: "ok",
      output: "u_1",
      attempts: 0,
      startedAt: 5,
      finishedAt: 5,
    });
    // Not producible by `${name}#${occurrence}`, and not the run key's slot.
    expect(RUN_CLIENT_STEP).not.toMatch(/#/);
    expect(RUN_CLIENT_STEP).not.toBe(RUN_KEY_STEP);
  });
});

describe("readRunClient", () => {
  test("answers the journaled client and REACHES it, so the next step is not refused", () => {
    const entry = runClientEntry("u_1", 1);
    const settled = new Map([[entry.key, entry]]);
    const divergence = watchDivergence([entry]);
    expect(readRunClient(settled, divergence)).toBe("u_1");
    expect(divergence.reach("research#0", "research", undefined)).toBeUndefined();
  });

  test("an unreached client entry WOULD refuse the next step — the reach is load-bearing", () => {
    const divergence = watchDivergence([runClientEntry("u_1", 1)]);
    expect(divergence.reach("research#0", "research", undefined)).toBeDefined();
  });

  test("no entry, or one that is not a string, reads `undefined`", () => {
    expect(readRunClient(new Map(), watchDivergence([]))).toBeUndefined();
    for (const output of [42, null]) {
      const entry = { ...runClientEntry("u_1", 1), output };
      const settled = new Map([[entry.key, entry]]);
      expect(readRunClient(settled, watchDivergence([entry]))).toBeUndefined();
    }
  });
});

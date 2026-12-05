// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />
/**
 * Template coverage ratchet for the agent-facing public API.
 *
 * Every export on the example-facing surface of the published packages must be
 * exercised by a shipped template (or the scaffold) or listed in
 * `template-api-allowlist.json`, and no entry there may be stale. The
 * computation, the scope derivation and the argument for the allowlist live in
 * `scripts/_template-api-coverage.mjs`, imported here as a real value: the same
 * function backs `pnpm check:template-api`, which `check.mjs` runs in its
 * no-build `ratchets` phase so a new export fails up front rather than only
 * under `test:coverage`. This spec keeps the ratchet in the package's own test
 * run, one assertion per module.
 */

import { describe, expect, test } from "vitest";
import { sole } from "./_template-support.ts";

type SpecCoverage = {
  spec: string;
  exported: number;
  newlyUnexercised: string[];
  stale: string[];
};

type CoverageModule = {
  templateApiCoverage: () => {
    specs: string[];
    allowlistKeys: string[];
    totalUsed: number;
    perSpec: SpecCoverage[];
  };
  NEW_EXPORT_ADVICE: string;
  STALE_ADVICE: string;
};

const coverageModule = sole(
  import.meta.glob<CoverageModule>("../../../scripts/_template-api-coverage.mjs", { eager: true }),
);
if (!coverageModule) throw new Error("scripts/_template-api-coverage.mjs did not load");

const { specs, allowlistKeys, totalUsed, perSpec } = coverageModule.templateApiCoverage();

describe("template API coverage ratchet", () => {
  test("templates import from the scoped packages at all", () => {
    // Sanity guard: if the parser or the walker regresses to finding
    // nothing, every per-module assertion below would pass vacuously.
    expect(specs.length).toBeGreaterThan(0);
    expect(totalUsed).toBeGreaterThan(0);
  });

  test("allowlist keys match the scoped module list", () => {
    expect(allowlistKeys).toEqual(specs);
  });

  test.each(perSpec)("$spec: unexercised exports match the allowlist", (coverage) => {
    expect(coverage.exported).toBeGreaterThan(0);
    expect(
      coverage.newlyUnexercised,
      `Public exports of ${coverage.spec} that no template exercises. ${coverageModule.NEW_EXPORT_ADVICE}`,
    ).toEqual([]);
    expect(
      coverage.stale,
      `Stale template-api-allowlist.json entries for ${coverage.spec}. ${coverageModule.STALE_ADVICE}`,
    ).toEqual([]);
  });
});

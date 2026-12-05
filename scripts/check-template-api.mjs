#!/usr/bin/env node
// Copyright 2026 the AAI authors. MIT license.
/**
 * `pnpm check:template-api`: every export on the example-facing surface is
 * exercised by a shipped template or listed in
 * `packages/aai-templates/template-api-allowlist.json`, and no entry there is
 * stale.
 *
 * The computation, and why the ratchet exists, is `_template-api-coverage.mjs`;
 * `packages/aai-templates/src/template-api-coverage.test.ts` asserts on the same
 * result under `test:coverage`. This entry runs it with no build, so it sits in
 * `check.mjs`'s `ratchets` phase and a new export fails in about a second.
 *
 *   node scripts/check-template-api.mjs
 */

import { parseScriptArgs } from "./_args.mjs";
import { NEW_EXPORT_ADVICE, STALE_ADVICE, templateApiCoverage } from "./_template-api-coverage.mjs";

parseScriptArgs({ script: import.meta.url, options: {} });

const GATE = "check-template-api";
const { specs, allowlistKeys, totalUsed, perSpec } = templateApiCoverage();

let failed = false;
const fail = (message) => {
  failed = true;
  console.error(`${GATE}: ${message}`);
};

// Floors, so a walker or parser that regressed to finding nothing cannot pass.
if (specs.length === 0) fail("no example-facing subpath resolved from the contract tree.");
if (totalUsed === 0)
  fail("the templates import nothing from the scoped packages — the walk is blind.");
if (allowlistKeys.join("\n") !== specs.join("\n")) {
  fail(
    `template-api-allowlist.json keys (${allowlistKeys.join(", ")}) do not match the ` +
      `example-facing modules (${specs.join(", ")}).`,
  );
}
for (const { spec, exported, newlyUnexercised, stale } of perSpec) {
  if (exported === 0) fail(`${spec} exports nothing — its entry did not parse.`);
  if (newlyUnexercised.length > 0) {
    fail(
      `public exports of ${spec} that no template exercises:\n` +
        newlyUnexercised.map((name) => `    ${name}\n`).join("") +
        `  ${NEW_EXPORT_ADVICE}`,
    );
  }
  if (stale.length > 0) {
    fail(
      `stale allowlist entries for ${spec}:\n` +
        stale.map((name) => `    ${name}\n`).join("") +
        `  ${STALE_ADVICE}`,
    );
  }
}

if (failed) process.exit(1);
console.log(
  `${GATE}: ${specs.length} example-facing module(s); every unexercised export is allowlisted. ✓`,
);

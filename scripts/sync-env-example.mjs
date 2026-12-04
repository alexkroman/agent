#!/usr/bin/env node

/**
 * Generate the repo-root `.env.example` from the platform server's env catalog
 * (`SERVER_ENV_VARS` in packages/aai-server/src/server-env.ts).
 *
 * The example used to be hand-written, and it drifted: it listed per-app
 * database variables nothing read and omitted `AAI_PUBLIC_ORIGIN`, which the
 * platform tier refuses to boot without (issue #1903). Generated, a variable it
 * documents is one the catalog holds, and a knob's example is the default its
 * parser really applies.
 *
 *   node scripts/sync-env-example.mjs           # write .env.example
 *   node scripts/sync-env-example.mjs --check   # fail if it is stale
 */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parseCheckFlag } from "./_args.mjs";

const TARGET = fileURLToPath(new URL("../.env.example", import.meta.url));

/** @type {{ renderEnvExample: () => string }} */
const { renderEnvExample } = await import(
  new URL("../packages/aai-server/src/server-env.ts", import.meta.url).href
);

const expected = renderEnvExample();
let current = "";
try {
  current = readFileSync(TARGET, "utf8");
} catch {
  // A missing file is just stale.
}

if (!parseCheckFlag(import.meta.url)) {
  if (expected !== current) writeFileSync(TARGET, expected);
  console.log(
    `sync-env-example: .env.example ${expected === current ? "already current" : "rewritten"}.`,
  );
  process.exit(0);
}

if (expected === current) {
  console.log("sync-env-example: .env.example matches the server env catalog. ✓");
  process.exit(0);
}

console.error(
  "\nsync-env-example: .env.example is stale.\n\n" +
    "It is generated from SERVER_ENV_VARS (packages/aai-server/src/server-env.ts),\n" +
    "the catalog the server's numeric knobs are parsed from — so a stale copy is\n" +
    "a variable the docs name and the server does not read, or a wrong default.\n\n" +
    "Run `pnpm sync:env-example` and commit the result.\n",
);
process.exit(1);

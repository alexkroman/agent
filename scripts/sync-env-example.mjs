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

import { fileURLToPath } from "node:url";

import { parseCheckFlag } from "./_args.mjs";
import { syncFiles } from "./_sync.mjs";

/** @type {{ renderEnvExample: () => string }} */
const { renderEnvExample } = await import(
  new URL("../packages/aai-server/src/server-env.ts", import.meta.url).href
);

syncFiles({
  name: "sync-env-example",
  check: parseCheckFlag(import.meta.url),
  targets: [
    {
      path: fileURLToPath(new URL("../.env.example", import.meta.url)),
      label: ".env.example",
      expected: renderEnvExample(),
    },
  ],
  matches: "matches the server env catalog",
  why:
    "It is generated from SERVER_ENV_VARS (packages/aai-server/src/server-env.ts),\n" +
    "the catalog the server's numeric knobs are parsed from — so a stale copy is\n" +
    "a variable the docs name and the server does not read, or a wrong default.",
  fix: "pnpm sync:env-example",
});

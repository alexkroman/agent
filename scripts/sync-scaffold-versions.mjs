#!/usr/bin/env node

/**
 * Syncs the scaffold package.json against the workspace:
 *
 * - Workspace dependency versions (@alexkroman1/*) become ^x.y.z ranges
 *   matching the current workspace package versions.
 * - Shared third-party deps (react, vite, typescript, ...) are copied from
 *   the workspace package that declares them, so the scaffold never drifts
 *   from what the repo actually builds and tests with. (The scaffold is
 *   deliberately excluded from syncpack — see .syncpackrc.json — so this
 *   script is the only guard.)
 * - A `catalog:` specifier is RESOLVED to the range the catalog holds, never
 *   copied. `catalog:` is a pnpm workspace protocol and the scaffold ships to
 *   users, where npm reads it as an unsatisfiable range — so a catalogued
 *   dependency is precisely the case this script has to translate. Copying it
 *   verbatim is what the catalog migration silently started doing, and the
 *   symptom would not have appeared here: this script runs UNCHECKED from the
 *   `version` script after `changeset version`, so the first sign would have
 *   been `aai init` failing at its own install step for every user.
 * - `packageManager` is copied from the root package.json.
 * - Every key of `pkgMap` and `sharedDepSources` is REQUIRED in the scaffold:
 *   a key the scaffold lacks is added (and `--check` fails naming it) rather
 *   than skipped, because a skipped key means the dependency silently does not
 *   ship. A key that is deliberately optional says so with
 *   `{ source, optional: true }`, and is then only synced when present.
 *
 * Run automatically after `changeset version` in the release workflow.
 * Pass `--check` to report drift and exit 1 without writing.
 *
 * The transform is `_scaffold-sync.mjs`'s pure `syncScaffold`, specced in
 * `aai-gates/src/scaffold-sync.test.ts`; this file reads, prints and writes.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";

import { parseCheckFlag } from "./_args.mjs";
import { readManifest, repoRoot } from "./_fs.mjs";
import { syncScaffold } from "./_scaffold-sync.mjs";

const checkOnly = parseCheckFlag(import.meta.url);
const root = repoRoot(import.meta.url);
const scaffoldPath = join(root, "packages/aai-templates/scaffold/package.json");
const workspacePath = join(root, "pnpm-workspace.yaml");

/** Workspace packages whose *own* version the scaffold must track. */
const pkgMap = {
  "@alexkroman1/aai": "packages/aai/package.json",
  "@alexkroman1/aai-ui": "packages/aai-ui/package.json",
  "@alexkroman1/aai-cli": "packages/aai-cli/package.json",
  "@alexkroman1/aai-runtime": "packages/aai-runtime/package.json",
};

/**
 * Shared third-party deps: dep name → workspace package.json that declares
 * the authoritative range (searched across dependencies, devDependencies,
 * and peerDependencies). A missing key is ADDED to the scaffold — in
 * `devDependencies` when the source declares it ONLY there, otherwise
 * `dependencies`. To make a key optional (synced only when the scaffold
 * already has it), write `{ source: "<path>", optional: true }` instead of the
 * bare path.
 */
/** @type {Record<string, string | { source: string, optional?: boolean }>} */
const sharedDepSources = {
  react: "packages/aai-ui/package.json",
  "react-dom": "packages/aai-ui/package.json",
  "@types/react": "packages/aai-ui/package.json",
  "@types/react-dom": "packages/aai-ui/package.json",
  tailwindcss: "packages/aai-ui/package.json",
  "@tailwindcss/vite": "packages/aai-ui/package.json",
  "@vitejs/plugin-react": "packages/aai-ui/package.json",
  vite: "packages/aai-cli/package.json",
  // What a `client.tsx` spec renders with (`render(<Page />, { wrapper:
  // session.wrapper })` under `// @vitest-environment jsdom`), as the shipped
  // agent guide tells users to write one; the exemplar is
  // `pizza-ordering-agent/order-sidebar.test.tsx`.
  jsdom: "packages/aai-ui/package.json",
  "@testing-library/react": "packages/aai-ui/package.json",
  zod: "packages/aai/package.json",
  // Same shape as the two above, for the same reason: a template's `agent.ts`
  // imports `setup` from `xstate` DIRECTLY (a machine is authored, not wrapped),
  // and xstate reaches a project only through `@alexkroman1/aai` — which npm
  // hoists and pnpm does not. Without the declaration a scaffolded project that
  // uses `flow()` fails to resolve it under pnpm and resolves it by accident
  // under npm, which is the worse of the two.
  xstate: "packages/aai/package.json",
  typescript: "package.json",
  vitest: "package.json",
  "@types/node": "package.json",
};

/** Print `message` as this script's error and exit 1. */
function fail(message) {
  console.error(`sync-scaffold-versions: ${message}`);
  process.exit(1);
}

/** The workspace catalogs: `catalog` is the default, `catalogs` the named ones. */
const workspace = (() => {
  let text;
  try {
    text = readFileSync(workspacePath, "utf8");
  } catch (err) {
    fail(`failed to read ${workspacePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    return parseYaml(text) ?? {};
  } catch (err) {
    fail(`failed to parse ${workspacePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
})();

const sourcePaths = new Set(
  Object.values(sharedDepSources).map((entry) =>
    typeof entry === "string" ? entry : entry.source,
  ),
);
const { next, changes, errors } = syncScaffold(readManifest(scaffoldPath), {
  pkgVersions: Object.fromEntries(
    Object.entries(pkgMap).map(([dep, source]) => [
      dep,
      { source, version: readManifest(join(root, source)).version },
    ]),
  ),
  sharedDeps: sharedDepSources,
  manifests: Object.fromEntries(
    [...sourcePaths].map((source) => [source, readManifest(join(root, source))]),
  ),
  workspace,
  packageManager: readManifest(join(root, "package.json")).packageManager,
});

// Refuse before printing a single change: the caller is about to write this
// manifest, and it ships, so an unresolved range is worse than no write at all.
if (errors.length > 0) {
  for (const error of errors) console.error(`sync-scaffold-versions: ${error}`);
  process.exit(1);
}

for (const change of changes) console.log(change);

if (changes.length > 0) {
  if (checkOnly) {
    console.error("sync-scaffold-versions: scaffold package.json is out of sync (see above).");
    console.error("Run `pnpm sync:scaffold` to fix.");
    process.exit(1);
  }
  try {
    writeFileSync(scaffoldPath, `${JSON.stringify(next, null, 2)}\n`);
  } catch (err) {
    fail(`failed to write ${scaffoldPath}: ${err instanceof Error ? err.message : String(err)}`);
  }
  console.log("Scaffold package.json updated.");
} else {
  console.log("Scaffold package.json already in sync.");
}

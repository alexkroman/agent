// Copyright 2026 the AAI authors. MIT license.
/**
 * Make sure the publishable packages' emitted `dist/*.d.ts` are not older than
 * their `src/` before a script reads them.
 *
 * `api-report.mjs`, `api-contracts.mjs` and `docs-markdown.mjs` all analyse the
 * BUILT declarations. Run straight after a signature edit without a rebuild,
 * they used to produce reports, epoch verdicts and docs from the old
 * declarations, and nothing said so (#1899). `pnpm check`/`pnpm fix` build
 * first; the standalone scripts the `api-contract-epoch-bump` skill names did
 * not.
 *
 * The mtime comparison is only a GUESS, which is why a stale-looking `dist`
 * triggers `pnpm build` rather than a failure. A turbo cache hit does not rewrite
 * `dist/`, and a CI job restores it from a cache with its archived mtimes, so a
 * byte-correct `dist` often looks older than a freshly checked-out `src`. Turbo
 * decides staleness by hashing inputs, so the build it runs is either a
 * sub-second no-op or the rebuild that was needed. After it succeeds the entry
 * `.d.ts` mtimes are stamped to now, so a cache hit is paid for once rather than
 * on every later run.
 *
 * Under turbo (`TURBO_HASH`) it never builds: a nested `turbo run build` races
 * sibling tasks reading `dist/` (the same rule `ensure-guest-harness.mjs` keeps).
 * There it fails instead, naming `pnpm build`.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { typedEntryPoints } from "./_api-surface.mjs";
import { decideDistFreshness } from "./_dist-freshness.mjs";
import { publishablePackages, readManifest, stampFresh } from "./_fs.mjs";

const SOURCE = /\.(ts|tsx)$/;
const NOT_SOURCE = /\.(test|test-d|bench)\.(ts|tsx)$|\.d\.ts$/;

/** Newest mtime of a non-test `.ts`/`.tsx` file under `dir`, or 0. */
function newestSourceMtime(dir) {
  let newest = 0;
  if (!existsSync(dir)) return newest;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      newest = Math.max(newest, newestSourceMtime(path));
    } else if (SOURCE.test(entry.name) && !NOT_SOURCE.test(entry.name)) {
      newest = Math.max(newest, statSync(path).mtimeMs);
    }
  }
  return newest;
}

/**
 * Read the filesystem into what `_dist-freshness.mjs` decides on: per package, its
 * newest source mtime and each typed entry point's `.d.ts` mtime (`null` when
 * missing).
 *
 * @param {string} root - repository root
 * @returns {{ name: string, newestSource: number, entries: { types: string, mtime: number | null }[] }[]}
 */
export function measureDist(root) {
  return publishablePackages(root).map((dir) => {
    const packageDir = join(root, dir);
    const manifest = readManifest(join(packageDir, "package.json"));
    return {
      name: manifest.name ?? dir,
      newestSource: newestSourceMtime(join(packageDir, "src")),
      entries: typedEntryPoints(manifest).map(({ types }) => {
        const path = join(packageDir, types);
        return { types, mtime: existsSync(path) ? statSync(path).mtimeMs : null };
      }),
    };
  });
}

/** Stamp every typed entry point's `.d.ts` fresh, after a successful build. */
function stampEntries(root) {
  stampFresh(
    publishablePackages(root).flatMap((dir) =>
      typedEntryPoints(readManifest(join(root, dir, "package.json"))).map(({ types }) =>
        join(root, dir, types),
      ),
    ),
  );
}

function runBuild(root) {
  // stdout to stderr: some callers print their result on stdout.
  execFileSync("pnpm", ["build"], { cwd: root, stdio: ["ignore", 2, 2] });
}

/**
 * Rebuild when `dist` looks stale (outside turbo), or exit 1 naming `pnpm build`
 * (inside turbo, or when the build fails). The decision is
 * `_dist-freshness.mjs`'s; this supplies the real filesystem and build.
 *
 * @param {string} root - repository root
 * @param {string} label - the calling script, for messages
 * @returns {"fresh" | "built"}
 */
export function ensureDistFresh(root, label) {
  const outcome = decideDistFreshness(root, label, {
    measure: measureDist,
    build: runBuild,
    stamp: stampEntries,
    env: process.env,
    log: (line) => console.error(line),
  });
  if (outcome === "failed") process.exit(1);
  return outcome;
}

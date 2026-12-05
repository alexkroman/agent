// Copyright 2026 the AAI authors. MIT license.
/**
 * The template API coverage ratchet, as data: which published exports no
 * shipped example exercises, against `packages/aai-templates/template-api-allowlist.json`.
 *
 * Two readers, one computation. `packages/aai-templates/src/template-api-coverage.test.ts`
 * asserts on {@link templateApiCoverage} under `test:coverage`, and
 * `check-template-api.mjs` (`pnpm check:template-api`) runs it in
 * `check.mjs`'s `ratchets` phase, so a new export with no template use and no
 * allowlist entry fails in about a second rather than near the end of
 * `check:local` (#1973). It is a static parse of source (oxc-parser module
 * records): no build, no SDK code executed, type-only exports included.
 *
 * The templates are the reference consumers of the SDK: every export a template
 * exercises is demonstrably useful, documented by example, and protected by the
 * template tests. The allowlist is a baseline that may only shrink:
 *
 * - A NEW public export that no template exercises fails. Add or extend a
 *   template that uses it, or consciously record it in the allowlist.
 * - A stale allowlist entry (the export gained template coverage, was renamed,
 *   or was removed) also fails, so the baseline ratchets down.
 *
 * There is deliberately no `--update`: an addition should be a hand edit in a
 * reviewable diff. A wholesale regeneration (a scope change) is a throwaway
 * script reusing the functions below — run `biome check --write` on the result,
 * because `JSON.stringify(x, null, 2)` expands an array Biome collapses.
 *
 * **An entry is not an accusation.** An audit of the `@alexkroman1/aai` root
 * barrel found its sixty unexercised names were deliberate re-exports of a
 * narrower subpath (each argued in `index.ts`), annotation-only types templates
 * get by inference, and two documented values. An export whose reader
 * ANNOTATES with it rather than calling it is a legitimate third case, so the
 * entries are a plain list with no verdict.
 *
 * Knip cannot express this: it counts ANY usage, and nearly every SDK export is
 * used by the host/server packages, whereas this asks "does a TEMPLATE
 * exercise it?".
 *
 * Scope is DERIVED from `exampleFacingSubpaths()` in `_api-contracts-tree.mjs`
 * — the same function that decides what `check:api-contracts` versions, minus a
 * written deny-list — so a new authoring subpath joins this ratchet the moment
 * it is published. The corpus is both halves of what ships to a user as an
 * example: the templates AND the scaffold, whose `server.mjs` is the only
 * exerciser of `@alexkroman1/aai-ui/client-dir`.
 *
 * Reads only; writes nothing and spawns nothing.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "oxc-parser";

import { contractPackages, exampleFacingSubpaths } from "./_api-contracts-tree.mjs";
import { compareNames } from "./_fs.mjs";

/** The PACKAGES directory: `scripts/` sits beside it. */
const PACKAGES_DIR = fileURLToPath(new URL("../packages", import.meta.url));
const TEMPLATES_PKG = path.join(PACKAGES_DIR, "aai-templates");
const ALLOWLIST_PATH = path.join(TEMPLATES_PKG, "template-api-allowlist.json");

/**
 * Module specifier → sibling package dir + package.json exports subpath.
 *
 * @returns {Record<string, { pkg: string, subpath: string }>}
 */
function scopedModules() {
  return Object.fromEntries(
    contractPackages().flatMap((pkg) =>
      Object.entries(exampleFacingSubpaths(pkg)).map(([spec, subpath]) => [
        spec,
        { pkg: pkg.key, subpath },
      ]),
    ),
  );
}

/** @param {string} file */
function parseModule(file) {
  const result = parseSync(file, readFileSync(file, "utf8"));
  const fatal = result.errors.filter((e) => e.severity === "Error");
  if (fatal.length > 0) {
    throw new Error(`Parse errors in ${file}: ${fatal.map((e) => e.message).join("; ")}`);
  }
  return result.module;
}

/**
 * Resolve the `@dev/source` entry file for a package.json exports subpath.
 *
 * @param {{ pkg: string, subpath: string }} scoped
 */
function entryFileFor({ pkg, subpath }) {
  const pkgDir = path.join(PACKAGES_DIR, pkg);
  /** @type {{ exports?: Record<string, Record<string, string> | string> }} */
  const manifest = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  const entry = manifest.exports?.[subpath];
  const source = typeof entry === "object" ? entry["@dev/source"] : undefined;
  if (!source) throw new Error(`${pkg} package.json exports["${subpath}"] has no @dev/source`);
  return path.join(pkgDir, source);
}

/**
 * Resolve a relative re-export specifier the way the bundlers do.
 *
 * @param {string} fromFile
 * @param {string} spec
 */
function resolveRelative(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // try the next candidate
    }
  }
  throw new Error(`Cannot resolve re-export "${spec}" from ${fromFile}`);
}

/**
 * All export names reachable from an entry file, following relative
 * `export * from` chains (the barrel style the SDK uses). Named re-exports
 * carry their name inline, so only star re-exports recurse.
 *
 * @param {string} file
 * @param {Set<string>} [seen]
 * @returns {Set<string>}
 */
function collectExports(file, seen = new Set()) {
  /** @type {Set<string>} */
  const names = new Set();
  if (seen.has(file)) return names;
  seen.add(file);
  const entries = parseModule(file).staticExports.flatMap((statement) => statement.entries);
  for (const entry of entries) {
    if (entry.exportName.kind === "Name" && entry.exportName.name) {
      names.add(entry.exportName.name);
    } else if (entry.exportName.kind === "Default") {
      names.add("default");
    } else if (entry.importName.kind === "AllButDefault" && entry.moduleRequest) {
      const target = resolveRelative(file, entry.moduleRequest.value);
      for (const name of collectExports(target, seen)) names.add(name);
    }
  }
  return names;
}

/**
 * Every source file in one shipped-example tree. `.mjs` is included for the
 * scaffold's `server.mjs`.
 *
 * @param {string} dir
 * @param {string[]} [out]
 */
function walkExampleSources(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "__snapshots__" || name === "node_modules") continue;
    const filePath = path.join(dir, name);
    if (statSync(filePath).isDirectory()) walkExampleSources(filePath, out);
    else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(filePath);
  }
  return out;
}

/**
 * Every name the examples import (or re-export) from each scoped module. A
 * namespace import marks the whole module exercised via the `"*"` sentinel.
 *
 * @param {string[]} specs
 * @returns {Map<string, Set<string>>}
 */
function collectTemplateUsage(specs) {
  /** @type {Map<string, Set<string>>} */
  const used = new Map(specs.map((spec) => [spec, new Set()]));
  /** @param {string} spec @param {{ kind: string, name?: string | null }} importName */
  const record = (spec, importName) => {
    const bucket = used.get(spec);
    if (!bucket) return;
    if (importName.kind === "Name" && importName.name) bucket.add(importName.name);
    else if (importName.kind === "Default") bucket.add("default");
    else if (importName.kind === "NamespaceObject" || importName.kind === "All") bucket.add("*");
  };
  const files = [
    ...walkExampleSources(path.join(TEMPLATES_PKG, "templates")),
    ...walkExampleSources(path.join(TEMPLATES_PKG, "scaffold")),
  ];
  for (const file of files) {
    const mod = parseModule(file);
    for (const imp of mod.staticImports) {
      for (const entry of imp.entries) record(imp.moduleRequest.value, entry.importName);
    }
    for (const statement of mod.staticExports) {
      for (const entry of statement.entries) {
        if (entry.moduleRequest) record(entry.moduleRequest.value, entry.importName);
      }
    }
  }
  return used;
}

/**
 * @typedef {object} SpecCoverage
 * @property {string} spec The module specifier, e.g. `@alexkroman1/aai`.
 * @property {number} exported How many names its entry exports.
 * @property {string[]} newlyUnexercised Exported, unexercised, and not allowlisted.
 * @property {string[]} stale Allowlisted but exercised, renamed or gone.
 */

/**
 * The whole ratchet's inputs and verdict.
 *
 * @returns {{ specs: string[], allowlistKeys: string[], totalUsed: number, perSpec: SpecCoverage[] }}
 */
export function templateApiCoverage() {
  const scoped = scopedModules();
  const specs = Object.keys(scoped).sort(compareNames);
  /** @type {Record<string, string[]>} */
  const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
  const usage = collectTemplateUsage(specs);
  const perSpec = specs.map((spec) => {
    const exported = collectExports(
      entryFileFor(/** @type {{ pkg: string, subpath: string }} */ (scoped[spec])),
    );
    const used = usage.get(spec) ?? new Set();
    const unexercised = used.has("*")
      ? []
      : [...exported].filter((name) => !used.has(name)).sort(compareNames);
    const baseline = new Set(allowlist[spec] ?? []);
    return {
      spec,
      exported: exported.size,
      newlyUnexercised: unexercised.filter((name) => !baseline.has(name)),
      stale: [...baseline].filter((name) => !unexercised.includes(name)).sort(compareNames),
    };
  });
  const totalUsed = specs.reduce((sum, spec) => sum + (usage.get(spec)?.size ?? 0), 0);
  return { specs, allowlistKeys: Object.keys(allowlist).sort(compareNames), totalUsed, perSpec };
}

/** The advice a failure prints, shared by both readers. */
export const NEW_EXPORT_ADVICE =
  "Add or extend a template that uses them, or record them in " +
  "packages/aai-templates/template-api-allowlist.json if leaving them without " +
  "an example is a conscious choice.";
export const STALE_ADVICE =
  "Each is now exercised by a template, renamed, or no longer exported. Remove " +
  "them from packages/aai-templates/template-api-allowlist.json so the baseline only ratchets down.";

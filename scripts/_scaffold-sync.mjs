// Copyright 2026 the AAI authors. MIT license.
/**
 * The manifest transform behind `sync-scaffold-versions.mjs`, as a pure
 * function: `(scaffold, inputs) -> { next, changes, errors }`.
 *
 * Imports nothing, so `aai-gates` imports it as a real value
 * (`scaffold-sync.test.ts`); the script reads the manifests and the workspace
 * catalog, calls this, and prints, writes or fails. The script runs UNCHECKED
 * after `changeset version`, so this spec is the only thing between a
 * regression here and a dependency missing from every `aai init` project
 * (#2016). The rules themselves are documented in the script's header.
 */

const WORKSPACE_PROTOCOLS = ["catalog:", "workspace:"];

/** `record` with its keys in the order package managers write them. */
function sortedKeys(record) {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Resolve a specifier to a literal range, translating `catalog:` (the default
 * catalog) and `catalog:<name>` (a named one). Anything else passes through.
 *
 * @returns {{ range: string } | { error: string }}
 */
export function resolveSpecifier(spec, dep, source, workspace) {
  if (!spec.startsWith("catalog:")) return { range: spec };

  const name = spec.slice("catalog:".length).trim() || "default";
  const catalog = name === "default" ? workspace.catalog : workspace.catalogs?.[name];
  if (!catalog) {
    return {
      error:
        `${source} declares "${dep}": "${spec}", but pnpm-workspace.yaml has no ` +
        `${name === "default" ? "`catalog:`" : `\`catalogs.${name}\``} block.`,
    };
  }
  const range = catalog[dep];
  if (typeof range !== "string" || range.length === 0) {
    return {
      error: `${source} declares "${dep}": "${spec}", but the ${name} catalog has no entry for "${dep}".`,
    };
  }
  // Catalogs do not nest, so a `catalog:` here is a malformed entry.
  if (range.startsWith("catalog:")) {
    return {
      error: `the ${name} catalog maps "${dep}" to "${range}", which is not a version range.`,
    };
  }
  return { range };
}

/**
 * @typedef {{ source: string, optional?: boolean }} SharedDepEntry
 * @typedef {{
 *   pkgVersions: Record<string, { source: string, version: unknown }>,
 *   sharedDeps: Record<string, string | SharedDepEntry>,
 *   manifests: Record<string, Record<string, any>>,
 *   workspace: { catalog?: Record<string, string>, catalogs?: Record<string, Record<string, string>> },
 *   packageManager?: unknown,
 * }} SyncInputs
 */

/**
 * Set the range for `dep` in whichever section of `next` already declares it.
 * When no section does, add it to `addTo` — unless `optional`, which leaves it
 * absent. Mutates `next` and appends to `changes`.
 */
function syncDep(
  next,
  changes,
  dep,
  range,
  source,
  { addTo = "dependencies", optional = false } = {},
) {
  let present = false;
  for (const section of ["dependencies", "devDependencies"]) {
    if (next[section]?.[dep] === undefined) continue;
    present = true;
    if (next[section][dep] !== range) {
      changes.push(`${section}.${dep}: ${next[section][dep]} → ${range} (from ${source})`);
      next[section][dep] = range;
    }
  }
  if (present || optional) return;
  changes.push(`${addTo}.${dep}: missing → ${range} (from ${source})`);
  next[addTo] = sortedKeys({ ...next[addTo], [dep]: range });
}

/**
 * What one `sharedDepSources` entry asks for: the literal range, the section a
 * missing key is added to, and whether it is optional — or why it cannot be.
 *
 * @returns {{ range: string, addTo: string, optional: boolean } | { error: string }}
 */
function sharedDepTarget(dep, entry, manifests, workspace) {
  const { source, optional = false } = typeof entry === "string" ? { source: entry } : entry;
  const pkg = manifests[source] ?? {};
  const declared =
    pkg.dependencies?.[dep] ?? pkg.devDependencies?.[dep] ?? pkg.peerDependencies?.[dep];
  if (typeof declared !== "string" || declared.length === 0) {
    return { error: `${source} no longer declares "${dep}" — update sharedDepSources.` };
  }
  const resolved = resolveSpecifier(declared, dep, source, workspace);
  if ("error" in resolved) return resolved;
  // A peer of the source is needed at runtime, like a dependency; only a dep
  // the source keeps in devDependencies alone is a dev dependency here.
  const runtime = pkg.dependencies?.[dep] ?? pkg.peerDependencies?.[dep];
  return {
    range: resolved.range,
    addTo: runtime === undefined ? "devDependencies" : "dependencies",
    optional,
  };
}

/**
 * Every specifier in `manifest` that is a pnpm workspace protocol. Independent
 * of the maps: a dep nobody listed in them and hand-edited to `catalog:` is
 * synced by nothing, and the scaffold ships where the protocol is unsatisfiable.
 */
function leakedProtocols(manifest) {
  const errors = [];
  for (const section of ["dependencies", "devDependencies", "peerDependencies"]) {
    for (const [dep, spec] of Object.entries(manifest[section] ?? {})) {
      if (typeof spec === "string" && WORKSPACE_PROTOCOLS.some((p) => spec.startsWith(p))) {
        errors.push(
          `${section}.${dep}: ${spec} is a pnpm workspace protocol, unsatisfiable where the ` +
            "scaffold ships; replace it with a literal range.",
        );
      }
    }
  }
  return errors;
}

/**
 * The scaffold manifest as it should be, every change as a printable line, and
 * every reason the sync must refuse to write. `scaffold` is not mutated.
 *
 * @param {Record<string, any>} scaffold
 * @param {SyncInputs} inputs
 * @returns {{ next: Record<string, any>, changes: string[], errors: string[] }}
 */
export function syncScaffold(
  scaffold,
  { pkgVersions, sharedDeps, manifests, workspace, packageManager },
) {
  const next = structuredClone(scaffold);
  const changes = [];
  const errors = [];

  for (const [dep, { source, version }] of Object.entries(pkgVersions)) {
    // Never let a missing version become a literal "^undefined" in the scaffold.
    if (typeof version !== "string" || version.length === 0) {
      errors.push(`${source} has no valid "version" field (got ${JSON.stringify(version)}).`);
      continue;
    }
    syncDep(next, changes, dep, `^${version}`, source);
  }

  for (const [dep, entry] of Object.entries(sharedDeps)) {
    const target = sharedDepTarget(dep, entry, manifests, workspace);
    if ("error" in target) {
      errors.push(target.error);
      continue;
    }
    const source = typeof entry === "string" ? entry : entry.source;
    syncDep(next, changes, dep, target.range, source, target);
  }

  errors.push(...leakedProtocols(next));

  if (typeof packageManager === "string" && next.packageManager !== packageManager) {
    changes.push(`packageManager: ${next.packageManager} → ${packageManager} (from package.json)`);
    next.packageManager = packageManager;
  }

  return { next, changes, errors };
}

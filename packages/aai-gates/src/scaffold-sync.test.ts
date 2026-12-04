// Copyright 2026 the AAI authors. MIT license.
/**
 * `scripts/sync-scaffold-versions.mjs` runs UNCHECKED after `changeset version`,
 * so a regression in it first shows up as a dependency missing from every
 * `aai init` project (#2016). Its transform is `_scaffold-sync.mjs`'s pure
 * `syncScaffold`, which imports nothing, so it is imported here as a real value
 * (the pure-module exception in this package's guide) and driven with
 * in-memory manifests.
 */

import { describe, expect, test } from "vitest";
import { sole } from "./_gate-support.ts";

type Manifest = Record<string, unknown> & {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  packageManager?: string;
};
type Inputs = {
  pkgVersions: Record<string, { source: string; version: unknown }>;
  sharedDeps: Record<string, string | { source: string; optional?: boolean }>;
  manifests: Record<string, Manifest>;
  workspace: {
    catalog?: Record<string, string>;
    catalogs?: Record<string, Record<string, string>>;
  };
  packageManager?: unknown;
};
type Result = { next: Manifest; changes: string[]; errors: string[] };

const { syncScaffold } =
  sole(
    import.meta.glob<{ syncScaffold: (scaffold: Manifest, inputs: Inputs) => Result }>(
      "../../../scripts/_scaffold-sync.mjs",
      { eager: true },
    ),
  ) ?? {};

const UI = "packages/aai-ui/package.json";

/** Inputs with one shared dep `react` sourced from aai-ui, overridable per case. */
function inputs(overrides: Partial<Inputs> = {}): Inputs {
  return {
    pkgVersions: { "@alexkroman1/aai": { source: "packages/aai/package.json", version: "1.2.3" } },
    sharedDeps: { react: UI },
    manifests: { [UI]: { peerDependencies: { react: "^19.0.0" } } },
    workspace: {},
    ...overrides,
  };
}

const sync = (scaffold: Manifest, overrides?: Partial<Inputs>): Result => {
  if (!syncScaffold) throw new Error("_scaffold-sync.mjs no longer exports syncScaffold");
  return syncScaffold(scaffold, inputs(overrides));
};

const inSync: Manifest = {
  dependencies: { "@alexkroman1/aai": "^1.2.3", react: "^19.0.0" },
};

describe("syncScaffold", () => {
  test("an in-sync scaffold has no changes and is not mutated", () => {
    const scaffold = structuredClone(inSync);
    const { next, changes, errors } = sync(scaffold);
    expect(errors).toEqual([]);
    expect(changes).toEqual([]);
    expect(next).toEqual(inSync);
    expect(scaffold).toEqual(inSync);
  });

  test("a drifted range is reported and replaced in the section that holds it", () => {
    const { next, changes } = sync({
      dependencies: { "@alexkroman1/aai": "^1.0.0" },
      devDependencies: { react: "^18.0.0" },
    });
    expect(next.dependencies?.["@alexkroman1/aai"]).toBe("^1.2.3");
    // Stays in devDependencies: an existing entry is never moved.
    expect(next.devDependencies?.react).toBe("^19.0.0");
    expect(next.dependencies?.react).toBeUndefined();
    expect(changes).toEqual([
      "dependencies.@alexkroman1/aai: ^1.0.0 → ^1.2.3 (from packages/aai/package.json)",
      `devDependencies.react: ^18.0.0 → ^19.0.0 (from ${UI})`,
    ]);
  });

  test("a missing key is ADDED, sorted, and named as a change (--check fails on it)", () => {
    const { next, changes } = sync({
      dependencies: { zod: "^4.0.0", "@alexkroman1/aai": "^1.2.3" },
    });
    expect(Object.keys(next.dependencies ?? {})).toEqual(["@alexkroman1/aai", "react", "zod"]);
    expect(changes).toEqual([`dependencies.react: missing → ^19.0.0 (from ${UI})`]);
  });

  test("a peer or runtime dep of its source lands in dependencies, a dev-only one in devDependencies", () => {
    const { next } = sync(
      { dependencies: { "@alexkroman1/aai": "^1.2.3" } },
      {
        sharedDeps: { react: UI, jsdom: UI, zod: UI },
        manifests: {
          [UI]: {
            peerDependencies: { react: "^19.0.0" },
            devDependencies: { jsdom: "^31.0.0", react: "^19.0.0" },
            dependencies: { zod: "^4.0.0" },
          },
        },
      },
    );
    expect(next.dependencies).toEqual({
      "@alexkroman1/aai": "^1.2.3",
      react: "^19.0.0",
      zod: "^4.0.0",
    });
    expect(next.devDependencies).toEqual({ jsdom: "^31.0.0" });
  });

  test("an optional key is left absent, but synced when present", () => {
    const sharedDeps = { react: { source: UI, optional: true } };
    expect(
      sync({ dependencies: { "@alexkroman1/aai": "^1.2.3" } }, { sharedDeps }).changes,
    ).toEqual([]);
    const present = sync(
      { dependencies: { "@alexkroman1/aai": "^1.2.3", react: "^18.0.0" } },
      { sharedDeps },
    );
    expect(present.next.dependencies?.react).toBe("^19.0.0");
  });

  test("a catalog: specifier is resolved, default and named, never copied", () => {
    const { next, errors } = sync(
      { dependencies: { "@alexkroman1/aai": "^1.2.3" } },
      {
        sharedDeps: { react: UI, vite: UI },
        manifests: { [UI]: { dependencies: { react: "catalog:", vite: "catalog:build" } } },
        workspace: { catalog: { react: "^19.1.0" }, catalogs: { build: { vite: "^8.0.0" } } },
      },
    );
    expect(errors).toEqual([]);
    expect(next.dependencies?.react).toBe("^19.1.0");
    expect(next.dependencies?.vite).toBe("^8.0.0");
  });

  test("an unresolvable catalog entry or version is an error, not a write", () => {
    const { errors } = sync(
      {},
      {
        pkgVersions: {
          "@alexkroman1/aai": { source: "packages/aai/package.json", version: undefined },
        },
        manifests: { [UI]: { dependencies: { react: "catalog:" } } },
        workspace: { catalog: {} },
      },
    );
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('no valid "version"');
    expect(errors[1]).toContain('the default catalog has no entry for "react"');
  });

  test("a source that stopped declaring a key is an error naming sharedDepSources", () => {
    const { errors } = sync(structuredClone(inSync), { manifests: { [UI]: {} } });
    expect(errors).toEqual([`${UI} no longer declares "react" — update sharedDepSources.`]);
  });

  test("a workspace protocol anywhere in the shipped manifest is refused", () => {
    const { errors } = sync({
      ...structuredClone(inSync),
      devDependencies: { left: "workspace:*", "also-left": "catalog:" },
    });
    expect(errors).toHaveLength(2);
    expect(errors.every((e) => e.includes("pnpm workspace protocol"))).toBe(true);
  });

  test("packageManager is copied from the root manifest", () => {
    const { next, changes } = sync(
      { ...structuredClone(inSync), packageManager: "pnpm@10.0.0" },
      { packageManager: "pnpm@10.29.3" },
    );
    expect(next.packageManager).toBe("pnpm@10.29.3");
    expect(changes).toEqual(["packageManager: pnpm@10.0.0 → pnpm@10.29.3 (from package.json)"]);
  });
});

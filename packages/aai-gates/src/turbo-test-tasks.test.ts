// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />
/**
 * Every `test*` task's HASH must cover what the suite reads, in every package.
 *
 * Two ways it silently did not, both a stale cached green run with no error:
 *
 * 1. **A package override dropped the root's `env` and repo-root `inputs`.**
 *    An array named in a package `turbo.json` REPLACES the root's (turbo's
 *    `$TURBO_EXTENDS$` is the opt-in to append), so four overrides that
 *    restated `["CI", "VITEST_POOL"]` lost `AAI_FC_SEED` — strict env mode
 *    then stripped it, and `pnpm test:fuzz` ran their fast-check suites on the
 *    fixed gating seed — and two lost `scripts/fast-check-seed.mjs`, so
 *    editing it invalidated nothing there.
 * 2. **A package with workspace deps had no dependency edge at all.** The root
 *    `test` declared no `dependsOn` (a unit suite reads its deps as SOURCE via
 *    `@dev/source`, so it needs no `dist`), which also put none of that source
 *    in the hash: an SDK-only edit left `aai-runtime#test` byte-identical. The
 *    root now depends on `^transit`, a command-less task; a package that needs
 *    `dist` replaces it with `^build`. Either is an edge; none is the bug.
 *
 * Read as SOURCE and resolved here with turbo's own merge rule (an omitted
 * field inherits, an array replaces unless it opens with `$TURBO_EXTENDS$`),
 * rather than by running `turbo --dry`: a unit spec may not spawn. The rule is
 * checked as pure functions first, each fed the regression it exists for and
 * its corrected twin, so a resolver that agreed with everything cannot pass.
 */

import { describe, expect, test } from "vitest";
import { byCodeUnit, packageDirOf, sole } from "./_gate-support.ts";

const rootSource = sole(
  import.meta.glob<string>("../../../turbo.json", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
);

const packageTurboSources = Object.entries(
  import.meta.glob<string>("../../*/turbo.json", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
).map(([key, source]) => ({ dir: packageDirOf(key), source }));

const manifestSources = Object.entries(
  import.meta.glob<string>("../../*/package.json", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
).map(([key, source]) => ({ dir: packageDirOf(key), source }));

/** The array fields of a turbo task this spec resolves. */
interface TaskDef {
  dependsOn?: string[];
  inputs?: string[];
  env?: string[];
  outputs?: string[];
}

interface TurboConfig {
  tasks?: Record<string, TaskDef>;
}

/**
 * JSONC → JSON: `//` and `/* *\/` comments outside strings, then trailing
 * commas. String-aware because `"$schema": "https://…"` carries a `//`.
 */
const parseJsonc = (source: string): unknown =>
  JSON.parse(
    source
      // A string token matches first and is kept whole, so a `//` or a `,]`
      // inside one is never mistaken for a comment or a trailing comma.
      .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (token) =>
        token.startsWith('"') ? token : "",
      )
      .replace(/"(?:\\.|[^"\\])*"|,(?=\s*[\]}])/g, (token) => (token.startsWith('"') ? token : "")),
  );

const EXTENDS = "$TURBO_EXTENDS$";
const FIELDS = ["dependsOn", "inputs", "env", "outputs"] as const;

/** turbo's merge of one package task over the root's, field by field. */
const resolveTask = (root: TaskDef, override: TaskDef | undefined): TaskDef => {
  const resolved: TaskDef = {};
  for (const field of FIELDS) {
    const own = override?.[field];
    const inherited = root[field];
    if (own === undefined) {
      if (inherited !== undefined) resolved[field] = inherited;
    } else if (own[0] === EXTENDS) {
      resolved[field] = [...(inherited ?? []), ...own.slice(1)];
    } else {
      resolved[field] = own;
    }
  }
  return resolved;
};

/** A task input as a repo-relative path, or `undefined` for a package-local one. */
const repoRootPath = (input: string): string | undefined => {
  if (input.startsWith("$TURBO_ROOT$/")) return input.slice("$TURBO_ROOT$/".length);
  if (input.startsWith("../../")) return input.slice("../../".length);
  return undefined;
};

const GLOB_TOKENS: Record<string, string> = { "**": ".*", "*": "[^/]*" };

const globToRegExp = (glob: string): RegExp =>
  new RegExp(
    `^${glob
      .split(/(\*\*|\*)/)
      .map((part) => GLOB_TOKENS[part] ?? part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join("")}$`,
  );

/**
 * What the resolved task loses against the root: an `env` name, an `outputs`
 * glob, or a repo-root input no resolved input matches.
 */
const droppedFromRoot = (root: TaskDef, resolved: TaskDef): string[] => {
  const missing = (field: "env" | "outputs"): string[] =>
    (root[field] ?? [])
      .filter((entry) => !(resolved[field] ?? []).includes(entry))
      .map((entry) => `${field} ${entry}`);
  const covering = (resolved.inputs ?? [])
    .map(repoRootPath)
    .filter((path): path is string => path !== undefined)
    .map(globToRegExp);
  const uncovered = (root.inputs ?? [])
    .filter((input) => {
      const path = repoRootPath(input);
      return path !== undefined && !covering.some((re) => re.test(path));
    })
    .map((input) => `inputs ${input}`);
  return [...missing("env"), ...missing("outputs"), ...uncovered];
};

/** A `^task` entry: the edge that hashes a dependency's files into this task. */
const hasDependencyEdge = (resolved: TaskDef): boolean =>
  (resolved.dependsOn ?? []).some((dep) => dep.startsWith("^"));

const hasWorkspaceDeps = (manifestSource: string): boolean => {
  const manifest = JSON.parse(manifestSource) as Record<string, unknown>;
  return ["dependencies", "devDependencies", "peerDependencies"].some((field) => {
    const deps = manifest[field];
    return (
      typeof deps === "object" &&
      deps !== null &&
      Object.values(deps).some((spec) => typeof spec === "string" && spec.startsWith("workspace:"))
    );
  });
};

const tasksOf = (source: string | undefined): Record<string, TaskDef> =>
  (parseJsonc(source ?? "{}") as TurboConfig).tasks ?? {};

const rootTasks = tasksOf(rootSource);
const TEST_TASKS = Object.keys(rootTasks)
  .filter((name) => /^test(:|$)/.test(name))
  .sort(byCodeUnit);

const packages = manifestSources.map(({ dir, source }) => ({
  dir,
  workspaceDeps: hasWorkspaceDeps(source),
  overrides: tasksOf(packageTurboSources.find((turbo) => turbo.dir === dir)?.source),
}));

const ROOT_SAMPLE: TaskDef = {
  inputs: [
    "$TURBO_DEFAULT$",
    "!**/*.md",
    "../../vitest.shared.ts",
    "../../scripts/fast-check-seed.mjs",
  ],
  env: ["CI", "VITEST_POOL", "AAI_FC_SEED"],
  outputs: ["coverage/**"],
  dependsOn: ["^transit"],
};

describe("the resolver and its two checks", () => {
  test("an override that restates env and inputs loses what it did not restate", () => {
    const dropped = resolveTask(ROOT_SAMPLE, {
      dependsOn: ["^build"],
      inputs: ["$TURBO_DEFAULT$", "!**/*.md", "../../vitest.shared.ts"],
      env: ["CI", "VITEST_POOL"],
    });
    expect(droppedFromRoot(ROOT_SAMPLE, dropped)).toEqual([
      "env AAI_FC_SEED",
      "inputs ../../scripts/fast-check-seed.mjs",
    ]);
  });

  test("$TURBO_EXTENDS$, an omitted field, or a covering glob loses nothing", () => {
    const extended = resolveTask(ROOT_SAMPLE, { inputs: [EXTENDS, "$TURBO_ROOT$/biome.json"] });
    expect(extended.inputs).toContain("$TURBO_ROOT$/biome.json");
    expect(droppedFromRoot(ROOT_SAMPLE, extended)).toEqual([]);
    const globbed = resolveTask(ROOT_SAMPLE, {
      inputs: ["$TURBO_DEFAULT$", "../../vitest.shared.ts", "$TURBO_ROOT$/scripts/**"],
    });
    expect(droppedFromRoot(ROOT_SAMPLE, globbed)).toEqual([]);
  });

  test("a single-star glob does not cover a nested path", () => {
    const shallow = resolveTask(ROOT_SAMPLE, {
      inputs: ["$TURBO_ROOT$/*.ts", "$TURBO_ROOT$/scripts/*/x.mjs"],
    });
    expect(droppedFromRoot(ROOT_SAMPLE, shallow)).toEqual([
      "inputs ../../scripts/fast-check-seed.mjs",
    ]);
  });

  test("an empty dependsOn has no edge; ^transit and ^build each are one", () => {
    expect(hasDependencyEdge(resolveTask({}, undefined))).toBe(false);
    expect(hasDependencyEdge(resolveTask(ROOT_SAMPLE, { dependsOn: ["build"] }))).toBe(false);
    expect(hasDependencyEdge(resolveTask(ROOT_SAMPLE, undefined))).toBe(true);
    expect(hasDependencyEdge(resolveTask(ROOT_SAMPLE, { dependsOn: ["^build", "build"] }))).toBe(
      true,
    );
  });

  test("the JSONC reader keeps a // inside a string and drops comments and trailing commas", () => {
    expect(
      parseJsonc('{\n  // a comment\n  "a": "https://x/y", /* b */\n  "c": [1, 2,],\n}'),
    ).toEqual({ a: "https://x/y", c: [1, 2] });
  });
});

describe("the real turbo.json files", () => {
  test("were discovered, and the root declares the test tasks and transit", () => {
    expect(rootSource, "turbo.json not readable").toBeTypeOf("string");
    expect(TEST_TASKS).toEqual(["test", "test:coverage"]);
    expect(packages.length, "no package manifests found").toBeGreaterThanOrEqual(10);
    expect(
      packages.filter((pkg) => TEST_TASKS.some((task) => pkg.overrides[task] !== undefined)).length,
      "too few package overrides of test* found — has the glob stopped matching?",
    ).toBeGreaterThanOrEqual(4);
    expect(packages.filter((pkg) => pkg.workspaceDeps).length).toBeGreaterThanOrEqual(10);
    // `^transit` resolves only if the task exists, and it carries the edge only
    // if it recurses — a `transit` with no `dependsOn` would hash one level.
    expect(rootTasks.transit?.dependsOn).toEqual(["^transit"]);
    for (const task of TEST_TASKS) {
      expect.soft(rootTasks[task]?.dependsOn, `root ${task}`).toContain("^transit");
    }
  });

  test.each(packages)(
    "$dir: every test* override keeps the root's env, outputs and repo-root inputs",
    ({ overrides }) => {
      for (const task of TEST_TASKS) {
        const root = rootTasks[task] ?? {};
        expect
          .soft(
            droppedFromRoot(root, resolveTask(root, overrides[task])),
            `${task} REPLACES the root's arrays and drops these — open the array with ` +
              '"$TURBO_EXTENDS$", omit the field, or restate them',
          )
          .toEqual([]);
      }
    },
  );

  test.each(packages.filter((pkg) => pkg.workspaceDeps))(
    "$dir: has workspace deps, so every test* task depends on them",
    ({ overrides }) => {
      for (const task of TEST_TASKS) {
        const root = rootTasks[task] ?? {};
        expect
          .soft(
            hasDependencyEdge(resolveTask(root, overrides[task])),
            `${task} has no ^ dependency, so a change to a workspace dependency's source ` +
              "does not invalidate it and turbo replays a stale result",
          )
          .toBe(true);
      }
    },
  );
});

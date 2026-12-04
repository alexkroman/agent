// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />
/**
 * Every path a gate spec here READS must be in this package's turbo `inputs`.
 *
 * The specs read the repo through `import.meta.glob`, and
 * `packages/aai-gates/turbo.json` lists what they read BY HAND — and a spec
 * whose source is not hashed is replayed from cache exactly when its subject
 * changes. Nothing checked that the list kept up: `runtime-pins-gate.test.ts`
 * globbed every `*.scenario.test.ts` and `_*test-utils.ts` while neither was an
 * input, so a new `AAI_REQUIRE_*` flag could pass from cache (#1948).
 *
 * So this parses every `import.meta.glob(…)` pattern out of the specs (they are
 * string literals — the transform requires it), resolves each to a repo path,
 * and asserts it is covered by an entry of BOTH `test` and `test:coverage`.
 *
 * "Covered" is decided by matching the pattern's own TEXT against the input
 * glob: a `*` in an input matches the `*` the pattern spells at that place, so
 * `packages/X/src/**\/*.scenario.test.ts` is covered by
 * `packages/X/src/**\/*.scenario.test.ts` and by `packages/X/src/**`, and not by
 * `packages/X/src/*.ts`. That is exact for the patterns these specs write.
 */

import { parseSync } from "oxc-parser";
import { describe, expect, test } from "vitest";
import { byCodeUnit, sole } from "./_gate-support.ts";

const specs: Record<string, string> = import.meta.glob<string>("./*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
});

const turboJson =
  sole(
    import.meta.glob<string>("../turbo.json", { query: "?raw", import: "default", eager: true }),
  ) ?? "";

/** The root config: its `globalDependencies` are hashed into EVERY task. */
const rootTurboJson =
  sole(
    import.meta.glob<string>("../../../turbo.json", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  ) ?? "";

/** `turbo.json` allows `//` line comments. */
const parseTurbo = (text: string) => JSON.parse(text.replace(/^\s*\/\/.*$/gm, "")) as unknown;

/** This package, as a repo path. */
const PACKAGE = "packages/aai-gates";

type Node = { type?: string; [key: string]: unknown };

/** Depth-first visit of an oxc AST. */
function walk(node: unknown, visit: (node: Node) => void): void {
  if (!(node instanceof Object)) return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  visit(node as Node);
  for (const value of Object.values(node)) walk(value, visit);
}

/** The pattern strings of every `import.meta.glob(…)` call in `source`. */
function globPatterns(file: string, source: string): string[] {
  const found: string[] = [];
  walk(parseSync(file, source).program, (node) => {
    if (node.type !== "CallExpression") return;
    const callee = node.callee as Node | undefined;
    const object = callee?.object as Node | undefined;
    const property = callee?.property as { name?: string } | undefined;
    if (object?.type !== "MetaProperty" || property?.name !== "glob") return;
    const first = (node.arguments as Node[] | undefined)?.[0];
    const literals = first?.type === "ArrayExpression" ? (first.elements as Node[]) : [first];
    for (const literal of literals) {
      if (typeof literal?.value === "string") found.push(literal.value);
    }
  });
  return found;
}

/** A spec-relative pattern (from `src/`) as a repo path. */
function repoPattern(pattern: string): string {
  const parts = `${PACKAGE}/src`.split("/");
  for (const segment of pattern.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== ".") parts.push(segment);
  }
  return parts.join("/");
}

/** A turbo `inputs` entry as a repo-path glob; `$TURBO_DEFAULT$` is this package. */
function repoInput(entry: string): string {
  if (entry === "$TURBO_DEFAULT$") return `${PACKAGE}/**`;
  if (entry.startsWith("$TURBO_ROOT$/")) return entry.slice("$TURBO_ROOT$/".length);
  return repoPattern(`../${entry}`);
}

/** A glob as a regex over paths: `**` crosses `/`, `*` does not, `{a,b}` alternates. */
function globRegex(glob: string): RegExp {
  const tokens: Record<string, string> = {
    // `**/` may also match nothing at all.
    "**/": "(?:.*/)?",
    "**": ".*",
    "*": "[^/]*",
    "{": "(?:",
    "}": ")",
    ",": "|",
  };
  const re = glob.replace(
    /\*\*\/|\*\*|\*|[{},]|[^*{},]+/g,
    (token) => tokens[token] ?? token.replace(/[.+?^$()|[\]\\]/g, "\\$&"),
  );
  return new RegExp(`^${re}$`);
}

/** `a.{x,y}` as `["a.x", "a.y"]` — the first brace group, recursively. */
function expandBraces(pattern: string): string[] {
  const match = /\{([^{}]*)\}/.exec(pattern);
  if (match === null) return [pattern];
  const [whole, body = ""] = match;
  return body.split(",").flatMap((alt) => expandBraces(pattern.replace(whole, alt)));
}

/** The patterns no entry of `inputs` covers (every brace alternative must be). */
function uncovered(patterns: string[], inputs: string[]): string[] {
  const regexes = inputs.map((entry) => globRegex(repoInput(entry)));
  return patterns.filter((pattern) =>
    expandBraces(pattern).some((alt) => !regexes.some((re) => re.test(alt))),
  );
}

const read = [
  ...new Set(
    Object.entries(specs)
      .flatMap(([file, source]) => globPatterns(file, source))
      .filter((pattern) => !pattern.startsWith("!"))
      .map(repoPattern),
  ),
].sort(byCodeUnit);

const tasks = (parseTurbo(turboJson) as { tasks: Record<string, { inputs?: string[] }> }).tasks;
const globalDependencies = (
  (parseTurbo(rootTurboJson) as { globalDependencies?: string[] }).globalDependencies ?? []
).map((entry) => `$TURBO_ROOT$/${entry}`);

describe("turbo inputs gate", () => {
  test("reads the real specs and turbo.json", () => {
    expect(read.length).toBeGreaterThan(50);
    expect(read).toContain(".github/workflows/check.yml");
    expect(Object.keys(tasks)).toEqual(expect.arrayContaining(["test", "test:coverage"]));
  });

  test.each(["test", "test:coverage"])("every path a spec reads is in %s's inputs", (task) => {
    expect(uncovered(read, [...(tasks[task]?.inputs ?? []), ...globalDependencies])).toEqual([]);
  });

  test("the check catches a missing input and spares a covered one", () => {
    const inputs = ["$TURBO_DEFAULT$", "$TURBO_ROOT$/packages/*/src/**/*.scenario.test.ts"];
    expect(uncovered(["packages/*/src/**/*.scenario.test.ts"], inputs)).toEqual([]);
    expect(uncovered([`${PACKAGE}/src/x.ts`], inputs)).toEqual([]);
    expect(uncovered(["packages/*/src/**/_*test-utils.ts"], inputs)).toEqual([
      "packages/*/src/**/_*test-utils.ts",
    ]);
    expect(uncovered(["packages/*/src/*.ts"], ["$TURBO_ROOT$/packages/*/src/**"])).toEqual([]);
    expect(uncovered(["packages/*/src/**/*.ts"], ["$TURBO_ROOT$/packages/*/src/*.ts"])).toEqual([
      "packages/*/src/**/*.ts",
    ]);
    expect(uncovered(["a/*.{ts,md}"], ["$TURBO_ROOT$/a/*.ts"])).toEqual(["a/*.{ts,md}"]);
    expect(uncovered(["a/*.{ts,md}"], ["$TURBO_ROOT$/a/*.ts", "$TURBO_ROOT$/a/*.md"])).toEqual([]);
    expect(
      globPatterns("x.ts", `import.meta.glob<{ a: (b: string) => void }>(["../a.md", "../b.md"])`),
    ).toEqual(["../a.md", "../b.md"]);
  });
});

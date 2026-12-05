// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />
/**
 * Holds every gate spec's VALUE import of a `scripts/*.mjs` module to the rule
 * `CLAUDE.md` states (#1957), "What a value-imported script may do".
 *
 * A spec here normally reads a script as text (`?raw`). Some import a pure
 * module as a real value instead, to test a function from text to text, and
 * the guide used to say those modules "import nothing" — while specs already
 * value-imported modules that reach `node:fs` and `node:module`. The rule that
 * actually holds, and the one a unit-tier spec needs, is about BEHAVIOUR:
 *
 * 1. **Importing the closure does nothing.** No module the import reaches
 *    (the target and every `./*.mjs` it imports, transitively) has a top-level
 *    expression statement or a top-level `await`: no `process.exit`, no
 *    write, no spawn, no `main()` at import time. The one exception is the
 *    CLI entry guard, an `if` on `import.meta.url`, which runs only when the
 *    file is the program.
 * 2. **The imported module itself neither writes nor spawns.** It imports no
 *    `node:child_process` and calls no filesystem write API, so nothing a spec
 *    calls on it can.
 * 3. **A helper it reaches that holds a writer is a named exception.**
 *    `_fs.mjs`, `_ratchet.mjs` and `_api-contracts-tree.mjs` carry writers the
 *    imported functions never call; {@link WRITER_HELPERS} lists them, so a new
 *    one is a reviewed edit rather than something that drifted in.
 *
 * Read statically with oxc, so the spec runs nothing it inspects.
 */

import { parseSync } from "oxc-parser";
import { describe, expect, test } from "vitest";
import { byCodeUnit, isRecord } from "./_gate-support.ts";

const specs: Record<string, string> = import.meta.glob<string>("./*.ts", {
  query: "?raw",
  import: "default",
  eager: true,
});

const scripts: Record<string, string> = import.meta.glob<string>("../../../scripts/*.mjs", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** A script's source by its file name, or `undefined`. */
const scriptSource = (name: string): string | undefined => scripts[`../../../scripts/${name}`];

type Node = Record<string, unknown>;

/** Depth-first visit of an oxc AST, not descending where `skip` says. */
function walk(node: unknown, visit: (node: Node) => void, skip?: (node: Node) => boolean): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit, skip);
    return;
  }
  if (!isRecord(node)) return;
  visit(node);
  if (skip?.(node)) return;
  for (const value of Object.values(node)) walk(value, visit, skip);
}

function programOf(file: string, source: string): Node {
  const program: unknown = parseSync(file, source).program;
  if (!isRecord(program)) throw new Error(`oxc returned no program for ${file}`);
  return program;
}

const SCRIPT_GLOB = /^\.\.\/\.\.\/\.\.\/scripts\/([^/]+\.mjs)$/;

/** Scripts a spec imports as a VALUE: a glob of one with no `query` option. */
export function valueImports(file: string, source: string): string[] {
  const found: string[] = [];
  walk(programOf(file, source), (node) => {
    if (node.type !== "CallExpression") return;
    const callee = node.callee as Node | undefined;
    const property = callee?.property as { name?: string } | undefined;
    if ((callee?.object as Node | undefined)?.type !== "MetaProperty" || property?.name !== "glob")
      return;
    const [pattern, options] = (node.arguments ?? []) as Node[];
    const match = typeof pattern?.value === "string" ? SCRIPT_GLOB.exec(pattern.value) : null;
    if (match === null) return;
    const props = (options?.type === "ObjectExpression" ? options.properties : []) as Node[];
    if (props.some((p) => (p.key as { name?: string } | undefined)?.name === "query")) return;
    found.push(match[1] ?? "");
  });
  return found;
}

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "MethodDefinition",
]);

/** Top-level statements that DO something at import: an expression, or an `await`. */
export function importTimeEffects(file: string, source: string): string[] {
  const effects: string[] = [];
  for (const statement of (programOf(file, source).body ?? []) as Node[]) {
    const text = source.slice(statement.start as number, (statement.start as number) + 50);
    if (statement.type === "ExpressionStatement" && statement.directive === undefined) {
      effects.push(text);
      continue;
    }
    // The CLI entry guard (`if (… import.meta.url === pathToFileURL(argv[1]) …)`)
    // runs only when the file is the program, never on import.
    if (statement.type === "IfStatement") {
      const test = statement.test as Node;
      if (source.slice(test.start as number, test.end as number).includes("import.meta.url")) {
        continue;
      }
    }
    let awaits = false;
    walk(
      statement,
      (node) => {
        if (node.type === "AwaitExpression") awaits = true;
      },
      (node) => typeof node.type === "string" && FUNCTION_TYPES.has(node.type),
    );
    if (awaits) effects.push(text);
  }
  return effects;
}

/** Filesystem write APIs, sync and promise forms, by the name a call uses. */
const WRITE_APIS = new Set([
  "writeFileSync",
  "appendFileSync",
  "mkdirSync",
  "mkdtempSync",
  "rmSync",
  "rmdirSync",
  "unlinkSync",
  "renameSync",
  "copyFileSync",
  "cpSync",
  "symlinkSync",
  "writeFile",
  "appendFile",
  "mkdir",
  "rm",
  "unlink",
  "rename",
]);

/** `./x.mjs` imports, and whether the module spawns or writes. */
export function moduleFacts(file: string, source: string) {
  const program = programOf(file, source);
  const relative: string[] = [];
  let spawns = false;
  const writes = new Set<string>();
  for (const statement of (program.body ?? []) as Node[]) {
    if (statement.type !== "ImportDeclaration") continue;
    const from = (statement.source as { value?: string } | undefined)?.value ?? "";
    if (from === "node:child_process") spawns = true;
    if (from.startsWith("./")) relative.push(from.slice(2));
  }
  walk(program, (node) => {
    if (node.type !== "CallExpression") return;
    const callee = node.callee as Node | undefined;
    const name =
      callee?.type === "Identifier"
        ? (callee.name as string)
        : ((callee?.property as { name?: string } | undefined)?.name ?? "");
    if (WRITE_APIS.has(name)) writes.add(name);
  });
  return { relative, spawns, writes: [...writes].sort(byCodeUnit) };
}

/**
 * Helpers a value-imported module reaches that DO hold a writer or a spawn,
 * which the imported functions never call. Each is a decision: adding one
 * means a spec now loads a module that can write, so say why here.
 */
const WRITER_HELPERS = new Set([
  "_fs.mjs", // repoRoot/compareNames beside a temp-dir helper
  "_ratchet.mjs", // the baseline engine; specs use its pure comparisons
  "_api-contracts-tree.mjs", // the contract tree's paths beside its writers
]);

/** Every module a set of value imports reaches, with who reached it first. */
function closureOf(targets: string[]): Map<string, string> {
  const reached = new Map<string, string>();
  const visit = (name: string, from: string) => {
    if (reached.has(name)) return;
    reached.set(name, from);
    const source = scriptSource(name);
    if (source === undefined) return;
    for (const next of moduleFacts(name, source).relative) visit(next, name);
  };
  for (const target of targets) visit(target, "(spec)");
  return reached;
}

const targets = [
  ...new Set(Object.entries(specs).flatMap(([key, source]) => valueImports(key, source))),
].sort(byCodeUnit);

describe("value-imported scripts", () => {
  test("the corpus parses to something", () => {
    // A floor: an empty parse makes every rule below vacuously true.
    expect(Object.keys(scripts).length).toBeGreaterThan(50);
    expect(targets.length).toBeGreaterThanOrEqual(15);
  });

  test("every module the imports reach exists and does nothing at import", () => {
    for (const [name, from] of closureOf(targets)) {
      const source = scriptSource(name);
      expect
        .soft(source, `scripts/${name} (imported by ${from}) is not readable`)
        .toBeTypeOf("string");
      expect
        .soft(importTimeEffects(name, source ?? ""), `scripts/${name} acts at import (via ${from})`)
        .toEqual([]);
    }
  });

  test("an imported module neither spawns nor writes", () => {
    for (const name of targets) {
      const facts = moduleFacts(name, scriptSource(name) ?? "");
      expect.soft(facts.spawns, `scripts/${name} imports node:child_process`).toBe(false);
      expect.soft(facts.writes, `scripts/${name} calls a write API`).toEqual([]);
    }
  });

  test("a helper that writes or spawns is a named exception", () => {
    for (const [name, from] of closureOf(targets)) {
      const facts = moduleFacts(name, scriptSource(name) ?? "");
      if (!(facts.spawns || facts.writes.length > 0)) continue;
      expect
        .soft(
          WRITER_HELPERS.has(name),
          `scripts/${name} (reached via ${from}) writes or spawns and is not in WRITER_HELPERS`,
        )
        .toBe(true);
    }
  });

  test("the checks catch what they are for and spare their twins", () => {
    expect(
      valueImports(
        "x.ts",
        'const a = import.meta.glob("../../../scripts/_x.mjs", { eager: true });\n' +
          'const b = import.meta.glob("../../../scripts/y.mjs", { query: "?raw", eager: true });',
      ),
    ).toEqual(["_x.mjs"]);
    expect(importTimeEffects("m.mjs", "main();\nconst x = await load();\n")).toHaveLength(2);
    expect(
      importTimeEffects(
        "m.mjs",
        "if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();\n",
      ),
    ).toEqual([]);
    expect(importTimeEffects("m.mjs", "if (process.env.CI) await main();\n")).toHaveLength(1);
    expect(
      importTimeEffects(
        "m.mjs",
        '"use strict";\nexport const f = async () => { await g(); };\nconst ROOT = root();\n',
      ),
    ).toEqual([]);
    const writer = moduleFacts(
      "m.mjs",
      'import { spawnSync } from "node:child_process";\nimport "./_y.mjs";\nfs.writeFileSync(p, s);',
    );
    expect(writer).toEqual({ relative: ["_y.mjs"], spawns: true, writes: ["writeFileSync"] });
    expect(
      moduleFacts("m.mjs", 'import { readFileSync } from "node:fs";\nreadFileSync(p);'),
    ).toEqual({ relative: [], spawns: false, writes: [] });
  });
});

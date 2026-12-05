#!/usr/bin/env node

/**
 * A DOCUMENTED public signature may not name a type nobody can import.
 *
 * When one does, `pnpm docs:md` is where it used to surface: typedoc prints
 * `X, defined in …, is referenced by Y but not included in the documentation`
 * and the render fails. That is the THIRD of the three artifact steps in the
 * `api-contract-epoch-bump` skill, after `api-report` and `check:api-contracts`
 * had both passed on the same tree (#1927: a local `type Coverage = Pick<…>`
 * named by three exported signatures on `/step`).
 *
 * The capability pass (`_api-contracts-ownership.mjs`, G6 "forgotten") already
 * catches such a type when a CAPABILITY reaches it, but it names only the
 * capability. This pass reads every subpath typedoc renders and says what the
 * reader of the failure needs: the type, where it is declared, and which
 * exported signature reaches it.
 *
 * What it walks, from each committed `etc/<slug>.api.md` of a documented
 * subpath (its `types` target listed in the package's `typedoc.json`
 * `entryPoints`, the test `docs-markdown.mjs` applies):
 *
 * - **roots**: every exported declaration not tagged `@internal`
 *   (`excludeInternal` drops those from the docs, so what they name is moot);
 * - **flagged**: a declaration reached from a root that has no `export`
 *   keyword, is tagged `@internal` nowhere, and is exported by NO published
 *   subpath of the package (API Extractor inlines a type another subpath
 *   exports as a bare declaration, and typedoc links that one fine);
 * - **excused, and not entered**: `@internal` declarations, and the names in
 *   the package's `typedoc.json` `intentionallyNotExported` — typedoc renders
 *   neither, so nothing behind them is referenced from the docs either.
 *
 * Reads the committed reports, so it runs after `check:api-report`, like the
 * rest of the gate.
 */

import { existsSync, globSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import { referencedNames } from "./_api-contracts-hash.mjs";
import { readManifest, rel } from "./_api-contracts-tree.mjs";
import {
  collectExports,
  compareNames,
  declarationNames,
  reportSource,
  typedEntryPoints,
} from "./_api-surface.mjs";
import { readJsonc } from "./_fs.mjs";

const require = createRequire(import.meta.url);
const extractorRequire = createRequire(require.resolve("@microsoft/api-extractor/package.json"));
const ts = extractorRequire("typescript");

const isExported = (statement) =>
  (ts.getModifiers?.(statement) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);

/**
 * Every unexported, non-`@internal` declaration a report's public exports
 * reach, with the shortest chain of names from the export that reaches it.
 *
 * Pure: report source in, findings out.
 *
 * @param {string} source the rollup inside a report's ```ts fence
 * @param {{ published?: Set<string>, excused?: Set<string> }} [options]
 *   `published`: names some subpath of the package exports; `excused`:
 *   typedoc's `intentionallyNotExported`.
 * @returns {{ name: string, chain: string[] }[]}
 */
export function unexportedReferences(source, { published = new Set(), excused = new Set() } = {}) {
  const index = indexReport(source);
  const { declared, isInternal } = index;
  const queue = publicRoots(index);
  /** @type {Map<string, string | null>} the name each was first reached from */
  const parent = new Map(queue.map((name) => [name, null]));
  // Entered: reached, unexported, and neither `@internal` nor excused. An
  // exported one is a root of its own, already queued (or `@internal`).
  const enters = (statements, name) =>
    !(statements.some(isExported) || statements.every(isInternal) || excused.has(name));

  /** @type {{ name: string, chain: string[] }[]} */
  const findings = [];
  while (queue.length > 0) {
    const from = queue.shift();
    const referenced = (declared.get(from) ?? []).flatMap((s) => [...referencedNames(s)]);
    for (const name of referenced) {
      const statements = declared.get(name);
      if (statements === undefined || parent.has(name)) continue;
      parent.set(name, from);
      if (!enters(statements, name)) continue;
      queue.push(name);
      if (!published.has(name)) findings.push({ name, chain: chainTo(parent, name) });
    }
  }
  return findings.sort((a, b) => compareNames(a.name, b.name));
}

/** A report body parsed, with every statement indexed by the names it declares. */
function indexReport(source) {
  const sourceFile = ts.createSourceFile(
    "api-report.d.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  /** @type {Map<string, any[]>} */
  const declared = new Map();
  for (const statement of sourceFile.statements) {
    for (const name of declarationNames(statement)) {
      const statements = declared.get(name) ?? [];
      statements.push(statement);
      declared.set(name, statements);
    }
  }
  const isInternal = (statement) =>
    /@internal\b/.test(source.slice(statement.pos, statement.getStart(sourceFile)));
  return { statements: sourceFile.statements, declared, isInternal };
}

/** The names of every exported declaration not tagged `@internal`: the walk's roots. */
function publicRoots({ statements, isInternal }) {
  const roots = statements
    .filter((statement) => isExported(statement) && !isInternal(statement))
    .flatMap((statement) => declarationNames(statement));
  return [...new Set(roots)];
}

/** The names from a root down to `name`, through the first-reached-from map. */
function chainTo(parent, name) {
  const chain = [];
  for (let at = name; at !== null && at !== undefined; at = parent.get(at)) chain.unshift(at);
  return chain;
}

/** The package's `typedoc.json`, or `undefined` when it documents nothing. */
function typedocConfig(pkg) {
  const path = join(pkg.dir, "typedoc.json");
  return existsSync(path) ? readJsonc(path) : undefined;
}

/**
 * Where `name` is declared WITHOUT `export` in the package's `src/`, as
 * `path:line`, or `undefined` (a type inlined from a dependency, or a spelling
 * this scan does not know).
 */
function declarationSite(sources, name) {
  const pattern = new RegExp(
    `^[ \\t]*(?:declare[ \\t]+)?(?:abstract[ \\t]+)?(?:type|interface|class|enum|function|const|let|var)[ \\t]+${name}\\b`,
    "m",
  );
  for (const [path, text] of sources) {
    const match = pattern.exec(text);
    if (match === null) continue;
    return `${rel(path)}:${text.slice(0, match.index).split("\n").length}`;
  }
}

/** Non-test TypeScript under the package's `src/`, read once per check. */
function packageSources(pkg) {
  const files = globSync("src/**/*.{ts,tsx}", { cwd: pkg.dir })
    .filter((file) => !/\.test(?:-d)?\.tsx?$/.test(file))
    .sort(compareNames);
  return files.map((file) => [join(pkg.dir, file), readFileSync(join(pkg.dir, file), "utf8")]);
}

/**
 * The check for one contract package: an issue per run that finds any
 * unexported, non-`@internal` type a documented signature references.
 *
 * @returns {string[]}
 */
export function checkUnexportedReferences(pkg) {
  const config = typedocConfig(pkg);
  if (config === undefined) return [];
  const entryPoints = new Set(config.entryPoints ?? []);
  const excused = new Set(config.intentionallyNotExported ?? []);
  const manifest = readManifest(join(pkg.dir, "package.json"));
  const reports = typedEntryPoints(manifest)
    .map((entry) => ({ ...entry, path: join(pkg.dir, "etc", `${entry.slug}.api.md`) }))
    .filter((entry) => existsSync(entry.path))
    .map((entry) => ({ ...entry, text: readFileSync(entry.path, "utf8") }));

  const published = new Set();
  for (const report of reports) {
    for (const entry of collectExports(report.text, rel(report.path))) published.add(entry.name);
  }

  /** @type {Map<string, { chain: string[], subpaths: string[] }>} */
  const found = new Map();
  for (const report of reports) {
    if (!entryPoints.has(report.types.replace(/^\.\//, ""))) continue;
    const source = reportSource(report.text, rel(report.path));
    for (const { name, chain } of unexportedReferences(source, { published, excused })) {
      const entry = found.get(name) ?? { chain, subpaths: [] };
      entry.subpaths.push(report.subpath);
      found.set(name, entry);
    }
  }
  if (found.size === 0) return [];

  const sources = packageSources(pkg);
  const lines = [...found].map(([name, { chain, subpaths }]) => {
    const site = declarationSite(sources, name) ?? "no unexported declaration found in src/";
    const via = chain.length > 2 ? ` (via ${chain.slice(1, -1).join(" → ")})` : "";
    return (
      `${name} — declared at ${site}; referenced by the public signature ${chain[0]}${via} ` +
      `on ${subpaths.join(", ")}`
    );
  });
  return [
    `${found.size} type(s) a documented ${pkg.name} signature references are neither exported ` +
      `nor @internal:\n  ${lines.join("\n  ")}\n` +
      '  `pnpm docs:md` fails on each (typedoc: "referenced by … but not included in the ' +
      'documentation"), and an author has to satisfy a shape whose name they cannot import. ' +
      "Export it from the subpath whose signature names it (and select it in that capability), " +
      "or tag it @internal. A type that is only the TEXT of a compile error may instead be listed " +
      `in ${rel(join(pkg.dir, "typedoc.json"))} \`intentionallyNotExported\`.`,
  ];
}

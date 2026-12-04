// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />
/**
 * Guards the pre-commit formatter's GLOB in `lefthook.yml`.
 *
 * The hook formats staged files with Biome so a formatting miss is fixed at
 * commit time rather than failing `lint:root` at push time or in CI. It only
 * does that for the files its glob selects, and a glob that selects too little
 * fails quietly: nothing goes red, the file just arrives unformatted later.
 * It once covered `packages/**` alone while `lint:root` checked `scripts/`,
 * `examples/` and the root files too.
 *
 * So this suite derives the paths `lint:root` names from the root
 * `package.json` and asserts each is selected. The matcher below models
 * lefthook's `doublestar` engine (the one `glob_matcher` selects) for the
 * three constructs the glob uses — `**`, `*` and `{a,b}` — and is checked
 * against samples of its own so a broken model cannot pass vacuously.
 */

import { describe, expect, test } from "vitest";
import { sole } from "./_gate-support.ts";

const lefthook =
  sole(
    import.meta.glob("../../../lefthook.yml", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  ) ?? "";

const rootManifest =
  sole(
    import.meta.glob("../../../package.json", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  ) ?? "";

/** The `glob:` list of the `lint-staged` command, as written. */
function lintStagedGlobs(): string[] {
  const lines = lefthook.split("\n");
  const start = lines.indexOf("    lint-staged:");
  if (start === -1) return [];
  const globs: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^ {0,4}\S/.test(line)) break; // the next command, or the next hook
    const entry = /^ {8}- "(.+)"$/.exec(line);
    if (entry?.[1]) globs.push(entry[1]);
  }
  return globs;
}

/**
 * A doublestar glob as a RegExp: a `**` segment is zero or more directories,
 * `*` stays inside one path segment, and `{a,b}` is an alternation.
 */
function globToRegExp(glob: string): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob.charAt(i);
    if (glob.startsWith("**/", i)) {
      out += "(?:[^/]+/)*";
      i += 2;
    } else if (ch === "*") out += "[^/]*";
    else if (ch === "{") out += "(?:";
    else if (ch === "}") out += ")";
    else if (ch === ",") out += "|";
    else out += ch.replace(/[.+?^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

const selects = (path: string): boolean =>
  lintStagedGlobs().some((glob) => globToRegExp(glob).test(path));

/** The targets `lint:root` hands to Biome, flags dropped. */
function lintRootTargets(): string[] {
  const scripts = (JSON.parse(rootManifest) as { scripts?: Record<string, string> }).scripts;
  const command = scripts?.["lint:root"] ?? "";
  return command
    .split(/\s+/)
    .slice(3) // `biome check` and nothing else before the flags
    .filter((arg) => arg && !arg.startsWith("--"));
}

/** Concrete paths a target stands for: a top-level and a nested file for a directory. */
function samplesFor(target: string): string[] {
  if (target.endsWith("/")) return [`${target}example.mjs`, `${target}nested/example.ts`];
  if (target.startsWith("*")) return [`example${target.slice(1)}`];
  return [target];
}

describe("pre-commit formatter glob", () => {
  test("lefthook uses doublestar globs", () => {
    // The default (gobwas) matcher needs at least one directory under `**/`
    // and lets `*` cross `/`, so `scripts/**` skipped `scripts/*.mjs` and a
    // root `*.json` matched every JSON file in the tree.
    expect(lefthook).toMatch(/^glob_matcher: doublestar$/m);
  });

  test("the matcher model agrees with doublestar on its own samples", () => {
    const re = globToRegExp("{a,b}/**/*.{ts,json}");
    expect(re.test("a/x.ts")).toBe(true);
    expect(re.test("b/deep/er/x.json")).toBe(true);
    expect(re.test("c/x.ts")).toBe(false);
    expect(re.test("a/x.md")).toBe(false);
    expect(globToRegExp("*.json").test("dir/x.json")).toBe(false);
    expect(globToRegExp("*.json").test(".dotfile.json")).toBe(true);
  });

  test("the lint-staged command still runs the partial-staging-safe formatter", () => {
    expect(lintStagedGlobs().length, "no glob list under lint-staged").toBeGreaterThan(0);
    expect(lefthook).toContain("run: node scripts/pre-commit-format.mjs {staged_files}");
  });

  test("every path lint:root checks is formatted at commit time", () => {
    const targets = lintRootTargets();
    expect(targets, "lint:root named no paths").toContain("scripts/");
    for (const target of targets) {
      for (const path of samplesFor(target)) {
        expect.soft(selects(path), `${path} (from lint:root's ${target})`).toBe(true);
      }
    }
  });

  test("package sources Biome formats are selected", () => {
    for (const path of [
      "packages/aai/src/sdk/types.ts",
      "packages/aai-ui/src/app.tsx",
      "packages/aai/package.json",
      "packages/aai-ui/styles.css",
      "packages/aai-cli/biome.jsonc",
    ]) {
      expect.soft(selects(path), path).toBe(true);
    }
  });

  test("files Biome does not format are left to their own formatter", () => {
    for (const path of [
      "README.md",
      "packages/aai/CLAUDE.md",
      "lefthook.yml",
      "examples/host-server/index.html",
      "docs/src/content/docs/index.mdx",
    ]) {
      expect.soft(selects(path), path).toBe(false);
    }
  });
});

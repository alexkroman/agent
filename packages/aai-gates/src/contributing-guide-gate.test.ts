// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />
/**
 * Pins `.github/CONTRIBUTING.md` — the human quickstart the README links — to
 * the sources of the facts it restates.
 *
 * It is the one guide a newcomer reads first, and nothing checked it: it said
 * 500/700 `wc -l` lines when `check-file-length.mjs` caps 900/1200 CODE lines,
 * it called `pnpm check:local` the pre-COMMIT gate when `lefthook.yml` runs it
 * on pre-push, and its `-t` example named no test at all (vitest then reports
 * every test skipped and exits 0, so the newcomer sees green having tested
 * nothing). Each assertion below is one of those, plus the general form: every
 * `pnpm <name>` the guide tells you to type must exist.
 *
 * Read as TEXT, like every spec here: this package admits no node types, and a
 * spec importing the script it guards would assert a module against itself.
 * The extractors are pure functions over a string, so each is fed a positive
 * sample it must catch and a negative twin it must spare — a scrape that
 * stopped matching would otherwise pass every assertion vacuously.
 */

import { describe, expect, test } from "vitest";
import { GATE_WIRING, numericConstant, sole, withoutYamlComments } from "./_gate-support.ts";

const guide: string =
  sole(
    import.meta.glob("../../../.github/CONTRIBUTING.md", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  ) ?? "";
const lengthGate: string =
  sole(
    import.meta.glob("../../../scripts/check-file-length.mjs", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  ) ?? "";
const lefthook: string =
  sole(
    import.meta.glob("../../../lefthook.yml", { query: "?raw", import: "default", eager: true }),
  ) ?? "";
const rootManifest: string = GATE_WIRING["package.json"] ?? "";
/** Every workspace manifest, for `pnpm --filter <name> <script>`. */
const manifests: Record<string, string> = import.meta.glob("../../*/package.json", {
  query: "?raw",
  import: "default",
  eager: true,
});
/**
 * The SDK's unit tests, LAZY: only the files the guide names are ever read. An
 * example naming a file outside this glob fails "is not a unit test file"
 * rather than passing, so widen it when the guide does.
 */
const testFiles: Record<string, () => Promise<string>> = import.meta.glob<string>(
  "../../aai/src/**/*.test.ts",
  {
    query: "?raw",
    import: "default",
  },
);

/** pnpm's own commands the guide may name; anything else must be a script or a bin. */
const PNPM_BUILTINS = new Set(["install", "exec", "run", "add"]);

/** `pnpm <first word>` for every invocation that is not `pnpm --flag` or a version. */
function pnpmCommands(text: string): string[] {
  return [...text.matchAll(/\bpnpm ([a-z][\w:.-]*)/g)].map((m) => m[1] ?? "");
}

/** `pnpm --filter <pkg> <script>` pairs, placeholders (`<name>`) excluded. */
function filterCommands(text: string): { pkg: string; script: string }[] {
  return [...text.matchAll(/\bpnpm --filter (@?[\w/.-]+) ([a-z][\w:.-]*)/g)].map((m) => ({
    pkg: m[1] ?? "",
    script: m[2] ?? "",
  }));
}

/** `pnpm vitest run <file> -t "<name>"` examples. */
function nameFilters(text: string): { file: string; name: string }[] {
  return [...text.matchAll(/\bpnpm vitest run (\S+\.test\.ts) -t "([^"]+)"/g)].map((m) => ({
    file: m[1] ?? "",
    name: m[2] ?? "",
  }));
}

/** The two caps as the guide states them, across a line wrap. */
function statedCaps(text: string): { source: number; test: number } | undefined {
  const m = /capped at (\d+) code lines and tests at\s+(\d+)/.exec(text);
  return m ? { source: Number(m[1]), test: Number(m[2]) } : undefined;
}

/** The top-level lefthook hook whose block runs `command`. */
function hookRunning(yml: string, command: string): string | undefined {
  const blocks = yml.split(/^(?=[a-z][\w-]*:\s*$)/m);
  const hit = blocks.find((block) => block.includes(`run: ${command}`));
  return hit ? /^([a-z][\w-]*):/.exec(hit)?.[1] : undefined;
}

function scriptsOf(manifest: string): Record<string, string> {
  return (JSON.parse(manifest) as { scripts?: Record<string, string> }).scripts ?? {};
}

describe("the extractors (non-vacuity)", () => {
  test("pnpmCommands catches a script and skips flags and versions", () => {
    expect(pnpmCommands("run `pnpm check:local` then pnpm --filter x y; pnpm 10.29.3")).toEqual([
      "check:local",
    ]);
  });
  test("filterCommands catches the pair and skips a placeholder", () => {
    expect(filterCommands("pnpm --filter @a/b test · pnpm --filter <name> …")).toEqual([
      { pkg: "@a/b", script: "test" },
    ]);
  });
  test("nameFilters catches -t and skips a bare file run", () => {
    expect(
      nameFilters('pnpm vitest run a/b.test.ts -t "x y"\npnpm vitest run a/c.test.ts'),
    ).toEqual([{ file: "a/b.test.ts", name: "x y" }]);
  });
  test("statedCaps reads across a wrap, and nothing from the old wording", () => {
    expect(statedCaps("capped at 900 code lines and tests at\n  1200; blank")).toEqual({
      source: 900,
      test: 1200,
    });
    expect(statedCaps("capped at 500 lines and tests at 700")).toBeUndefined();
  });
  test("hookRunning names the block, not a comment mentioning the command", () => {
    const yml =
      "pre-commit:\n  # `pnpm check:local` at push time\n  x:\n    run: a\npre-push:\n  y:\n    run: pnpm check:local\n";
    expect(hookRunning(yml, "pnpm check:local")).toBe("pre-push");
    expect(hookRunning(yml, "pnpm nope")).toBeUndefined();
  });
});

describe(".github/CONTRIBUTING.md", () => {
  test("every source resolved", () => {
    for (const [name, text] of Object.entries({ guide, lengthGate, lefthook, rootManifest })) {
      expect(text, `${name} did not resolve`).not.toBe("");
    }
    expect(Object.keys(manifests).length).toBeGreaterThan(10);
  });

  test("every `pnpm <name>` is a root script, a pnpm builtin or a root devDependency's bin", () => {
    const root = JSON.parse(rootManifest) as {
      scripts: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    const commands = pnpmCommands(guide);
    // Measured at introduction: 21. A scrape that stopped matching must not pass.
    expect(commands.length).toBeGreaterThan(15);
    for (const name of new Set(commands)) {
      const known = name in root.scripts || PNPM_BUILTINS.has(name) || name in root.devDependencies;
      expect.soft(known, `CONTRIBUTING.md names \`pnpm ${name}\`, which does not exist`).toBe(true);
    }
  });

  test("every `pnpm --filter <pkg> <script>` names a real package and script", () => {
    const byName = new Map(
      Object.values(manifests).map((text) => {
        const manifest = JSON.parse(text) as { name: string };
        return [manifest.name, scriptsOf(text)] as const;
      }),
    );
    const pairs = filterCommands(guide);
    expect(pairs.length).toBeGreaterThan(1);
    for (const { pkg, script } of pairs) {
      const scripts = byName.get(pkg);
      expect
        .soft(scripts, `CONTRIBUTING.md filters on ${pkg}, which is no workspace package`)
        .toBeDefined();
      if (scripts && !PNPM_BUILTINS.has(script)) {
        expect.soft(Object.keys(scripts), `${pkg} has no \`${script}\` script`).toContain(script);
      }
    }
  });

  test("every `-t` example names a test that exists in that file", async () => {
    const filters = nameFilters(guide);
    expect(filters.length).toBeGreaterThan(0);
    for (const { file, name } of filters) {
      const load = testFiles[`../../${file.replace(/^packages\//, "")}`];
      expect(load, `${file} is not a unit test file`).toBeDefined();
      const text = (await load?.()) ?? "";
      const named = [...text.matchAll(/\b(?:describe|test|it)\(\s*"([^"]+)"/g)].map(
        (m) => m[1] ?? "",
      );
      expect(
        named.some((title) => title.includes(name)),
        `-t "${name}" matches no test in ${file}: vitest reports all skipped and exits 0`,
      ).toBe(true);
    }
  });

  test("the file-length caps are the gate's own constants", () => {
    expect(statedCaps(guide)).toEqual({
      source: numericConstant(lengthGate, "SOURCE_MAX", "check-file-length.mjs"),
      test: numericConstant(lengthGate, "TEST_MAX", "check-file-length.mjs"),
    });
    expect(guide).not.toMatch(/wc -l/);
  });

  test("`pnpm check:local` is attributed to the hook that runs it", () => {
    const hook = hookRunning(withoutYamlComments(lefthook), "pnpm check:local");
    expect(hook, "lefthook.yml no longer runs `pnpm check:local`").toBeDefined();
    expect(guide).toContain(`\`pnpm check:local\` is what the ${hook} hook runs`);
    for (const other of ["pre-commit", "pre-push"].filter((h) => h !== hook)) {
      expect(guide).not.toMatch(new RegExp(`check:local\`?\\s+#?\\s*the [\\w ]*${other}`));
    }
  });
});

// Copyright 2026 the AAI authors. MIT license.
// The module-scope `process.env` detector, over source strings — no bundler.
// Its wiring into `aai build` is `_module-scope-env.scenario.test.ts`.
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  findModuleScopeEnvReads,
  moduleScopeEnvWarnings,
  projectModuleFile,
} from "./_module-scope-env.ts";

const lines = (source: string, file = "agent.ts") =>
  findModuleScopeEnvReads(source, file).map((f) => [f.line, f.key]);

describe("findModuleScopeEnvReads", () => {
  test("a module-scope read warns, with its line and key", () => {
    const source = [
      `import { agent } from "@alexkroman1/aai";`,
      "",
      `const KEY: string = process.env.ARCHIVE_KEY ?? "";`,
      `export default agent({ name: "A" });`,
    ].join("\n");
    const found = findModuleScopeEnvReads(source, "agent.ts");
    expect(found).toEqual([
      {
        file: "agent.ts",
        line: 3,
        key: "ARCHIVE_KEY",
        text: `const KEY: string = process.env.ARCHIVE_KEY ?? "";`,
      },
    ]);
  });

  test("a read inside a tool's execute, an arrow, a function or a method is silent", () => {
    const source = `
      import { tool } from "@alexkroman1/aai";
      export default tool({
        description: "d",
        execute: async () => process.env.A,
        resolve() { return process.env.B; },
      });
      function helper() { return process.env.C; }
      const lazy = () => process.env["D"];
      class Client {
        url = process.env.E;
        get key() { return process.env.F; }
      }
    `;
    expect(lines(source)).toEqual([]);
  });

  test("NODE_ENV is exempt, dotted or bracketed", () => {
    expect(
      lines(
        `const dev = process.env.NODE_ENV !== "production";\nconst m = process.env["NODE_ENV"];`,
      ),
    ).toEqual([]);
  });

  test('process.env["X"] at module scope warns', () => {
    expect(lines(`const url = process.env["MCP_URL"];`)).toEqual([[1, "MCP_URL"]]);
  });

  test("destructuring the whole object at module scope warns, with no key", () => {
    expect(lines("const { TOKEN, NODE_ENV } = process.env;")).toEqual([[1, undefined]]);
  });

  test("module-scope reads inside object literals, calls and static members warn", () => {
    const source = [
      "export default agent({",
      "  mcpServers: { a: { url: process.env.A_URL } },",
      "});",
      "class C { static key = process.env.S; }",
      "if (process.env.FLAG) console.log(1);",
    ].join("\n");
    expect(lines(source)).toEqual([
      [2, "A_URL"],
      [4, "S"],
      [5, "FLAG"],
    ]);
  });

  test("a type position and a non-process `env` are no read", () => {
    expect(
      lines(
        "type E = typeof process.env;\nconst x: typeof process.env = {};\nconst y = ctx.env.X;",
      ),
    ).toEqual([]);
  });

  test("a line after non-ASCII text is still the right line", () => {
    expect(lines(`const s = "héllo 🎉";\n\nconst k = process.env.K;`)).toEqual([[3, "K"]]);
  });

  test("TSX and plain JS parse too", () => {
    expect(lines("const k = process.env.K;\nexport const C = () => <b>{k}</b>;", "x.tsx")).toEqual([
      [1, "K"],
    ]);
    expect(lines("const k = process.env.K;", "x.mjs")).toEqual([[1, "K"]]);
  });

  test("a file that does not parse yields nothing (the bundler reports it)", () => {
    expect(lines("const k = process.env.K; {{{")).toEqual([]);
  });
});

describe("moduleScopeEnvWarnings", () => {
  test("nothing found says nothing", () => {
    expect(moduleScopeEnvWarnings([])).toEqual([]);
  });

  test("one line per finding, then the remedy naming ctx.env, a resolver's env and stepEnv", () => {
    const out = moduleScopeEnvWarnings([
      { file: "agent.ts", line: 3, key: "A", text: "const a = process.env.A;" },
      { file: "lib/x.ts", line: 1, key: undefined, text: "const { B } = process.env;" },
    ]);
    expect(out).toHaveLength(3);
    expect(out[0]).toBe("agent.ts:3 reads process.env.A at module scope: const a = process.env.A;");
    expect(out[1]).toBe("lib/x.ts:1 reads process.env at module scope: const { B } = process.env;");
    expect(out[2]).toMatch(/ctx\.env/);
    expect(out[2]).toMatch(/\{ env \}/);
    expect(out[2]).toMatch(/stepEnv/);
  });
});

describe("projectModuleFile (which modules are the project's own)", () => {
  const root = path.resolve("/proj");
  const at = (...parts: string[]) => path.join(root, ...parts);

  test("the project's own code, relative and POSIX", () => {
    expect(projectModuleFile([root], at("agent.ts"))).toBe("agent.ts");
    expect(projectModuleFile([root], at("tools", "a.mts"))).toBe("tools/a.mts");
  });

  test("not node_modules, the generated entry, a query, a virtual id, a non-code file, or outside", () => {
    expect(projectModuleFile([root], at("node_modules", "dep", "index.js"))).toBeUndefined();
    expect(projectModuleFile([root], at(".aai", "worker-entry.ts"))).toBeUndefined();
    expect(projectModuleFile([root], `${at("system-prompt.md")}?raw`)).toBeUndefined();
    expect(projectModuleFile([root], "\0virtual:x.ts")).toBeUndefined();
    expect(projectModuleFile([root], at("data.json"))).toBeUndefined();
    expect(projectModuleFile([root], path.resolve("/elsewhere/sdk.ts"))).toBeUndefined();
  });
});

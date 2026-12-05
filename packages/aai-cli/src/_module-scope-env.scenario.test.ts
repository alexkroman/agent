// Copyright 2026 the AAI authors. MIT license.
/**
 * `aai build` warns about a module-scope `process.env` read — the WIRING.
 *
 * The detector is specced over strings in `_module-scope-env.test.ts`; what
 * only a real bundle can show is that the plugin rides the pass `aai build`
 * runs, sees the project's own modules (an imported helper included) and not
 * the SDK it bundles alongside, says each finding once although the build
 * bundles twice (vendor pre-build, then the full worker), and never fails the
 * build. Scenario tier: it runs the real bundler.
 */

import { writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect } from "vitest";
import { createFakeUi, linkSdkNodeModules, test, writeFiles } from "./_test-utils.ts";
import { executeBuild } from "./build.ts";

describe("aai build: module-scope process.env reads", () => {
  test("warns once per read in the project's own modules, and still builds", async ({
    tmpDir: dir,
  }) => {
    await linkSdkNodeModules(dir);
    await writeFiles(dir, {
      "agent.ts": [
        `import { agent } from "@alexkroman1/aai";`,
        `import { region } from "./lib/config.ts";`,
        "const KEY = process.env.ARCHIVE_KEY;",
        `const dev = process.env.NODE_ENV !== "production";`,
        `export default agent({ name: "env-reads", promptContext: String(KEY) + region + dev });`,
      ].join("\n"),
      "lib/config.ts": `export const region = process.env["REGION"] ?? "us";\n`,
      "tools/lookup.ts": [
        `import { tool } from "@alexkroman1/aai";`,
        `export default tool({ description: "d", execute: (_args, ctx) => ctx.env.X ?? process.env.Y });`,
      ].join("\n"),
    });
    const ui = createFakeUi();
    const result = await executeBuild({ cwd: dir, skipTests: true, skipTypecheck: true }, { ui });
    expect(result.ok).toBe(true);

    const warnings = ui.said("warn").filter((w) => /at module scope|process\.env/.test(w));
    expect(warnings).toEqual([
      "agent.ts:3 reads process.env.ARCHIVE_KEY at module scope: const KEY = process.env.ARCHIVE_KEY;",
      `lib/config.ts:1 reads process.env.REGION at module scope: export const region = process.env["REGION"] ?? "us";`,
      expect.stringMatching(/ctx\.env.*stepEnv/s),
    ]);
  });

  test("a project with no module-scope read says nothing about it", async ({ tmpDir: dir }) => {
    await linkSdkNodeModules(dir);
    await writeFile(
      path.join(dir, "agent.ts"),
      `export default { name: "quiet", systemPrompt: "T", tools: {} };\n`,
    );
    const ui = createFakeUi();
    const result = await executeBuild({ cwd: dir, skipTests: true, skipTypecheck: true }, { ui });
    expect(result.ok).toBe(true);
    expect(ui.all().filter((w) => /at module scope/.test(w))).toEqual([]);
  });
});

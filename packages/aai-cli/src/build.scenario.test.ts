// Copyright 2025 the AAI authors. MIT license.
// `aai build` (build.ts) through a REAL bundler pass: the build result, the
// worker artifact `aai start` boots, and which prompt shipped. SCENARIO tier
// (a real Vite/rolldown build with the SDK runtime inlined, seconds each); the
// pure parts of build.ts are `build.test.ts`.
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect } from "vitest";
import { linkSdkNodeModules, test } from "./_test-utils.ts";
import { executeBuild, WORKER_ARTIFACT_REL } from "./build.ts";

describe("executeBuild", () => {
  test("returns the agent name and worker size", async ({ tmpDir: dir }) => {
    await linkSdkNodeModules(dir);
    await writeFile(
      path.join(dir, "agent.ts"),
      `export default { name: "exec-build", systemPrompt: "Test", greeting: "Hi", tools: {} };`,
    );
    // Skip the gates — this test covers the bundle+eval step, and the
    // temp project has no test file or tsconfig anyway.
    const result = await executeBuild({ cwd: dir, skipTests: true, skipTypecheck: true });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.name).toBe("exec-build");
      expect(result.data.workerBytes).toBeGreaterThan(20);
    }
  });

  test("leaves the built worker on disk, importable, where `aai start` looks for it", async ({
    tmpDir: dir,
  }) => {
    // The self-hosting contract: `npm start` runs `aai build` and then
    // imports this exact path. The scaffold's `server.mjs` hardcodes it (it
    // cannot import from the CLI), so nothing but a test holds the two ends
    // together in-tree — the `npm start` leg of e2e.test.ts is the only tier
    // that runs both as a user does.
    await linkSdkNodeModules(dir);
    await writeFile(
      path.join(dir, "agent.ts"),
      `export default { name: "on-disk", systemPrompt: "Test", greeting: "Hi", tools: {} };`,
    );

    const result = await executeBuild({ cwd: dir, skipTests: true, skipTypecheck: true });

    const written = path.join(dir, WORKER_ARTIFACT_REL);
    expect(result.ok && result.data.worker).toBe(written);
    // Importable, not merely present: this is the module `npm start`
    // boots, and its default export is the agent with its tools already
    // attached by the generated entry.
    const mod = await import(pathToFileURL(written).href);
    expect((mod.default as { name: string }).name).toBe("on-disk");
  });
});

describe("executeBuild reports WHICH prompt shipped", () => {
  // Deleting `system-prompt.md` swaps in DEFAULT_SYSTEM_PROMPT — a total
  // personality change — with exit 0 and, before this, nothing in the result
  // saying so. `withSystemPrompt` cannot refuse it: an agent with no file is
  // what a project with no file legitimately looks like. So the build REPORTS
  // the source instead. This spec is also what pins `build.ts`'s copy of the
  // file name against `worker-bundler.ts`'s, the two being unshareable.
  test("names the file, then the framework default once it is gone", {
    timeout: 240_000,
  }, async ({ tmpDir: dir }) => {
    await linkSdkNodeModules(dir);
    await writeFile(
      path.join(dir, "agent.ts"),
      `import { agent } from "@alexkroman1/aai";\nexport default agent({ name: "prompt-source" });`,
    );
    await writeFile(path.join(dir, "system-prompt.md"), "You are a pirate. Always say arrr.\n");

    const withFile = await executeBuild({ cwd: dir, skipTests: true, skipTypecheck: true });
    expect(withFile.ok && withFile.data.systemPrompt).toBe("system-prompt.md");

    await rm(path.join(dir, "system-prompt.md"));
    const without = await executeBuild({ cwd: dir, skipTests: true, skipTypecheck: true });
    expect(without.ok && without.data.systemPrompt).toContain("framework default");
  });

  test("names agent.ts when a raw config declares the prompt there", async ({ tmpDir: dir }) => {
    await linkSdkNodeModules(dir);
    // Only a raw `export default {...}` can still carry one: `agent()` refuses
    // the key, and the prompt a project runs is its `system-prompt.md`.
    await writeFile(
      path.join(dir, "agent.ts"),
      `export default { name: "inline", systemPrompt: "Be brief." };`,
    );
    const result = await executeBuild({ cwd: dir, skipTests: true, skipTypecheck: true });
    expect(result.ok && result.data.systemPrompt).toBe("agent.ts");
  });
});

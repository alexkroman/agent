// Copyright 2025 the AAI authors. MIT license.
// `aai build` (build.ts): the prompt-source report and the deploy-env
// warnings. The real builds — the worker artifact `aai start` boots, and which
// prompt shipped — are `build.scenario.test.ts`; the bundle itself is
// `_bundler.test.ts` / `_bundler.scenario.test.ts`.
import { access, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_SYSTEM_PROMPT } from "@alexkroman1/aai";
import { describe, expect } from "vitest";
import { test } from "./_vitest-runner-test-utils.ts";
// `missingDeployEnv` imports this lazily (it pulls the SDK runtime barrel).
// Loading it at collection keeps that cold import out of whichever config
// test runs first, where it alone could exceed the 5s unit-tier budget.
import "./_preflight.ts";
import {
  executeBuild,
  missingDeployEnv,
  missingEnvWarnings,
  systemPromptSource,
  WORKER_ARTIFACT_REL,
} from "./build.ts";

// The gates `executeBuild` runs BEFORE any bundling, so a refusal here costs no
// bundler pass. What it builds is `build.scenario.test.ts`.
describe("executeBuild refuses before it bundles", () => {
  test("an unknown --target, before the suite is even spawned", async ({
    tmpDir: dir,
    deps,
    exec,
  }) => {
    await writeFile(path.join(dir, "agent.test.ts"), "");
    await expect(executeBuild({ cwd: dir, target: "lambda" }, deps)).rejects.toMatchObject({
      code: "usage",
      message: expect.stringContaining('Unknown build target "lambda"'),
    });
    expect(exec).not.toHaveBeenCalled();
  });

  test("a failing suite fails the build as test_failed, and leaves no worker", async ({
    tmpDir: dir,
    deps,
    exec,
  }) => {
    await writeFile(path.join(dir, "agent.test.ts"), "");
    exec.mockImplementation(() => {
      throw new Error("1 test failed");
    });
    await expect(executeBuild({ cwd: dir }, deps)).rejects.toMatchObject({
      code: "test_failed",
      hint: expect.stringContaining("--skip-tests"),
    });
    expect(exec).toHaveBeenCalledOnce();
    await expect(access(path.join(dir, WORKER_ARTIFACT_REL))).rejects.toThrow();
  });
});

describe("systemPromptSource", () => {
  test("a workflow app has no prompt to source, and the report says so", async ({
    tmpDir: dir,
  }) => {
    // The failure this pins: `aai build` on a workflow app reported "the
    // framework default (DEFAULT_SYSTEM_PROMPT)" — a prompt no model ever
    // receives, read as one that shipped.
    expect(await systemPromptSource(dir, DEFAULT_SYSTEM_PROMPT, "workflow-app")).toBe(
      "none (workflow app)",
    );
    // Every session mode still reports the default as the default.
    expect(await systemPromptSource(dir, DEFAULT_SYSTEM_PROMPT, "pipeline")).toContain(
      "framework default",
    );
    expect(await systemPromptSource(dir, DEFAULT_SYSTEM_PROMPT, "text")).toContain(
      "framework default",
    );
  });
});

describe("missingDeployEnv", () => {
  test("reports a variable the declaration names and the host has no value for", async ({
    tmpDir: dir,
  }) => {
    await writeFile(path.join(dir, ".env.example"), "ASSEMBLYAI_API_KEY=\n");
    expect(await missingDeployEnv(dir, "vercel", {})).toEqual(["ASSEMBLYAI_API_KEY"]);
  });

  test("a value in .env does NOT suppress it — .env never reaches the deployment", async ({
    tmpDir: dir,
  }) => {
    // The case this check exists for, and the one a `resolveServerEnv`-based
    // implementation gets wrong. `.env` IS uploaded into a host's build
    // workspace (Vercel filters uploads by `.vercelignore`, not by
    // `.gitignore`'s contents) and is deliberately absent from the deployment
    // artifact — `RUNTIME_FILES` in `_vercel-output.ts`, where shipping it was
    // a credential leak. So a resolver would find this key, report nothing,
    // and the deployed function would still see no value.
    await writeFile(path.join(dir, ".env.example"), "ASSEMBLYAI_API_KEY=\n");
    await writeFile(path.join(dir, ".env"), "ASSEMBLYAI_API_KEY=a-real-local-key\n");
    expect(await missingDeployEnv(dir, "vercel", {})).toEqual(["ASSEMBLYAI_API_KEY"]);
  });

  test("stays quiet for the node target, which deploys nowhere", async ({ tmpDir: dir }) => {
    // `aai start` reads `.env` at boot and a provider credential still arrives
    // through `withHostCredentialFallback`, so a blank declaration is a
    // developer mid-setup. Warning here would fire on every local build.
    await writeFile(path.join(dir, ".env.example"), "ASSEMBLYAI_API_KEY=\n");
    expect(await missingDeployEnv(dir, "node", {})).toEqual([]);
  });

  test("a value on the host clears it, and an empty string does not", async ({ tmpDir: dir }) => {
    await writeFile(path.join(dir, ".env.example"), "SET_KEY=\nBLANK_KEY=\n");
    expect(await missingDeployEnv(dir, "vercel", { SET_KEY: "v", BLANK_KEY: "" })).toEqual([
      "BLANK_KEY",
    ]);
  });

  test("declares nothing when the project has no .env.example", async ({ tmpDir: dir }) => {
    expect(await missingDeployEnv(dir, "vercel", {})).toEqual([]);
  });

  test("names a requiredEnv key with no .env.example entry behind it", async ({ tmpDir: dir }) => {
    // The bug: `anywhere.md` promised "list what your tools read in
    // `requiredEnv` … the build warns by name about anything the deployment
    // will be missing", and this path derived from `.env.example` ALONE. So an
    // agent declaring ORDERS_API_KEY and nothing else got neither the warning
    // nor the `env add` step the printed `perSecret` sequence expands from this
    // same list — while the managed path (`_preflight.ts`) saw both sources.
    expect(
      await missingDeployEnv(
        dir,
        "vercel",
        {},
        {
          mode: "workflow-app",
          requiredEnv: ["ORDERS_API_KEY"],
        },
      ),
    ).toEqual(["ORDERS_API_KEY"]);
  });

  test("names a provider credential the normalized config implies", async ({ tmpDir: dir }) => {
    // Derived from the descriptors rather than declared anywhere by the author,
    // which is why the config has to be the NORMALIZED one (`__aaiConfig`) and
    // not the raw def — see `_preflight.ts`.
    expect(
      await missingDeployEnv(dir, "vercel", {}, { llm: { kind: "anthropic", options: {} } }),
    ).toContain("ANTHROPIC_API_KEY");
  });

  test("unions the two sources and de-duplicates a name in both", async ({ tmpDir: dir }) => {
    await writeFile(path.join(dir, ".env.example"), "FROM_EXAMPLE=\nIN_BOTH=\n");
    expect(
      await missingDeployEnv(
        dir,
        "vercel",
        {},
        {
          mode: "workflow-app",
          requiredEnv: ["IN_BOTH", "FROM_CONFIG"],
        },
      ),
    ).toEqual(["FROM_EXAMPLE", "IN_BOTH", "FROM_CONFIG"]);
  });

  test("a host value clears a config-derived name exactly as it clears a declared one", async ({
    tmpDir: dir,
  }) => {
    expect(
      await missingDeployEnv(
        dir,
        "vercel",
        { ORDERS_API_KEY: "v" },
        { mode: "workflow-app", requiredEnv: ["ORDERS_API_KEY"] },
      ),
    ).toEqual([]);
  });

  test("stays quiet for the node target even with a config in hand", async ({ tmpDir: dir }) => {
    // The early return is what makes `build.ts` skip the second bundle
    // evaluation on every ordinary local build, so it must not be reachable
    // past the config argument.
    expect(
      await missingDeployEnv(
        dir,
        "node",
        {},
        { mode: "workflow-app", requiredEnv: ["ORDERS_API_KEY"] },
      ),
    ).toEqual([]);
  });
});

describe("missingEnvWarnings", () => {
  test("names the command that sets it, with the variable substituted", () => {
    const [warning] = missingEnvWarnings(["ASSEMBLYAI_API_KEY"], "vercel", "Agent");
    expect(warning).toContain("vercel env add ASSEMBLYAI_API_KEY production");
    // The redeploy half: a host captured its variable set for the deployment
    // that already went out, so setting the value alone changes nothing.
    expect(warning).toContain("deploy again");
  });

  test("names deno's and modal's commands too, which it could not before", () => {
    // This test asserted the OPPOSITE: that `modal` "knows no command", so the
    // warning named the environment and nothing to run. That was true of
    // `TargetOutput.secret`, absent for both of these hosts on the grounds
    // that their commands were unverified — and they are the two whose secret
    // command a reader is least likely to guess. Both are verified now.
    const [deno] = missingEnvWarnings(["ASSEMBLYAI_API_KEY"], "deno", "Agent");
    expect(deno).toContain("deno deploy env add ASSEMBLYAI_API_KEY");

    const [modal] = missingEnvWarnings(["ASSEMBLYAI_API_KEY"], "modal", "Quickstart Assistant");
    expect(modal).toContain("modal secret create quickstart-assistant-env ASSEMBLYAI_API_KEY=");
  });

  test("resolves Modal's secret name from the AGENT, not a placeholder", () => {
    // The warning reads off the resolved sequence, so it cannot print a
    // literal `<secret>` beside a step showing the real name.
    const [warning] = missingEnvWarnings(["ASSEMBLYAI_API_KEY"], "modal", "Retail Support Bot");
    expect(warning).toContain("retail-support-bot-env");
    expect(warning).not.toContain("<secret>");
  });

  test("names the environment where the target really knows no command", () => {
    // `node` is the one that genuinely has none: the deployment is a process
    // someone starts, which reads `.env` at boot. In practice it never reaches
    // here — `missingDeployEnv` returns nothing for a target with no output
    // directory — so this pins the FALLBACK branch, which is the only thing
    // standing between a future target with no secret command and a crash.
    const [warning] = missingEnvWarnings(["A"], "node", "Agent");
    expect(warning).toContain("Set it in the node environment");
  });

  test("one sentence per variable", () => {
    expect(missingEnvWarnings(["A", "B"], "vercel", "Agent")).toHaveLength(2);
  });
});

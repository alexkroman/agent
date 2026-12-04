import { existsSync, readFileSync } from "node:fs";
import process from "node:process";
import { defineConfig } from "vitest/config";
import { sharedConfig, sharedCoverageExclude } from "./vitest.shared.ts";

/**
 * Workspace root config. Each suite is defined ONCE, in its package's
 * `vitest.config.ts` (through `defineUnitProject`), and discovered here by
 * glob, so `--project <name>` and `pnpm --filter <pkg> test` load the same
 * file. Never re-declare a suite here: copies drift.
 */
/**
 * `aai-templates`' config imports the SDK's BUILT `testing/vite` entry (a config
 * file loads without the `@dev/source` condition), and vitest loads every
 * project's config before `--project` filters them — so without a built SDK a
 * root run of ANY project died with `ERR_MODULE_NOT_FOUND` naming neither the
 * culprit nor the fix (#2022). Leave that one project out, and say how to get
 * it back, rather than fail the projects that need no build.
 */
/**
 * What the cloud SessionStart build did, when it recorded anything
 * (`.claude/hooks/session-setup.sh`, #2026) — so a missing dist names its cause.
 */
function sessionBuildNote(): string {
  const file = new URL("node_modules/.cache/aai-session/build", import.meta.url);
  if (!existsSync(file)) return "";
  const state = readFileSync(file, "utf8").trim();
  return state === "ok" ? "" : ` (The SessionStart build recorded: ${state}.)`;
}

const SDK_TEST_ENTRY = "packages/aai/dist/host/testing-vite-barrel.js";
const sdkBuilt = existsSync(new URL(SDK_TEST_ENTRY, import.meta.url));
// Workers re-load this file; say it once per run.
if (!sdkBuilt && process.env.AAI_VITEST_TEMPLATES_SKIP_NOTED !== "1") {
  process.env.AAI_VITEST_TEMPLATES_SKIP_NOTED = "1";
  console.warn(
    `vitest: skipping the aai-templates project — ${SDK_TEST_ENTRY} is missing. ` +
      "Run `pnpm --filter @alexkroman1/aai build` to include it." +
      sessionBuildNote(),
  );
}

export default defineConfig({
  ...sharedConfig,
  test: {
    ...sharedConfig.test,
    // Refuse a `node_modules` installed for another commit (#2018).
    globalSetup: ["./scripts/vitest-deps-in-sync.mjs"],
    coverage: {
      provider: "v8",
      include: ["packages/*/"],
      exclude: [
        ...sharedCoverageExclude,
        // CLI entry point can't be unit tested.
        "packages/aai-cli/src/cli.ts",
      ],
      // No thresholds: the floors that gate are each package's own, which is
      // what `turbo run test:coverage` and CI's matrix evaluate.
    },
    projects: [
      "packages/*",
      ...(sdkBuilt ? [] : ["!packages/aai-templates"]),
      // One typecheck-only project per package with `.test-d.ts` files, each
      // under its own tsconfig (aai-ui's needs `lib: DOM` and `jsx`). A local
      // shortcut only: `turbo run typecheck` is what gates a `.test-d.ts`.
      {
        ...sharedConfig,
        test: {
          ...sharedConfig.test,
          name: "aai-types",
          root: "packages/aai",
          include: [],
          typecheck: {
            enabled: true,
            only: true,
            include: ["**/*.test-d.ts"],
          },
        },
      },
      {
        ...sharedConfig,
        test: {
          ...sharedConfig.test,
          name: "aai-ui-types",
          root: "packages/aai-ui",
          include: [],
          typecheck: {
            enabled: true,
            only: true,
            include: ["**/*.test-d.ts"],
          },
        },
      },
      {
        ...sharedConfig,
        test: {
          ...sharedConfig.test,
          name: "aai-runtime-types",
          root: "packages/aai-runtime",
          include: [],
          typecheck: {
            enabled: true,
            only: true,
            include: ["**/*.test-d.ts"],
          },
        },
      },
    ],
  },
});

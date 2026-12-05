import { fileURLToPath } from "node:url";
import { defineUnitProject } from "../../vitest.shared.ts";

export default defineUnitProject({
  name: "aai-server",
  // The unit tier never RUNS the guest harness, it only passes its path to a
  // mocked spawn — so it names the path the build would write and needs no
  // build (no `globalSetup`). A spec that really boots one finds no file there
  // and fails loudly: it belongs in `*.scenario.test.ts`, whose tier builds the
  // harness (`PACKAGE_GLOBAL_SETUP` in `vitest.slow.config.ts`).
  env: {
    GUEST_HARNESS_PATH: fileURLToPath(new URL("../aai-guest/dist/harness.mjs", import.meta.url)),
  },
  test: {
    // Mutates process-global state (signal handlers, env, global dispatchers).
    // `threads` measured no faster. `isolate: false` measured ~6x faster but
    // is NOT on: module state leaks between files (`public-origin.ts`'s
    // observed origin, `live-streams.ts`'s shutdown latch), and the CPU-bound
    // gzip-bomb spec in `gzip-request.test.ts` then misses the 5 s tier budget.
    pool: "forks",
  },
  thresholds: { lines: 92, functions: 88, branches: 84, statements: 90 },
});

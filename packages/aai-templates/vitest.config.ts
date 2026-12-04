import { aaiAgentPlugin, defineAgentTestConfig } from "@alexkroman1/aai/testing/vite";
import { defineUnitProject } from "../../vitest.shared.ts";

// Template specs are the exemplars `aai init` copies, so they run under the
// SAME test options a scaffolded project gets from `defineAgentTestConfig()` —
// `globals: true` above all, which is what registers Testing Library's
// automatic cleanup. Only `reporters` stays the repo's (CI's dot +
// github-actions): it shapes the run's output, never what a spec can observe.
// `templates.test.ts` pins the two configs' shared keys as equal.
const { test: agentTest } = defineAgentTestConfig();
const { reporters: _agentReporters, ...agentTestOptions } = agentTest;

export default defineUnitProject({
  name: "aai-templates",
  // Serves `virtual:aai/agent` to each template's specs. Prompt files load
  // through Vite's native `?raw` suffix.
  plugins: [aaiAgentPlugin()],
  test: agentTestOptions,
  // Globs, never a filename list: this package's gate specs plus every
  // template's own tests, picked up on creation.
  include: ["src/*.test.ts", "templates/*/*.test.{ts,tsx}"],
  coverageExclude: ["scaffold/**"],
  // Lower than other packages on purpose: templates are read as examples, and
  // each one's tests cover its own tools rather than every branch.
  thresholds: { lines: 89, functions: 89, branches: 76, statements: 87 },
});

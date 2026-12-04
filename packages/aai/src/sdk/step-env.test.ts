// Copyright 2026 the AAI authors. MIT license.
/**
 * Specs for the step env.
 *
 * The property that cannot be asserted here is the one the module doc argues
 * for: that a step bundle's own copy of this module reads the slot the guest's
 * copy published. Two module instances need two bundles and a real transform,
 * which is `aai-cli`'s `dev-workflow.scenario.test.ts`. What IS assertable is
 * every rule the slot itself carries — replace, drop-undefined, no per-key
 * fallback once published, and the unpublished fallback that keeps an exported
 * step callable from a spec.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import { missingEnvMessage } from "./_missing-env.ts";
import { MissingEnvError } from "./missing-env-error.ts";
import { publishStepInfoReader } from "./step-attempt.ts";
import {
  publishStepEnv,
  publishStepEnvOverlay,
  requireStepEnv,
  stepEnv,
  stepEnvContext,
} from "./step-env.ts";

// Return the process to "nothing has published", which is how it starts.
// Through the module's own unpublish rather than by hand-copying its private
// `Symbol.for` key and deleting the global: that copy was load-bearing — it is
// what made the "falls back to the process env" case reachable — so a rename of
// `STEP_ENV_SLOT` would have turned this teardown into a silent no-op and the
// fallback test into one that passes on the previous test's leftovers.
afterEach(() => {
  publishStepEnv(undefined);
  publishStepEnvOverlay(undefined);
  publishStepInfoReader(undefined);
});

describe("the per-client overlay", () => {
  test("is authoritative for every name it holds — one held as absent reads absent", () => {
    // A client with no key of its own must not read the operator's: the
    // overlay names every provider key, the missing ones as `undefined`.
    publishStepEnv({ ASSEMBLYAI_API_KEY: "house", ANTHROPIC_API_KEY: "house", DB: "db" });
    publishStepEnvOverlay(() => ({ ASSEMBLYAI_API_KEY: "alice", ANTHROPIC_API_KEY: undefined }));
    expect(stepEnv("ASSEMBLYAI_API_KEY")).toBe("alice");
    expect(stepEnv("ANTHROPIC_API_KEY")).toBeUndefined();
    expect(stepEnv("DB")).toBe("db");
    expect(stepEnvContext().env).toEqual({ ASSEMBLYAI_API_KEY: "alice", DB: "db" });
  });

  test("outside a keyed run, the published env alone", () => {
    publishStepEnv({ ASSEMBLYAI_API_KEY: "house" });
    publishStepEnvOverlay(() => undefined);
    expect(stepEnv("ASSEMBLYAI_API_KEY")).toBe("house");
    expect(stepEnvContext().env).toEqual({ ASSEMBLYAI_API_KEY: "house" });
  });
});

describe("stepEnv", () => {
  test("reads the published agent env", () => {
    publishStepEnv({ ASSEMBLYAI_API_KEY: "sk-live" });
    expect(stepEnv("ASSEMBLYAI_API_KEY")).toBe("sk-live");
  });

  test("does NOT fall back per key once an env is published", () => {
    // The parity rule: what a step can read is what `.env` and `aai secret put`
    // declare, so a shell-exported key must not make a workflow work under
    // `aai dev` and fail after a deploy.
    vi.stubEnv("ASSEMBLYAI_API_KEY", "from-the-shell");
    publishStepEnv({ SOMETHING_ELSE: "x" });
    expect(stepEnv("ASSEMBLYAI_API_KEY")).toBeUndefined();
  });

  test("falls back to the process env when nothing has published", () => {
    // A spec calling an exported step directly, or a script — there is no agent
    // env in the process at all, and answering `undefined` would make every
    // step untestable without reaching for the publisher.
    vi.stubEnv("ASSEMBLYAI_API_KEY", "from-the-shell");
    expect(stepEnv("ASSEMBLYAI_API_KEY")).toBe("from-the-shell");
  });

  test("publishing `undefined` unpublishes, restoring the process-env fallback", () => {
    vi.stubEnv("ASSEMBLYAI_API_KEY", "from-the-shell");
    publishStepEnv({ SOMETHING_ELSE: "x" });
    expect(stepEnv("ASSEMBLYAI_API_KEY")).toBeUndefined();
    publishStepEnv(undefined);
    expect(stepEnv("ASSEMBLYAI_API_KEY")).toBe("from-the-shell");
  });

  test("an EMPTY record is published, and is not the same as nothing published", () => {
    // The distinction the unpublish above turns on: `{}` still switches off the
    // per-key fallback, so it cannot stand in for "no host published one".
    vi.stubEnv("ASSEMBLYAI_API_KEY", "from-the-shell");
    publishStepEnv({});
    expect(stepEnv("ASSEMBLYAI_API_KEY")).toBeUndefined();
  });

  test("publishing replaces, because a redeploy is not a merge", () => {
    publishStepEnv({ A: "1", B: "2" });
    publishStepEnv({ A: "3" });
    expect(stepEnv("A")).toBe("3");
    expect(stepEnv("B")).toBeUndefined();
  });

  test("drops an undefined value rather than storing the key", () => {
    // Otherwise a declared-but-unset `.env` entry would read as present and
    // `requireStepEnv` would hand a provider an empty credential.
    publishStepEnv({ ASSEMBLYAI_API_KEY: undefined });
    expect(stepEnv("ASSEMBLYAI_API_KEY")).toBeUndefined();
  });
});

describe("requireStepEnv", () => {
  test("returns the value when it is set", () => {
    publishStepEnv({ ASSEMBLYAI_API_KEY: "sk-live" });
    expect(requireStepEnv("ASSEMBLYAI_API_KEY")).toBe("sk-live");
  });

  test("names the key and how to set it", () => {
    publishStepEnv({});
    expect(() => requireStepEnv("ASSEMBLYAI_API_KEY")).toThrow(
      /Missing ASSEMBLYAI_API_KEY.*aai secret put ASSEMBLYAI_API_KEY/s,
    );
  });

  test("throws a MissingEnvError naming the key, so a catch can classify it", () => {
    publishStepEnv({});
    expect(() => requireStepEnv("ASSEMBLYAI_API_KEY")).toThrow(MissingEnvError);
    expect(() => requireStepEnv("ASSEMBLYAI_API_KEY")).toThrow(
      expect.objectContaining({
        name: "MissingEnvError",
        envName: "ASSEMBLYAI_API_KEY",
        message: missingEnvMessage("ASSEMBLYAI_API_KEY"),
      }),
    );
  });

  test("treats an empty value as absent", () => {
    // An empty string authenticates nothing, and a provider reporting a bad key
    // is a worse report than this one.
    publishStepEnv({ ASSEMBLYAI_API_KEY: "" });
    expect(() => requireStepEnv("ASSEMBLYAI_API_KEY")).toThrow(/Missing ASSEMBLYAI_API_KEY/);
  });
});

describe("stepEnvContext", () => {
  test("hands over the whole published env, frozen", () => {
    publishStepEnv({ A: "1", B: "2", C: undefined });
    const ctx = stepEnvContext();
    expect(ctx.env).toEqual({ A: "1", B: "2" });
    expect(Object.isFrozen(ctx.env)).toBe(true);
  });

  test("falls back to a frozen COPY of the process env when nothing published", () => {
    vi.stubEnv("AAI_STEP_ENV_CONTEXT_PROBE", "from-process");
    const ctx = stepEnvContext();
    expect(ctx.env.AAI_STEP_ENV_CONTEXT_PROBE).toBe("from-process");
    expect(Object.isFrozen(ctx.env)).toBe(true);
  });

  test("carries the running step's signal, and none outside a step", () => {
    publishStepEnv({});
    expect(stepEnvContext()).not.toHaveProperty("signal");
    const controller = new AbortController();
    publishStepInfoReader(() => ({
      name: "s",
      key: "s#0",
      attempt: 1,
      maxAttempts: 3,
      isLastAttempt: false,
      signal: controller.signal,
    }));
    expect(stepEnvContext().signal).toBe(controller.signal);
  });

  test("is assignable from what a tool already holds", () => {
    // A ToolContext-shaped value: `env` plus a required signal.
    const fromTool: { env: Readonly<Partial<Record<string, string>>>; signal: AbortSignal } = {
      env: { A: "1" },
      signal: new AbortController().signal,
    };
    const shared: ReturnType<typeof stepEnvContext> = fromTool;
    expect(shared.env.A).toBe("1");
  });
});

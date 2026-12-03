// Copyright 2026 the AAI authors. MIT license.
/**
 * A run's CLIENT (`StartOptions.client`, journaled as `client!`) and the
 * per-client keys its steps read: the engine asks `credentials` once per walk,
 * `stepEnv` reads them before the published env, and a run started from inside
 * a run works for the same client. Driven through the in-process engine with
 * the step-env slots published as `installWorkflowSupport` publishes them.
 */

import { workflow } from "@alexkroman1/aai";
import { publishStepEnv, publishStepEnvOverlay } from "@alexkroman1/aai/host-internal";
import { stepEnv, stepEnvContext } from "@alexkroman1/aai/step";
import { omitUndefined } from "@alexkroman1/aai/utils";
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { makeLogger } from "../_logger-test-utils.ts";
import type { ServerCredentials } from "../providers/client-credentials.ts";
import { createInProcessWorkflowEngine, type InProcessWorkflowEngine } from "./in-process.ts";
import { createMemoryJournal } from "./journal/backends/memory.ts";
import { RUN_CLIENT_STEP } from "./replay/run-client.ts";
import { currentRun } from "./run-context.ts";

/** The two step-env slots, as a server publishes them, undone after the test. */
function publishSlots(): void {
  publishStepEnv({ ASSEMBLYAI_API_KEY: "house", SUPABASE_URL: "https://db" });
  publishStepEnvOverlay(() => currentRun()?.credentials);
  onTestFinished(() => {
    publishStepEnv(undefined);
    publishStepEnvOverlay(undefined);
  });
}

function harness(lookup?: ServerCredentials) {
  publishSlots();
  const journal = createMemoryJournal();
  const seen: Record<string, string | undefined> = {};
  let engine!: InProcessWorkflowEngine;
  engine = createInProcessWorkflowEngine({
    workflows: {
      parent: workflow({
        description: "parent",
        run: async (_input, ctx) => {
          seen.parent = await ctx.step("read", async () => stepEnv("ASSEMBLYAI_API_KEY"));
          seen.parentDb = await ctx.step("db", async () => stepEnvContext().env.SUPABASE_URL);
          // A run started from inside this one — a child inherits the client.
          return await ctx.step("spawn", () => engine.start("child", [{}]));
        },
      }),
      child: workflow({
        description: "child",
        run: async (_input, ctx) => {
          seen.child = await ctx.step("read", async () => stepEnv("ASSEMBLYAI_API_KEY"));
        },
      }),
    },
    journal,
    logger: makeLogger(),
    ...omitUndefined({ credentials: lookup }),
  });
  return { engine, journal, seen };
}

async function settled(engine: InProcessWorkflowEngine, runId: string): Promise<void> {
  await vi.waitFor(async () => {
    const status = (await engine.getRun(runId))?.status;
    if (status !== "completed") throw new Error(`run ${runId} is ${status}`);
  });
}

describe("a run's client", () => {
  test("its steps read the client's own keys first, and a child inherits them", async () => {
    const asked: string[] = [];
    const { engine, journal, seen } = harness((client) => {
      asked.push(client);
      return { keys: { ASSEMBLYAI_API_KEY: `key-of-${client}` } };
    });
    const runId = await engine.start("parent", [{}], { client: "u_alice" });
    await settled(engine, runId);
    const childId = String(await engine.readOutput(runId));
    await settled(engine, childId);

    expect(seen).toEqual({
      parent: "key-of-u_alice",
      // Only provider keys are the client's: the rest of `.env` is still there.
      parentDb: "https://db",
      child: "key-of-u_alice",
    });
    expect(asked.every((c) => c === "u_alice")).toBe(true);
    const childSteps = await journal.readSteps(childId);
    expect(childSteps.find((e) => e.key === RUN_CLIENT_STEP)?.output).toBe("u_alice");
  });

  test("only a client answered `undefined` reads the house key; no client, or a refusal, reads none", async () => {
    const { engine, seen } = harness((client) =>
      client === "u_bob" ? undefined : { refuse: "no key of their own" },
    );
    // Failing closed: a start that named no client never spends the operator's key.
    const nobody = await engine.start("parent", [{}]);
    await settled(engine, nobody);
    expect(seen.parent).toBeUndefined();
    expect(seen.parentDb).toBe("https://db");

    const bob = await engine.start("parent", [{}], { client: "u_bob" });
    await settled(engine, bob);
    expect(seen.parent).toBe("house");

    const carol = await engine.start("parent", [{}], { client: "u_carol" });
    await settled(engine, carol);
    expect(seen.parent).toBeUndefined();
  });

  test("with no lookup, a client is journaled but changes nothing", async () => {
    const { engine, journal, seen } = harness();
    const runId = await engine.start("parent", [{}], { client: "u_alice" });
    await settled(engine, runId);
    expect(seen.parent).toBe("house");
    const steps = await journal.readSteps(runId);
    expect(steps.find((e) => e.key === RUN_CLIENT_STEP)?.output).toBe("u_alice");
  });
});

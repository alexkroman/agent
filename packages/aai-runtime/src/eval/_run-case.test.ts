// Copyright 2026 the AAI authors. MIT license.
/**
 * `runCase` noting the failing try for the `AAI_EVAL_REPEAT` summary — the
 * wiring between a case's session and `SuiteSpread`, which neither half's own
 * spec can see: `_spread.test.ts` hands `noteTranscript` a string it made up,
 * and `transcript.test.ts` never throws.
 */

import { agent, tool, workflow } from "@alexkroman1/aai";
import { withTools } from "@alexkroman1/aai/manifest";
import { describe, expect, onTestFinished, test } from "vitest";
import { z } from "zod";
import { ALL_PROVIDER_ENV_VARS } from "../providers/resolve.ts";
import { suiteNetwork } from "./_network-install.ts";
import { runCase } from "./_run-case.ts";
import { runRepeats, SuiteSpread } from "./_spread.ts";
import type { DescribeEvalOptions } from "./describe.ts";
import { evalNetwork, setEvalPassthroughFetch } from "./network.ts";
import { STUB_LLM_API_KEY_ENV } from "./stub-llm.ts";

describe("runCase", () => {
  test("a failing body leaves its try's transcript for the summary, refusals included", async () => {
    const net = suiteNetwork("stub", []);
    net.install();
    onTestFinished(() => net.restore());
    const failing = runCase({
      agent: agent({ name: "Desk" }),
      mode: "stub",
      options: { network: evalNetwork() },
      caseOptions: { stubReply: "One moment, please." },
      net,
      body: async ({ session }) => {
        await session.say("Book a table for four.");
        await fetch("https://api.twilio.com/Calls").catch(() => undefined);
        throw new Error("expected 'One moment, please.' to match /booked/i");
      },
    });
    await expect(failing).rejects.toBeInstanceOf(Error);
    const thrown: unknown = await failing.catch((err: unknown) => err);
    const transcript = new SuiteSpread("s").record("books it", thrown).firstTranscript;
    expect(transcript).toContain("User: Book a table for four.");
    expect(transcript).toContain("Agent: One moment, please.");
    expect(transcript).toContain("GET https://api.twilio.com/Calls (refused)");
  });

  test("the failure a suite reports carries the transcript under its own message", async () => {
    const net = suiteNetwork("stub", []);
    const once = () =>
      runCase({
        agent: agent({ name: "Desk" }),
        mode: "stub",
        options: undefined,
        caseOptions: { stubReply: "One moment, please." },
        net,
        body: async ({ session }) => {
          const turn = await session.say("Book a table for four.");
          expect(turn.text).toMatch(/booked/i);
        },
      });
    const thrown = await runRepeats(once, "books it", 1, new SuiteSpread("s")).catch(
      (err: unknown) => err,
    );
    const message = (thrown as Error).message;
    // The assertion stays FIRST, so vitest's headline is still the claim.
    expect(message.split("\n")[0]).toBe("expected 'One moment, please.' to match /booked/i");
    expect(message).toMatch(
      /\n\n--- the failing try ---\n(.*\n)*User: Book a table for four\.\nAgent: One moment, please\.$/,
    );
  });

  test("`steps` beside `network` is refused before anything is installed", async () => {
    const net = suiteNetwork("stub", []);
    net.install();
    onTestFinished(() => net.restore());
    await expect(
      runCase({
        agent: agent({ name: "Desk" }),
        mode: "stub",
        options: { network: evalNetwork(), steps: { routes: {} } },
        caseOptions: { stubReply: "One moment, please." },
        net,
        body: async () => undefined,
      }),
    ).rejects.toThrow(/`steps` answers a step's HTTP/);
    // The scripted model is a process-global registration; refused ahead of
    // its install, it is not left registered for the next case to read.
    expect(ALL_PROVIDER_ENV_VARS).not.toContain(STUB_LLM_API_KEY_ENV);
  });

  test('a case\'s `network: "real"` passes its requests through, unlogged', async () => {
    const passed: string[] = [];
    const net = suiteNetwork("stub", []);
    net.install();
    // The fetch the dispatcher passes through to, swapped for a recorder so
    // nothing here reaches a real host.
    setEvalPassthroughFetch(async (input) => {
      passed.push(String(input));
      return new Response("ok");
    });
    onTestFinished(() => net.restore());
    const suite = evalNetwork();
    await runCase({
      agent: agent({ name: "Desk" }),
      mode: "stub",
      options: { network: suite },
      caseOptions: { stubReply: "Done.", network: "real" },
      net,
      defaultNetworkCase: "reaches out",
      body: async ({ network }) => {
        expect(network).toBeUndefined();
        expect(await (await fetch("https://status.example/")).text()).toBe("ok");
      },
    });
    expect(passed).toEqual(["https://status.example/"]);
    expect(suite.requests()).toEqual([]);
    // Over: the next request is refused again, not let out.
    await expect(fetch("https://status.example/")).rejects.toThrow(/refused/);
  });

  test('a case\'s `network: "real"` in a suite that DECLARED a network is refused', async () => {
    const net = suiteNetwork("stub", []);
    await expect(
      runCase({
        agent: agent({ name: "Desk" }),
        mode: "stub",
        options: { network: evalNetwork() },
        caseOptions: { network: "real" },
        net,
        body: async () => undefined,
      }),
    ).rejects.toThrow(/suite of its own/);
  });

  test("`network` beside `fetch` is refused before anything is installed", async () => {
    const net = suiteNetwork("stub", []);
    await expect(
      runCase({
        agent: agent({ name: "Desk" }),
        mode: "stub",
        options: { network: evalNetwork(), fetch: globalThis.fetch },
        caseOptions: undefined,
        net,
        body: async () => undefined,
      }),
    ).rejects.toThrow(/`network` replaces `fetch` and `workflowOptions.stepFetch`/);
  });

  test("`settleRuns.timeoutMs` that is not positive is refused before anything is installed", async () => {
    const net = suiteNetwork("stub", []);
    await expect(
      runCase({
        agent: agent({ name: "Desk" }),
        mode: "stub",
        options: { settleRuns: { timeoutMs: 0 } },
        caseOptions: undefined,
        net,
        body: async () => undefined,
      }),
    ).rejects.toThrow(/`settleRuns.timeoutMs` must be a positive number/);
  });

  test("`settleRuns: { timeoutMs }` fails naming each run still in flight", async () => {
    await expect(runStuckCase({ settleRuns: { timeoutMs: 50 } })).rejects.toThrow(
      /settleRuns: 1 workflow run\(s\) still in flight after 50ms: stuck \S+ \(running\)/,
    );
  });

  test("`settleRuns: { timeoutMs }` never stretches a run's own shorter bound", async () => {
    await expect(
      runStuckCase({ settleRuns: { timeoutMs: 60_000 }, workflowOptions: { timeoutMs: 50 } }),
    ).rejects.toThrow(/did not settle within 50ms/);
  });
});

/**
 * A case whose one tool starts a run held on a gate nobody opens until the
 * test finishes — so whatever settles it is the harness's bound.
 */
function runStuckCase(options: Omit<DescribeEvalOptions, "network">): Promise<void> {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  onTestFinished(() => release());
  const stuck = workflow({
    description: "Wait for a gate nobody opens",
    input: z.object({}),
    run: async () => {
      await gate;
      return { done: true };
    },
  });
  const startStuck = tool({
    description: "Start the stuck run.",
    inputSchema: z.object({}),
    execute: async (_args, ctx) => ({ runId: await ctx.workflows.start(stuck, {}) }),
  });
  return runCase({
    agent: withTools(agent({ name: "Desk", workflows: { stuck } }), { start_stuck: startStuck }),
    mode: "stub",
    options,
    caseOptions: { stubReply: [{ tool: "start_stuck", args: {} }, "Started."] },
    net: suiteNetwork("stub", []),
    body: async ({ session }) => {
      await session.say("start it");
    },
  });
}

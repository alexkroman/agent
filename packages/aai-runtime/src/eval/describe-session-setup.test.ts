// Copyright 2026 the AAI authors. MIT license.
/**
 * What `describeEval` sets up AROUND a case's session: its client `location`
 * and `timeZone` (suite, case, and a case's `null`), a case's `beforeSession` (which runs
 * before `sessionContext` reads anything), and the suite's `settleRuns` (which
 * waits for every run, the ones `onSessionEnd` starts included, before the
 * engine closes).
 *
 * FORCED into stub mode at module scope, for `describe.test.ts`'s reason: the
 * mode is read at collection time. `settleRuns` is asserted from `afterAll`,
 * since it happens after the body returns: a run the harness settled has
 * finished its body by the time the suite closes, and one it abandoned has not.
 */

import {
  agent,
  sessionClientLocation,
  sessionClientTimeZone,
  tool,
  workflow,
} from "@alexkroman1/aai";
import { sleep } from "@alexkroman1/aai/internal";
import { withTools } from "@alexkroman1/aai/manifest";
import { afterAll, expect, vi } from "vitest";
import { z } from "zod";
import { describeEval } from "./describe.ts";
import { saidIn, toolResultIn } from "./events.ts";

vi.stubEnv("AAI_EVAL_STUB", "1");

// --- location and beforeSession ----------------------------------------------------

const whereAmI = tool({
  description: "Report where this session's client is.",
  inputSchema: z.object({}),
  execute: (_args, ctx) => ({ location: sessionClientLocation(ctx) ?? null }),
});

/** What `beforeSession` seeded, read by the agent when its session connects. */
let seeded = "";

const locator = withTools(
  agent({
    name: "Setup Suite",
    greeting: "Hello.",
    sessionContext: () => (seeded ? { greeting: `Hello, ${seeded}.` } : undefined),
  }),
  { where_am_i: whereAmI },
);

const ASK = { stubReply: [{ tool: "where_am_i", args: {} }, "Noted."] };

describeEval(
  locator,
  (test) => {
    test(
      "every case is at the suite's location",
      async ({ session }) => {
        const turn = await session.say("where am I?");
        expect(toolResultIn(turn.toolCalls, whereAmI)).toEqual({ location: "41.8789,-87.6359" });
      },
      ASK,
    );

    test(
      "a case's location replaces the suite's",
      async ({ session }) => {
        const turn = await session.say("where am I?");
        expect(toolResultIn(turn.toolCalls, whereAmI)).toEqual({
          location: "1600 Amphitheatre Pkwy, Mountain View, CA",
        });
      },
      { ...ASK, location: "1600 Amphitheatre Pkwy, Mountain View, CA" },
    );

    test(
      "a case's `null` is no location at all",
      async ({ session }) => {
        const turn = await session.say("where am I?");
        expect(toolResultIn(turn.toolCalls, whereAmI)).toEqual({ location: null });
      },
      { ...ASK, location: null },
    );

    test(
      "beforeSession runs before sessionContext reads anything",
      async ({ session }) => {
        // The greeting is decided at connect: only a seed written before it shows.
        expect(saidIn(session.events())).toContain("Hello, Robin.");
        seeded = "";
      },
      {
        beforeSession: () => {
          seeded = "Robin";
        },
      },
    );
  },
  { location: "41.8789,-87.6359" },
);

// --- timeZone ------------------------------------------------------------------------

/** An opening built from the zone at connect — what a case body's setter is too late for. */
const clock = agent({
  name: "Clock Suite",
  greeting: "Hello.",
  sessionContext: ({ sessionId }) => ({
    greeting: `Your zone is ${sessionClientTimeZone({ sessionId }) ?? "unknown"}.`,
  }),
});

describeEval(
  clock,
  (test) => {
    test("every case is in the suite's zone, from the opening on", async ({ session }) => {
      expect(session.said()).toEqual(["Your zone is America/Chicago."]);
    });

    test(
      "a case's zone replaces the suite's",
      async ({ session }) => {
        expect(session.said()).toEqual(["Your zone is Europe/Paris."]);
      },
      { timeZone: "Europe/Paris" },
    );

    test(
      "a case's `null` is no zone at all",
      async ({ session }) => {
        expect(session.said()).toEqual(["Your zone is unknown."]);
      },
      { timeZone: null },
    );
  },
  { timeZone: "America/Chicago" },
);

// --- settleRuns ----------------------------------------------------------------------

/** Every run whose body ran to the end — what a settled run has done. */
const finished: string[] = [];

const slow = workflow({
  description: "Take a moment, then finish",
  input: z.object({ job: z.string() }),
  run: async (input: { job: string }) => {
    // Long enough that the scripted turn has ended first, even on a busy runner.
    await sleep(500);
    finished.push(input.job);
    return { done: true };
  },
});

const startSlow = tool({
  description: "Start a slow run.",
  inputSchema: z.object({}),
  execute: async (_args, ctx) => ({ runId: await ctx.workflows.start(slow, { job: "tool" }) }),
});

const settler = withTools(
  agent({
    name: "Settle Suite",
    workflows: { slow },
    onSessionEnd: async ({ workflows }) => {
      await workflows.start(slow, { job: "session-end" });
    },
  }),
  { start_slow: startSlow },
);

afterAll(() => {
  // A throw rather than an `expect`: a hook is not a test.
  for (const job of ["tool", "session-end"]) {
    if (!finished.includes(job)) {
      throw new Error(
        `settleRuns did not wait for the ${job} run; finished: ${finished.join(", ")}`,
      );
    }
  }
});

describeEval(
  settler,
  (test) => {
    test(
      "a case that never settles its runs leaves none running",
      async ({ session }) => {
        await session.say("start it");
        // Still running when the body returns: what settles it is the harness.
        expect(finished).not.toContain("tool");
      },
      { stubReply: [{ tool: "start_slow", args: {} }, "Started."] },
    );
  },
  { settleRuns: true },
);

// Copyright 2026 the AAI authors. MIT license.
/**
 * What a SCRIPTED `describeEval` does with a tool's outbound request when the
 * suite declared no network: refuse it, log it on `ctx.network`, and never let
 * it reach the real host — including a request made through
 * `@alexkroman1/aai/tools`' `fetchJson`, which dials undici directly rather
 * than the global `fetch` and so slipped past every fake until the harness
 * published its router as the builtins' fetch too.
 *
 * FORCED into stub mode at module scope, where `describeEval` reads it.
 */

import { agent, tool } from "@alexkroman1/aai";
import { withTools } from "@alexkroman1/aai/manifest";
import { fetchJson } from "@alexkroman1/aai/tools";
import { isToolFailure } from "@alexkroman1/aai/utils";
import { expect, vi } from "vitest";
import { z } from "zod";
import { describeEval } from "./describe.ts";
import { toolResultIn } from "./events.ts";
import { evalNetwork } from "./network.ts";

vi.stubEnv("AAI_EVAL_STUB", "1");

/** A custom tool on the SDK's REST call, the way the templates write one. */
const forecast = tool({
  description: "Current temperature.",
  inputSchema: z.object({}),
  execute: async (_args, ctx) => {
    const body = await fetchJson<{ tempF: number }>("https://wttr.example/denver", {
      signal: ctx.signal,
    });
    return isToolFailure(body) ? body : { tempF: body.tempF };
  },
});

/** A custom tool on the bare global `fetch`. */
const ping = tool({
  description: "Ping the status page.",
  inputSchema: z.object({}),
  execute: async () => {
    try {
      return { status: (await fetch("https://status.example/")).status };
    } catch (err) {
      return { error: String(err) };
    }
  },
});

const desk = withTools(agent({ name: "Default Net Desk" }), { forecast, ping });

describeEval(desk, (test) => {
  test(
    "a scripted run that declared no network refuses every request, fetchJson's included",
    async ({ session, network }) => {
      const turn = await session.say("Weather, and is the status page up?");

      // The harness's default: a network, empty, so nothing is routed.
      expect(network).toBeDefined();
      expect(network?.refused().map((r) => r.host)).toEqual(["wttr.example", "status.example"]);
      // Each refusal names the tool whose body reached for the host.
      expect(network?.refused().map((r) => r.tool)).toEqual(["forecast", "ping"]);
      // Each tool saw the failure a refused host is, not a real answer.
      expect(toolResultIn(turn.toolCalls, forecast)).toMatchObject({ error: expect.any(String) });
      expect(toolResultIn(turn.toolCalls, ping)).toMatchObject({
        error: expect.stringContaining("eval network: refused"),
      });
    },
    {
      stubReply: [{ tool: "forecast", args: {} }, { tool: "ping", args: {} }, "Done."],
    },
  );

  test(
    "a case's own network routes a tool's fetchJson",
    async ({ session, network }) => {
      const turn = await session.say("Weather?");

      expect(toolResultIn(turn.toolCalls, forecast)).toEqual({ tempF: 54 });
      expect(network?.calls("wttr.example")).toHaveLength(1);
      network?.expectNothingRefused();
    },
    {
      stubReply: [{ tool: "forecast", args: {} }, "It's 54."],
      network: () => evalNetwork({ routes: { "wttr.example": () => ({ tempF: 54 }) } }),
    },
  );
});

describeEval(
  withTools(agent({ name: "Real Net Desk" }), { ping }),
  (test) => {
    test(
      'network: "real" is the written-down escape hatch: no fake, no ctx.network',
      async ({ network }) => {
        expect(network).toBeUndefined();
      },
      { stubReply: "Nothing to do." },
    );
  },
  { network: "real" },
);

// Copyright 2026 the AAI authors. MIT license.
/**
 * Type-level contract for `describeEval`'s case context: `ctx.network` is
 * typed by the `network` the suite (or the case) passed, state included, and
 * `ctx.workflowClient` by its `workflows`.
 *
 * The runtime half — that the network a case is handed IS the one passed —
 * is `describe-network.test.ts`'s. What only the checker can see is the
 * friction this removed: a suite with a network still read
 * `EvalNetwork | undefined` and guarded every case with a throw, and a
 * route's shared state reached the case through a module-level `let`.
 */

import {
  agent,
  type BuiltinTool,
  type SessionEvent,
  sessionSlot,
  tool,
  withInstruction,
} from "@alexkroman1/aai";
import { createStubWorkflows } from "@alexkroman1/aai/testing";
import { builtinTool } from "@alexkroman1/aai/tools";
import type { WorkflowClient } from "@alexkroman1/aai/workflow-api";
import { expectTypeOf, test } from "vitest";
import { z } from "zod";
import { describeEval, type EvalCaseOptions, type EvalSteps, type EvalTest } from "./describe.ts";
import {
  customEventsIn,
  type EvalToolCall,
  lastStateIn,
  lastToolResultIn,
  statesIn,
  toolArgsIn,
  toolResultIn,
  toolResultsIn,
} from "./events.ts";
import { type EvalNetwork, evalNetwork } from "./network.ts";
import type { EvalTurn } from "./session.ts";
import { expectCalled, turnCalling } from "./turns.ts";

type Row = { status: string };
const def = agent({ name: "Types" });

/** A network whose routes share a calls table. */
const withCalls = () =>
  evalNetwork({
    state: () => ({ calls: new Map<string, Row>() }),
    routes: {
      "crm.example": (_request, _info, state) => {
        expectTypeOf(state.calls).toEqualTypeOf<Map<string, Row>>();
        return [...state.calls.values()];
      },
    },
  });

test("a suite given a network FACTORY hands every case that network's type, state included", () => {
  describeEval(
    def,
    (it) => {
      it("reads the calls table", async ({ network }) => {
        expectTypeOf(network).not.toBeNullable();
        expectTypeOf(network).toExtend<EvalNetwork<{ calls: Map<string, Row> }>>();
        expectTypeOf(network.state).toEqualTypeOf<{ calls: Map<string, Row> }>();
      });
    },
    { network: withCalls },
  );
});

test("a suite given an INSTANCE hands that instance's type", () => {
  describeEval(
    def,
    (it) => {
      it("reads the log", async ({ network }) => {
        expectTypeOf(network).not.toBeNullable();
        expectTypeOf(network.state).toEqualTypeOf<undefined>();
      });
    },
    { network: evalNetwork() },
  );
});

test("with no network anywhere, the context says it may be absent", () => {
  describeEval(def, (it) => {
    it("has none", async ({ network }) => {
      expectTypeOf(network).toEqualTypeOf<EvalNetwork | undefined>();
    });
  });
});

test("a case's own network is of the suite's type, so the context's type holds for it", () => {
  describeEval(
    def,
    (it) => {
      it(
        "uses its own",
        async ({ network }) => {
          expectTypeOf(network.state.calls).toEqualTypeOf<Map<string, Row>>();
        },
        { network: withCalls },
      );
    },
    { network: withCalls },
  );
  describeEval(def, (it) => {
    it(
      "in a suite with none, a case's network is the untyped one",
      async ({ network }) => {
        expectTypeOf(network).toEqualTypeOf<EvalNetwork | undefined>();
      },
      { network: evalNetwork() },
    );
  });
});

test("a route cannot read state the network was not given", () => {
  evalNetwork({
    routes: {
      "crm.example": (_request, _info, state) => {
        expectTypeOf(state).toEqualTypeOf<undefined>();
      },
    },
  });
});

test("a suite's workflows FACTORY types ctx.workflowClient, its attachments included", () => {
  const recording = () => Object.assign(createStubWorkflows(), { started: [] as string[] });
  describeEval(
    def,
    (it) => {
      it("reads the log", async ({ workflowClient, network }) => {
        expectTypeOf(workflowClient.started).toEqualTypeOf<string[]>();
        // The network is untouched by it: none was passed.
        expectTypeOf(network).toEqualTypeOf<EvalNetwork | undefined>();
      });
    },
    { workflows: recording },
  );
  describeEval(def, (it) => {
    it("has the engine's, or none", async ({ workflowClient }) => {
      expectTypeOf(workflowClient).toEqualTypeOf<WorkflowClient | undefined>();
    });
  });
});

test("ctx.steps is the case's scripted step fetch, or absent", () => {
  describeEval(def, (it) => {
    it("may have none", async ({ steps }) => {
      expectTypeOf(steps).toEqualTypeOf<EvalSteps | undefined>();
    });
  });
});

test("a reader handed the tool DEF answers the def's own types", () => {
  const placeOrder = tool({
    description: "Place the order",
    inputSchema: z.object({ item: z.string() }),
    execute: async ({ item }) => ({ id: "o1", item }),
  });
  const calls: readonly EvalToolCall[] = [];
  expectTypeOf(toolResultIn(calls, placeOrder)).toEqualTypeOf<{ id: string; item: string }>();
  expectTypeOf(toolArgsIn(calls, placeOrder)).toEqualTypeOf<readonly { item: string }[]>();
  // A tool's NAME is not a tool: the string form is a compile error…
  expectTypeOf<string>().not.toExtend<Parameters<typeof toolResultIn>[1]>();
  // …and a BUILTIN, which has no file to import, is reached as a def too.
  expectTypeOf(toolResultIn(calls, builtinTool("workflow_cancel"))).toBeUnknown();
  expectTypeOf<Parameters<typeof builtinTool>[0]>().toEqualTypeOf<BuiltinTool>();
  expectTypeOf<string>().not.toExtend<Parameters<typeof lastToolResultIn>[1]>();
  expectTypeOf<string>().not.toExtend<Parameters<typeof toolResultsIn>[1]>();
  expectTypeOf<string>().not.toExtend<Parameters<typeof toolArgsIn>[1]>();
  // The turn reader takes the same def, and a builtin's.
  const turns: readonly EvalTurn[] = [];
  expectTypeOf(turnCalling(turns, placeOrder)).toEqualTypeOf<EvalTurn>();
  expectTypeOf(turnCalling(turns, builtinTool("run_code"))).toEqualTypeOf<EvalTurn>();
  expectTypeOf<string>().not.toExtend<Parameters<typeof turnCalling>[1]>();
  // The claim takes defs too — each rest argument is a def, never a name.
  expectTypeOf(expectCalled(turns, placeOrder, builtinTool("run_code"))).toBeVoid();
  expectTypeOf<string>().not.toExtend<Parameters<typeof expectCalled>[1]>();
});

test("a result's `$instruction` is not readable off a def-typed reader — the wire never carries it", () => {
  const plan = tool({
    description: "Draft the plan",
    inputSchema: z.object({ goal: z.string() }),
    execute: async ({ goal }) => withInstruction({ steps: [goal] }, "Read it back."),
  });
  const calls: readonly EvalToolCall[] = [];
  // The runtime strips the key before the `tool.completed` frame is recorded,
  // so the type a spec reads is the result WITHOUT it.
  expectTypeOf(toolResultIn(calls, plan)).toEqualTypeOf<{ steps: string[] }>();
  expectTypeOf(lastToolResultIn(calls, plan)).toEqualTypeOf<{ steps: string[] }>();
  expectTypeOf(toolResultsIn(calls, plan)).toEqualTypeOf<readonly { steps: string[] }[]>();
  // A result that is no record — a tool answering a string — is itself.
  const greet = tool({ description: "Greet", execute: async () => "hello" });
  expectTypeOf(toolResultIn(calls, greet)).toEqualTypeOf<string>();
});

test("a state reader handed the PROJECTION answers the page's view", () => {
  const cart = sessionSlot("cart", () => ({ items: [] as string[] }), {
    view: (value) => ({ count: value.items.length }),
  });
  const events: readonly SessionEvent[] = [];
  expectTypeOf(lastStateIn(events, cart.projected)).toEqualTypeOf<{ count: number } | undefined>();
  expectTypeOf(statesIn(events, cart.projected)).toEqualTypeOf<readonly { count: number }[]>();
  // With no declared client events, a custom event's data stays unknown.
  expectTypeOf(customEventsIn(events, "wind_down")[0]?.data).toBeUnknown();
});

test("a wrapper can name a networked suite's case options", () => {
  type Calls = { calls: Map<string, Row> };
  type Network = ReturnType<typeof withCalls>;
  // What a suite-specific wrapper (live by default, per-case seeding) writes.
  const liveByDefault =
    (it: EvalTest<Network>) =>
    (
      name: string,
      body: Parameters<EvalTest<Network>>[1],
      options: EvalCaseOptions<Calls> = {},
    ): void =>
      it(name, body, { live: true, ...options });
  expectTypeOf<Parameters<EvalTest<Network>>[2]>().toEqualTypeOf<
    EvalCaseOptions<Calls> | undefined
  >();
  describeEval(
    def,
    (it) => {
      liveByDefault(it)("seeds its own calls", async () => undefined, {
        network: withCalls,
        beforeSession: ({ network }) => {
          expectTypeOf(network).toEqualTypeOf<EvalNetwork<Calls> | undefined>();
        },
      });
    },
    { network: withCalls },
  );
  // A suite with no network still takes the default, any network.
  expectTypeOf<Parameters<EvalTest>[2]>().toEqualTypeOf<EvalCaseOptions | undefined>();
});

// Copyright 2026 the AAI authors. MIT license.

import { agent, type SessionEvent, sessionSlot, tool } from "@alexkroman1/aai";
import type { StandardSchemaV1 } from "@alexkroman1/aai/host-internal";
import { withTools } from "@alexkroman1/aai/manifest";
import { deployedAgent } from "@alexkroman1/aai/testing";
import { isRecord, omitUndefined } from "@alexkroman1/aai/utils";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  builtinToolArgsIn,
  customEventsIn,
  describeToolCalls,
  type EvalToolCall,
  lastStateIn,
  lastToolResultIn,
  saidIn,
  statesIn,
  TURN_ENDS,
  toolArgsIn,
  toolCallsInEvents,
  toolNames,
  toolResultIn,
  toolResultsIn,
} from "./events.ts";

/**
 * The defs the readers below are handed. A reader takes a DEF and matches the
 * wire by the name it was lowered under, so the fixtures are lowered once here
 * — `withTools` records the pairing, as `virtual:aai/agent` does — and the
 * events are hand-built against those names.
 */
const lookUp = tool({
  description: "Look an order up",
  inputSchema: z.object({ id: z.string() }),
  execute: () => ({ status: "shipped" }),
});
const cancel = tool({ description: "Cancel", execute: () => "done" });
const runCode = tool({
  description: "Run code",
  inputSchema: z.object({ code: z.string() }),
  execute: () => "",
});
const webSearch = tool({ description: "Search", execute: () => [] });
const visitWebpage = tool({ description: "Visit", execute: () => "" });
const go = tool({ description: "Go", execute: () => ({ runId: "r1" }) });
const gameStateScore = tool({
  description: "Score",
  inputSchema: z.object({ value: z.number() }),
  execute: ({ value }) => ({ score: value }),
});
const gameStateGet = tool({ description: "Get", execute: () => ({ score: 0 }) });
withTools(agent({ name: "Reader Fixtures" }), {
  look_up: lookUp,
  cancel,
  run_code: runCode,
  web_search: webSearch,
  visit_webpage: visitWebpage,
  go,
  game_state_score: gameStateScore,
  game_state_get: gameStateGet,
});

/** Every event carries one; nothing here reads it, so one value serves all. */
const meta = { id: "e1", at: 0 };

const called = (id: string, name: string, args: Record<string, unknown>): SessionEvent => ({
  type: "tool.called",
  meta,
  toolCallId: id,
  toolName: name,
  args,
});
const completed = (id: string, result: string): SessionEvent => ({
  type: "tool.completed",
  meta,
  toolCallId: id,
  result,
});
const saidByAgent = (text: string): SessionEvent => ({
  type: "agentTranscript.committed",
  meta,
  text,
});

describe("saidIn", () => {
  test("reads committed replies in order and ignores everything else", () => {
    expect(
      saidIn([
        saidByAgent("Hi there."),
        { type: "agentTranscript.updated", meta, text: "It sh" },
        saidByAgent("It shipped."),
      ]),
    ).toEqual(["Hi there.", "It shipped."]);
  });

  test("is empty for a run that said nothing", () => {
    expect(saidIn([])).toEqual([]);
  });
});

describe("toolCallsInEvents", () => {
  test("pairs each call with the result that answered it", () => {
    expect(
      toolCallsInEvents([
        called("c1", "look_up", { id: "W1" }),
        completed("c1", '"shipped"'),
        called("c2", "cancel", { id: "W1" }),
        completed("c2", '"done"'),
      ]),
    ).toEqual([
      { toolCallId: "c1", name: "look_up", args: { id: "W1" }, result: '"shipped"' },
      { toolCallId: "c2", name: "cancel", args: { id: "W1" }, result: '"done"' },
    ]);
  });

  test("reports a call that never completed rather than dropping it", () => {
    const calls = toolCallsInEvents([called("c1", "look_up", {})]);
    expect(calls).toHaveLength(1);
    // The key is ABSENT rather than undefined: "it called the tool and the tool
    // never returned" is a finding, and a `result` of undefined reads as one.
    expect(calls[0] && "result" in calls[0]).toBe(false);
  });
});

describe("TURN_ENDS", () => {
  test("is the two reply terminators, and nothing that merely looks like one", () => {
    expect([...TURN_ENDS].sort((a, b) => Number(a > b) - Number(a < b))).toEqual([
      "reply.cancelled",
      "reply.completed",
    ]);
    expect(TURN_ENDS.has("agentTranscript.committed")).toBe(false);
  });
});

const emitted = (event: string, data: unknown): SessionEvent => ({
  type: "custom.emitted",
  meta,
  event,
  data,
});
const pushed = (state: Record<string, unknown>): SessionEvent => ({
  type: "state.updated",
  meta,
  state,
});

/** A schema, spelled without zod: these readers take any Standard Schema. */
const cartSchema = {
  "~standard": {
    version: 1 as const,
    vendor: "spec",
    validate: (value: unknown) =>
      isRecord(value) && "items" in value
        ? { value: value as { items: number } }
        : { issues: [{ message: "not a cart", path: ["items"] }] },
  },
};

describe("customEventsIn", () => {
  test("reads what the agent named, and filters by name when asked", () => {
    const events = [emitted("wind_down", { at: 3 }), emitted("other", 1), emitted("wind_down", {})];
    expect(customEventsIn(events)).toHaveLength(3);
    expect(customEventsIn(events, "wind_down")).toEqual([
      { event: "wind_down", data: { at: 3 } },
      { event: "wind_down", data: {} },
    ]);
    expect(customEventsIn(events, "never")).toEqual([]);
  });
});

describe("lastStateIn", () => {
  test("answers the LAST frame, which is what the page is showing", () => {
    expect(lastStateIn([pushed({ cart: { items: 1 } }), pushed({ cart: { items: 2 } })])).toEqual({
      cart: { items: 2 },
    });
  });

  test("names a SLOT and answers its value, as the page selects it", () => {
    const events = [pushed({ cart: { items: 2 }, prefs: { units: "metric" } })];
    expect(lastStateIn(events, "cart")).toEqual({ items: 2 });
    expect(lastStateIn(events, "absent")).toBeUndefined();
  });

  test("is undefined when nothing was pushed", () => {
    expect(lastStateIn([saidByAgent("hi")])).toBeUndefined();
    expect(lastStateIn([saidByAgent("hi")], "cart")).toBeUndefined();
  });

  test("validates the slot through a schema, so a changed projection FAILS by name", () => {
    expect(lastStateIn([pushed({ cart: { items: 2 } })], "cart", cartSchema)).toEqual({ items: 2 });
    // The regression an eval exists to catch: the projection changed shape and a
    // cast would have sailed straight past it.
    expect(() => lastStateIn([pushed({ cart: { nope: true } })], "cart", cartSchema)).toThrow(
      /items: not a cart/,
    );
  });
});

describe("toolResultIn", () => {
  const calls = toolCallsInEvents([
    called("c1", "look_up", { id: "W1" }),
    completed("c1", '{"status":"shipped"}'),
  ]);

  test("parses the result the model was handed, typed by the def", () => {
    const result = toolResultIn(calls, lookUp);
    expect(result).toEqual({ status: "shipped" });
    // `status` is a string by the def's own type — no cast, no schema.
    expect(result.status.toUpperCase()).toBe("SHIPPED");
  });

  test("a PLAIN TEXT result comes back as text, not a SyntaxError", () => {
    // `run_code` prints whatever the snippet printed, so "Saturday" and
    // "3.106855" are ordinary results. An unguarded `JSON.parse` turned the
    // first into `SyntaxError: Unexpected token 'S'` thrown from inside the
    // reader, naming neither the tool nor the case — and it failed a real
    // template eval whose assertion was `toolResultsIn(...).join("\n")`.
    const text = toolCallsInEvents([called("c1", "run_code", {}), completed("c1", "Saturday")]);
    expect(toolResultIn(text, runCode)).toBe("Saturday");
  });

  test("THROWS naming what ran instead — a miss must not read as undefined", () => {
    expect(() => toolResultIn(calls, cancel)).toThrow(/no call to "cancel".*look_up/s);
    expect(() => toolResultIn([], cancel)).toThrow(/no tools/);
  });

  test("refuses to guess between two calls to the same tool", () => {
    const twice = toolCallsInEvents([
      called("c1", "look_up", {}),
      completed("c1", "1"),
      called("c2", "look_up", {}),
      completed("c2", "2"),
    ]);
    expect(() => toolResultIn(twice, lookUp)).toThrow(/2 calls/);
  });

  test("reports a call that never completed as exactly that", () => {
    expect(() => toolResultIn(toolCallsInEvents([called("c9", "look_up", {})]), lookUp)).toThrow(
      /never completed/,
    );
  });
});

/** One `EvalToolCall`, the shape `toolCallsInEvents` hands the plural readers. */
const call = (name: string, args: Record<string, unknown>, result?: string): EvalToolCall => ({
  toolCallId: `c-${name}-${result ?? "pending"}`,
  name,
  args,
  ...omitUndefined({ result }),
});

const RUN_CODE = [
  call("run_code", { code: "console.log(1)" }, '"1"'),
  call("think", { note: "hm" }, '"ok"'),
  call("run_code", { code: "console.log(2)" }, '"2"'),
];

describe("toolArgsIn", () => {
  test("reads every call to one tool's arguments, in call order, typed by the def", () => {
    expect(toolArgsIn(RUN_CODE, runCode)).toEqual([
      { code: "console.log(1)" },
      { code: "console.log(2)" },
    ]);
    expect(toolArgsIn(RUN_CODE, runCode).map((args) => args.code.length)).toEqual([14, 14]);
  });

  test("a tool nothing called answers [] — the claim the plural form makes", () => {
    expect(toolArgsIn(RUN_CODE, webSearch)).toEqual([]);
  });

  test("an incomplete call still has arguments, which is what was asked", () => {
    expect(toolArgsIn([call("run_code", { code: "x" })], runCode)).toEqual([{ code: "x" }]);
  });
});

describe("builtinToolArgsIn", () => {
  // The builtin readers' own path (`run-code.ts`): a builtin has no def a case
  // could import, so its reader names it and proves the shape with a schema.
  const Code = z.object({ code: z.string() });

  test("parses by name through the schema, so a renamed argument fails naming the field", () => {
    expect(builtinToolArgsIn(RUN_CODE, "run_code", Code).map((a) => a.code)).toEqual([
      "console.log(1)",
      "console.log(2)",
    ]);
    // The failure the `String(args.code ?? "")` spelling turned into "".
    expect(() => builtinToolArgsIn([call("run_code", { source: "x" })], "run_code", Code)).toThrow(
      /"run_code" call 0's args does not match the schema/,
    );
  });

  test("an async schema is refused rather than silently passing", () => {
    // A schema whose `validate` is async is the trap a hand-rolled reader falls
    // into: the promise has no `.issues`, so it passes every case.
    const asyncSchema: StandardSchemaV1<unknown, unknown> = {
      "~standard": {
        version: 1,
        vendor: "spec",
        validate: () => Promise.resolve({ value: {} }),
      },
    };
    expect(() => builtinToolArgsIn(RUN_CODE, "run_code", asyncSchema)).toThrow(
      /synchronous schema/,
    );
  });
});

describe("toolResultsIn", () => {
  test("parses every result, in call order", () => {
    expect(toolResultsIn(RUN_CODE, runCode)).toEqual(["1", "2"]);
  });

  test("a tool nothing called answers []", () => {
    expect(toolResultsIn(RUN_CODE, visitWebpage)).toEqual([]);
  });

  test('an incomplete call THROWS naming its position, never reads as ""', () => {
    // The finding the three hand-rolled `.map((c) => c.result ?? "")` copies
    // dropped: "it called the tool and the tool never returned".
    expect(() =>
      toolResultsIn([RUN_CODE[0] as EvalToolCall, call("run_code", { code: "y" })], runCode),
    ).toThrow(/the 2nd call to "run_code" never completed/);
  });

  test("is typed by the def, so a field is read with no cast", () => {
    expect(toolResultsIn([call("go", {}, '{"runId":"r1"}')], go).map((one) => one.runId)).toEqual([
      "r1",
    ]);
  });
});

describe("statesIn", () => {
  const pushed = (state: Record<string, unknown>): SessionEvent => ({
    type: "state.updated",
    meta,
    state,
  });

  test("reads every frame in stream order, and lastStateIn's answer is the last", () => {
    const events = [pushed({ c: { n: 1 } }), saidByAgent("hi"), pushed({ c: { n: 2 } })];
    expect(statesIn(events)).toEqual([{ c: { n: 1 } }, { c: { n: 2 } }]);
    expect(statesIn(events, "c")).toEqual([{ n: 1 }, { n: 2 }]);
    expect(statesIn(events).at(-1)).toEqual(lastStateIn(events));
  });

  test("is empty for a session that pushed nothing", () => {
    expect(statesIn([saidByAgent("hi")])).toEqual([]);
  });

  test("with a schema every slot value is parsed, and a drifted one fails by position", () => {
    const View = z.object({ placed: z.boolean() });
    const events = [pushed({ order: { placed: false } }), pushed({ order: { placed: true } })];
    expect(statesIn(events, "order", View)).toEqual([{ placed: false }, { placed: true }]);
    expect(() =>
      statesIn(
        [pushed({ order: { placed: false } }), pushed({ order: { done: true } })],
        "order",
        View,
      ),
    ).toThrow(/state frame 1's "order" does not match the schema/);
  });
});

describe("toolNames", () => {
  test("reads the names in call order — the strongest claim about tool ORDER", () => {
    expect(toolNames(RUN_CODE)).toEqual(["run_code", "think", "run_code"]);
  });

  test("is empty for a turn that called nothing", () => {
    expect(toolNames([])).toEqual([]);
  });
});

describe("describeToolCalls", () => {
  test("names every call, in order, for a failure message", () => {
    expect(describeToolCalls(RUN_CODE)).toBe("called run_code, think, run_code");
  });

  test('an empty list reads as "called no tools", never as an empty bracket', () => {
    // The case the message exists for — the agent answered with a question
    // instead of acting — and `tools called: []` reads like a truncated message.
    expect(describeToolCalls([])).toBe("called no tools");
  });
});

describe("lastToolResultIn", () => {
  const twice = toolCallsInEvents([
    called("c1", "game_state_score", { value: 10 }),
    completed("c1", '{"score":10}'),
    called("c2", "game_state_score", { value: 20 }),
    completed("c2", '{"score":30}'),
  ]);

  test("answers the LAST call where toolResultIn refuses the scope outright", () => {
    // Across turns a repeated call is ordinary, and the settled answer is the
    // one the caller was told.
    expect(lastToolResultIn(twice, gameStateScore)).toEqual({ score: 30 });
    expect(() => toolResultIn(twice, gameStateScore)).toThrow(/2 calls to/);
  });

  test("a single call reads identically to toolResultIn", () => {
    const once = toolCallsInEvents([
      called("c1", "look_up", { id: "W1" }),
      completed("c1", '{"status":"shipped"}'),
    ]);
    expect(lastToolResultIn(once, lookUp)).toEqual(toolResultIn(once, lookUp));
  });

  test("is typed by the def like its sibling", () => {
    expect(lastToolResultIn(twice, gameStateScore).score + 1).toBe(31);
  });

  test("a miss names what WAS called, so an empty scope reads as one", () => {
    expect(() => lastToolResultIn(twice, gameStateGet)).toThrow(
      /no call to "game_state_get"; this scope called: game_state_score, game_state_score/,
    );
    expect(() => lastToolResultIn([], gameStateGet)).toThrow(/this scope called: no tools/);
  });
});

describe("the readers handed a tool DEF", () => {
  const placeOrder = tool({
    description: "Place the order",
    inputSchema: z.object({ item: z.string() }),
    execute: ({ item }) => ({ id: "o1", item }),
  });
  // Lowering is what pairs the def with its name, as `virtual:aai/agent` does.
  deployedAgent(agent({ name: "Shop" }), {
    tools: { "./tools/place_order.ts": { default: placeOrder } },
  });
  const calls = toolCallsInEvents([
    called("c1", "place_order", { item: "pizza" }),
    completed("c1", '{"id":"o1","item":"pizza"}'),
    called("c2", "place_order", { item: "salad" }),
    completed("c2", '{"id":"o2","item":"salad"}'),
  ]);

  test("resolve the wire name off the def and answer the result typed", () => {
    const last = lastToolResultIn(calls, placeOrder);
    // `item` is a string by the def's own type — no cast, no schema.
    expect(last.item.toUpperCase()).toBe("SALAD");
    expect(toolResultsIn(calls, placeOrder).map((one) => one.id)).toEqual(["o1", "o2"]);
    expect(toolArgsIn(calls, placeOrder).map((args) => args.item)).toEqual(["pizza", "salad"]);
    expect(toolResultIn(calls.slice(0, 1), placeOrder)).toEqual({ id: "o1", item: "pizza" });
  });

  test("keep the singular's refusals: two calls for the singular, none for a miss", () => {
    expect(() => toolResultIn(calls, placeOrder)).toThrow('2 calls to "place_order"');
    expect(() => lastToolResultIn([], placeOrder)).toThrow('no call to "place_order"');
  });

  test("a def no deployed agent registered throws naming the remedy", () => {
    const inline = tool({ description: "Inline", execute: () => "x" });
    expect(() => toolResultIn(calls, inline)).toThrow(/import it as `virtual:aai\/agent`/);
  });
});

describe("the state readers handed a PROJECTION", () => {
  const cart = sessionSlot("cart", () => ({ items: [] as string[], total: 0 }), {
    view: (value) => ({ count: value.items.length }),
  });
  const count = sessionSlot("count", () => 0, { view: (n) => n });
  const frame = (state: Record<string, unknown>): SessionEvent => ({
    type: "state.updated",
    meta,
    state,
  });

  test("read the slot's own key and answer the page's view, typed", () => {
    const events = [frame({ cart: { count: 1 } }), frame({ cart: { count: 2 } })];
    const last = lastStateIn(events, cart.projected);
    expect(last?.count).toBe(2);
    expect(statesIn(events, cart.projected).map((one) => one.count)).toEqual([1, 2]);
    expect(lastStateIn([], cart.projected)).toBeUndefined();
  });

  test("a frame whose keys drifted from the view fails BY FIELD NAME", () => {
    expect(() => lastStateIn([frame({ cart: { count: 1, extra: true } })], cart.projected)).toThrow(
      'the last state frame\'s "cart" does not match the projection: unexpected extra',
    );
    expect(() => statesIn([frame({ cart: { items: [] } })], cart.projected)).toThrow(
      'state frame 0\'s "cart" does not match the projection: missing count; unexpected items',
    );
  });

  test("a projection to a primitive is checked by type", () => {
    expect(lastStateIn([frame({ count: 3 })], count.projected)).toBe(3);
    expect(() => lastStateIn([frame({ count: "3" })], count.projected)).toThrow(
      "is a string, and the projection renders a number",
    );
    expect(() => lastStateIn([frame({ cart: "nope" })], cart.projected)).toThrow(
      "is a string, and the projection renders an object with keys count",
    );
  });
});

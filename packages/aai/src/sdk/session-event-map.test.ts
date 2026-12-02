// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, expectTypeOf, test } from "vitest";
import type { z } from "zod";
import { SESSION_EVENT_TYPES, SESSION_EVENT_UNION } from "./protocol-events.ts";
import {
  SESSION_SOURCED_EVENT_TYPES,
  type SessionEvent,
  type SessionEventBody,
  type SessionEventMap,
  type SessionEventType,
} from "./session-event-map.ts";

describe("SessionEventMap", () => {
  test("is keyed by exactly the schema's event names", () => {
    const fromSchema = SESSION_EVENT_UNION.options
      .map((o) => o.shape.type.value)
      .sort((a, b) => Number(a > b) - Number(a < b));
    expect([...SESSION_EVENT_TYPES].sort((a, b) => Number(a > b) - Number(a < b))).toEqual(
      fromSchema,
    );
    expectTypeOf<SessionEventType>().toEqualTypeOf<
      (typeof SESSION_EVENT_UNION.options)[number]["shape"]["type"]["value"]
    >();
  });

  test("what the schema parses is a SessionEvent — the hand-declared map cannot drift from it", () => {
    expectTypeOf<z.infer<typeof SESSION_EVENT_UNION>>().toExtend<SessionEvent>();
  });

  test("a lookup is the member, and a bare SessionEvent the whole union", () => {
    expectTypeOf<SessionEvent<"tool.called">>().toEqualTypeOf<SessionEventMap["tool.called"]>();
    expectTypeOf<SessionEvent<"tool.called">["toolName"]>().toEqualTypeOf<string>();
    expectTypeOf<SessionEvent>().toEqualTypeOf<SessionEventMap[SessionEventType]>();
  });

  test("a body distributes, keeping each member's own type and dropping meta", () => {
    expectTypeOf<SessionEventBody<"reply.completed" | "speech.started">>().toEqualTypeOf<
      { type: "reply.completed" } | { type: "speech.started" }
    >();
    expectTypeOf<SessionEventBody>().not.toHaveProperty("meta");
  });
});

describe("SESSION_SOURCED_EVENT_TYPES", () => {
  test("names only real events, each once", () => {
    for (const type of SESSION_SOURCED_EVENT_TYPES)
      expect(SESSION_EVENT_TYPES.has(type)).toBe(true);
    expect(new Set(SESSION_SOURCED_EVENT_TYPES).size).toBe(SESSION_SOURCED_EVENT_TYPES.length);
  });
});

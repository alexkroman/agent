// Copyright 2025 the AAI authors. MIT license.
/**
 * Wire format snapshot tests for the WebSocket protocol.
 *
 * These ensure that changes to Zod schemas in protocol.ts don't
 * accidentally alter the wire format. If a snapshot breaks, it
 * signals a potentially breaking protocol change.
 */
import { describe, expect, test } from "vitest";
import { MAX_TOOL_RESULT_CHARS, TOOL_EXECUTION_TIMEOUT_MS } from "./constants.ts";
import type { SessionCommand } from "./protocol.ts";
import { EVENT_ID_PREFIX, SessionCommandSchema } from "./protocol.ts";
import { SESSION_EVENT_UNION, SessionEventSchema } from "./protocol-events.ts";
import {
  type InboxClientFrame,
  InboxClientFrameSchema,
  type InboxServerFrame,
  InboxServerFrameSchema,
} from "./protocol-inbox.ts";
import type { SessionEvent, SessionEventBody } from "./session-event-map.ts";

/**
 * The envelope every event carries on the wire, so the cases below stay about
 * the SHAPE they are testing. A fixed id and time, because nothing here asserts
 * on either — {@link envelopeCases} is where the envelope itself is checked.
 */
const META = { id: `${EVENT_ID_PREFIX}01ARZ3NDEKTSV4RRFFQ69G5FAV`, at: 1_700_000_000_000 };

/** Stamp a body, so a case reads as the event an emitter writes. */
function stamped(body: SessionEventBody): SessionEvent {
  return { ...body, meta: META };
}

describe("protocol constants", () => {
  // The one wire constant `compat-fixtures/` does not carry. Both sample rates
  // and the error-code list used to be pinned here too, and `protocol-compat.
  // test.ts` pins them against the fixture — better, and in the error codes' case
  // in the OPPOSITE DIRECTION: the fixture asserts the current options are a
  // SUPERSET of the recorded list, which is the safe claim (adding a code is
  // harmless, removing one breaks a deployed client), where the inline snapshot
  // asserted exact equality. That fired on the safe change and yielded to the
  // dangerous one the moment anybody ran `-u`.
  test("timeout constants", () => {
    expect(TOOL_EXECUTION_TIMEOUT_MS).toMatchInlineSnapshot("30000");
  });
});

describe("server→client event wire format", () => {
  // The LABEL is the type now, so it is derived rather than restated. The old
  // list carried both and they had already drifted apart from each other.
  const valid: SessionEventBody[] = [
    { type: "speech.started" },
    { type: "speech.stopped" },
    { type: "userTranscript.updated", text: "hel", eotConfidence: 0.42 },
    { type: "userTranscript.committed", text: "hello" },
    { type: "agentTranscript.updated", text: "resp" },
    { type: "agentTranscript.committed", text: "response" },
    { type: "tool.called", toolCallId: "tc1", toolName: "web_search", args: { query: "weather" } },
    { type: "tool.completed", toolCallId: "tc1", result: "72F" },
    { type: "reply.completed" },
    { type: "reply.cancelled" },
    { type: "session.reset" },
    { type: "session.timedOut" },
    { type: "session.stopped", reason: "hangup" },
    {
      type: "session.configured",
      audioFormat: "pcm16",
      sampleRate: 16_000,
      ttsSampleRate: 24_000,
      sessionId: "sess_1",
    },
    { type: "audio.completed" },
    { type: "error.reported", code: "stt", message: "Speech recognition failed", fatal: true },
    { type: "custom.emitted", event: "game_state", data: { hp: 10 } },
    { type: "state.updated", state: { items: [] } },
    {
      type: "usage.updated",
      inputTokens: 1200,
      outputTokens: 340,
      totalTokens: 1540,
      steps: 3,
    },
    { type: "guardrail.blocked", direction: "output", replacement: "I can't help with that." },
    { type: "userTurn.exceeded", limit: "words", words: 60, durationMs: 14_200 },
    {
      type: "provider.failedOver",
      stage: "stt",
      from: "assemblyai",
      to: "deepgram",
      reason: "401",
    },
    {
      type: "metrics.collected",
      interrupted: false,
      latencyMs: 910,
      stt: { endpointingMs: 320 },
      llm: { ttftMs: 480, durationMs: 1300, steps: 1, inputTokens: 900, outputTokens: 30 },
      tts: { ttfbMs: 66, characters: 84 },
    },
    {
      type: "history.restored",
      messages: [
        { role: "user", content: "two large pepperoni" },
        { role: "assistant", content: "Got it." },
      ],
      // Anchored to the user turn it followed, settled with its result — the
      // JOIN of `tool.called` and `tool.completed` a restore sends.
      toolCalls: [
        {
          callId: "c1",
          name: "place_order",
          args: { size: "large" },
          status: "done",
          result: '{"ok":true}',
          afterMessageIndex: 0,
        },
      ],
    },
  ];

  test.each(valid.map((body) => [body.type, body] as const))(
    "%s parses successfully",
    (_type, body) => {
      expect(SessionEventSchema.safeParse(stamped(body)).success).toBe(true);
    },
  );

  test("every event name is covered above", () => {
    // The list is hand-written, so nothing otherwise notices a new event going
    // unpinned — and a new event is exactly when the wire format is changing.
    expect(new Set(valid.map((body) => body.type))).toEqual(
      new Set(SESSION_EVENT_UNION.options.map((option) => option.shape.type.value)),
    );
  });

  test("rejects unknown event type", () => {
    expect(SessionEventSchema.safeParse({ type: "bogus", meta: META }).success).toBe(false);
  });

  test("requires the envelope", () => {
    // The one thing the old protocol had no equivalent of, so it is pinned
    // rather than assumed: an event with no `meta` is not a session event, and a
    // reader that tolerated one could not key on `meta.id` at all.
    expect(SessionEventSchema.safeParse({ type: "speech.started" }).success).toBe(false);
    expect(
      SessionEventSchema.safeParse({ type: "speech.started", meta: { at: META.at } }).success,
    ).toBe(false);
  });

  test("rejects an id that does not name its own kind", () => {
    expect(
      SessionEventSchema.safeParse({
        type: "speech.started",
        meta: { id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", at: META.at },
      }).success,
    ).toBe(false);
  });

  test("rejects invalid error code", () => {
    expect(
      SessionEventSchema.safeParse({
        type: "error.reported",
        meta: META,
        code: "invalid_code",
        message: "x",
      }).success,
    ).toBe(false);
  });

  test("rejects custom.emitted with empty event name", () => {
    expect(
      SessionEventSchema.safeParse({ type: "custom.emitted", meta: META, event: "", data: null })
        .success,
    ).toBe(false);
  });

  test("tool.completed carries toolName, outcome and truncated, and an older one without them still parses", () => {
    const full = {
      type: "tool.completed",
      meta: META,
      toolCallId: "tc1",
      toolName: "web_search",
      result: '{"error":"Not here.","reason":"dialog"}',
      outcome: "refused",
      truncated: true,
    };
    expect(SessionEventSchema.parse(full)).toEqual(full);
    // An older runtime's frame (a resumed log, an older server) omits all three.
    expect(
      SessionEventSchema.safeParse({
        type: "tool.completed",
        meta: META,
        toolCallId: "tc1",
        result: "72F",
      }).success,
    ).toBe(true);
    // The outcome set is open, so a newer one does not drop the frame.
    expect(SessionEventSchema.safeParse({ ...full, outcome: "deferred" }).success).toBe(true);
    expect(SessionEventSchema.safeParse({ ...full, truncated: false }).success).toBe(false);
  });

  test("rejects tool.completed with oversized result", () => {
    expect(
      SessionEventSchema.safeParse({
        type: "tool.completed",
        meta: META,
        toolCallId: "tc1",
        result: "x".repeat(MAX_TOOL_RESULT_CHARS + 1),
      }).success,
    ).toBe(false);
  });
});

describe("client→server command wire format", () => {
  const valid: SessionCommand[] = [
    { type: "audio_ready" },
    { type: "cancel" },
    { type: "reset" },
    { type: "user_text", text: "what's the weather" },
    { type: "playback_progress", bufferedMs: 1200 },
    { type: "tool_result", toolCallId: "tc1", result: "ok" },
  ];

  test.each(valid.map((msg) => [msg.type, msg] as const))(
    "%s parses successfully",
    (_type, msg) => {
      expect(SessionCommandSchema.safeParse(msg).success).toBe(true);
    },
  );

  test("rejects unknown message type", () => {
    expect(SessionCommandSchema.safeParse({ type: "bogus" }).success).toBe(false);
  });

  test("there is no `history` command", () => {
    // Deleted with the client-side replay it existed for: a reconnecting client
    // used to push its own `messages` back, which made it the authority on what
    // the agent remembered. The server restores from its retained event stream
    // now, so accepting this frame would be a second mechanism doing the same
    // job — with the client's the one that actually ran.
    expect(
      SessionCommandSchema.safeParse({
        type: "history",
        messages: [{ role: "user", content: "Hello" }],
      }).success,
    ).toBe(false);
  });

  test("commands and events do not share a namespace", () => {
    // The split is the point of two unions: a command is a REQUEST and an event
    // is a FACT, and one union with one shape let `cancel` sit beside
    // `reply.completed` with nothing but the name to tell them apart.
    const commands: string[] = SessionCommandSchema.options.map((o) => o.shape.type.value);
    const events: string[] = SESSION_EVENT_UNION.options.map((o) => o.shape.type.value);
    expect(commands.filter((type) => events.includes(type))).toEqual([]);
  });
});

describe("WS /inbox frame wire format", () => {
  const server: InboxServerFrame[] = [
    { type: "notice", id: "run-1", event: "reminder", bytes: 0 },
    { type: "notice", id: "run-1", event: "reminder", data: { text: "call" }, bytes: 4096 },
    {
      type: "session_event",
      sessionId: "s-1",
      event: stamped({ type: "userTranscript.committed", text: "hi" }),
    },
    { type: "session_ended", sessionId: "s-1" },
  ];
  const client: InboxClientFrame[] = [
    { type: "ack", id: "run-1" },
    { type: "busy", id: "run-1" },
  ];

  test.each(server.map((msg) => [msg.type, msg] as const))(
    "server %s parses unchanged",
    (_type, msg) => {
      expect(InboxServerFrameSchema.parse(msg)).toEqual(msg);
    },
  );

  test.each(client.map((msg) => [msg.type, msg] as const))(
    "client %s parses unchanged",
    (_type, msg) => {
      expect(InboxClientFrameSchema.parse(msg)).toEqual(msg);
    },
  );

  test("a notice header needs an id and a whole, non-negative byte count", () => {
    for (const bad of [
      { type: "notice", id: "", event: "e", bytes: 0 },
      { type: "notice", id: "a", event: "e", bytes: -2 },
      { type: "notice", id: "a", event: "e", bytes: 1.5 },
      { type: "notice", id: "a", bytes: 0 },
    ]) {
      expect(InboxServerFrameSchema.safeParse(bad).success).toBe(false);
    }
  });

  test("the frame vocabularies", () => {
    expect(InboxServerFrameSchema.options.map((o) => o.shape.type.value)).toMatchInlineSnapshot(`
      [
        "notice",
        "session_event",
        "session_ended",
      ]
    `);
    expect(InboxClientFrameSchema.options.map((o) => o.shape.type.value)).toMatchInlineSnapshot(`
      [
        "ack",
        "busy",
      ]
    `);
  });
});

describe("the handshake and the turn boundary are ordinary events", () => {
  // Both used to be declared outside the event vocabulary — `config` and
  // `audio_done` on a second union — which is exactly what made them the two
  // frames no event stream could contain.
  test("session.configured carries the audio negotiation and the session id", () => {
    const event = stamped({
      type: "session.configured",
      audioFormat: "pcm16",
      sampleRate: 16_000,
      ttsSampleRate: 24_000,
      sessionId: "s-1",
    });
    expect(SessionEventSchema.safeParse(event).success).toBe(true);
  });

  test("audio.completed is an event, not a sink method", () => {
    expect(SessionEventSchema.safeParse(stamped({ type: "audio.completed" })).success).toBe(true);
  });
});

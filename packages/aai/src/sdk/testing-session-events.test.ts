// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { createToolContext } from "./_testing-context.ts";
import { agent } from "./define.ts";
import { dialog } from "./dialog.ts";
import { SessionEventMetaSchema } from "./protocol-event-meta.ts";
import type { SessionEvent } from "./session-event-map.ts";
import { sessionSlot } from "./session-slot.ts";
import { fireEvent, sessionEvent } from "./testing-session-events.ts";

describe("sessionEvent", () => {
  test("builds the event with a well-formed envelope", () => {
    const event = sessionEvent("userTranscript.committed", { text: "two pizzas" });
    expect(event.type).toBe("userTranscript.committed");
    expect(event.text).toBe("two pizzas");
    // The envelope the wire schema requires, not merely the two field names.
    expect(SessionEventMetaSchema.safeParse(event.meta).success).toBe(true);
  });

  test("mints a distinct id per call and a FIXED instant, so a fixture replays", () => {
    const a = sessionEvent("reply.completed");
    const b = sessionEvent("reply.completed");
    expect(a.meta.id).not.toBe(b.meta.id);
    expect(a.meta.at).toBe(b.meta.at);
    expect(a.meta.at).toBe(Date.UTC(2026, 0, 1));
  });

  test("meta overrides pin either half of the envelope", () => {
    const event = sessionEvent("reply.completed", undefined, { id: "evt_pinned", at: 7 });
    expect(event.meta).toEqual({ id: "evt_pinned", at: 7 });
  });

  test("the fields cannot override the type", () => {
    const fields = { text: "hi", type: "reply.completed" } as unknown as { text: string };
    expect(sessionEvent("userTranscript.committed", fields).type).toBe("userTranscript.committed");
  });
});

describe("fireEvent", () => {
  const heard = sessionSlot("heard", () => ({ lines: [] as string[], seen: 0 }));

  test("runs the typed handler, then `*`, each handed the same context", async () => {
    const order: string[] = [];
    const def = agent({
      name: "Listener",
      events: {
        "userTranscript.committed": (event, ctx) => {
          order.push(`typed:${event.text}`);
          heard.update(ctx, (draft) => {
            draft.lines.push(event.text);
          });
        },
        "*": (event, ctx) => {
          order.push(`*:${event.type}`);
          heard.update(ctx, (draft) => {
            draft.seen += 1;
          });
        },
      },
    });
    const ctx = createToolContext();
    const fired = await fireEvent(
      def,
      sessionEvent("userTranscript.committed", { text: "hi" }),
      ctx,
    );
    expect(fired).toEqual({ typed: true, wildcard: true, dialogs: [] });
    expect(order).toEqual(["typed:hi", "*:userTranscript.committed"]);
    // What the handlers wrote is read back through the SAME context.
    expect(heard.get(ctx)).toEqual({ lines: ["hi"], seen: 1 });
  });

  test("reports which handlers the event reached", async () => {
    const def = agent({ name: "Listener", events: { "reply.completed": () => undefined } });
    expect(await fireEvent(def, sessionEvent("reply.completed"))).toEqual({
      typed: true,
      wildcard: false,
      dialogs: [],
    });
    expect(await fireEvent(def, sessionEvent("reply.cancelled"))).toEqual({
      typed: false,
      wildcard: false,
      dialogs: [],
    });
  });

  test("offers the event to every declared dialog FIRST, and reports the ones it moved", async () => {
    const call = dialog("call", {
      initial: "greeting",
      states: {
        greeting: { on: { HEARD: "helping", "@session.timedOut": "abandoned" } },
        helping: { on: { DONE: "abandoned" } },
        abandoned: { final: true },
      },
    });
    const deaf = dialog("deaf", {
      initial: "a",
      states: { a: { on: { GO: "b" } }, b: { final: true } },
    });
    const seen: string[] = [];
    const def = agent({
      name: "Phone",
      dialogs: [call, deaf],
      events: {
        "session.timedOut": (_event, ctx) => {
          // The dialog has already moved when the handler runs.
          seen.push(call.position(ctx).state);
        },
      },
    });
    const ctx = createToolContext();
    const fired = await fireEvent(def, sessionEvent("session.timedOut", { afterMs: 1000 }), ctx);
    expect(fired).toEqual({ typed: true, wildcard: false, dialogs: ["call"] });
    expect(call.position(ctx)).toMatchObject({ state: "abandoned", done: true });
    expect(seen).toEqual(["abandoned"]);
    // A dialog no state of which handles the event stays put and is not reported.
    expect(deaf.position(ctx).state).toBe("a");
    // An agent with dialogs and no `events` is driven too.
    const silent = agent({ name: "Silent", dialogs: [dialog("s", call.machine as never)] });
    expect(
      (await fireEvent(silent, sessionEvent("session.timedOut", { afterMs: 1 }))).dialogs,
    ).toEqual(["s"]);
  });

  test("a hang-up is `session.stopped`, with its reason, and moves a dialog declared on it", async () => {
    const gate = dialog("gate", {
      initial: "waiting",
      states: { waiting: { on: { "@session.stopped": "abandoned" } }, abandoned: { final: true } },
    });
    const reasons: string[] = [];
    const def = agent({
      name: "Phone",
      dialogs: [gate],
      events: { "session.stopped": (event) => reasons.push(event.reason) },
    });
    const ctx = createToolContext();
    const fired = await fireEvent(def, sessionEvent("session.stopped", { reason: "hangup" }), ctx);
    expect(fired.dialogs).toEqual(["gate"]);
    expect(gate.position(ctx)).toMatchObject({ state: "abandoned", done: true });
    expect(reasons).toEqual(["hangup"]);
  });

  test("awaits an async handler, where the session would not", async () => {
    const def = agent({
      name: "Listener",
      events: {
        "reply.completed": async (_event, ctx) => {
          await Promise.resolve();
          heard.update(ctx, (draft) => {
            draft.seen += 1;
          });
        },
      },
    });
    const ctx = createToolContext();
    await fireEvent(def, sessionEvent("reply.completed"), ctx);
    expect(heard.get(ctx).seen).toBe(1);
  });

  test("a handler's throw propagates, where the session would log it", async () => {
    const def = agent({
      name: "Listener",
      events: {
        "reply.completed": () => {
          throw new Error("hook broke");
        },
      },
    });
    await expect(fireEvent(def, sessionEvent("reply.completed"))).rejects.toThrow("hook broke");
  });

  test("defaults to a FRESH context, i.e. a distinct session", async () => {
    const def = agent({
      name: "Listener",
      events: {
        "reply.completed": (_event, ctx) => {
          heard.update(ctx, (draft) => {
            draft.seen += 1;
          });
        },
      },
    });
    const ctx = createToolContext();
    await fireEvent(def, sessionEvent("reply.completed"));
    await fireEvent(def, sessionEvent("reply.completed"), ctx);
    expect(heard.get(ctx).seen).toBe(1);
  });

  test("an agent with no `events` is refused by name", async () => {
    const event: SessionEvent = sessionEvent("reply.completed");
    await expect(fireEvent(agent({ name: "Mute" }), event)).rejects.toThrow(
      'the agent "Mute" declares no `events` and no `dialogs`',
    );
  });

  test("an EMPTY `events: {}` is refused in the same words — a deleted last handler is not a green spec", async () => {
    // `events: {}` used to answer `{ typed: false, wildcard: false, dialogs: [] }`
    // and pass, which is the exact case the refusal exists for.
    const event: SessionEvent = sessionEvent("reply.completed");
    await expect(fireEvent(agent({ name: "Mute", events: {} }), event)).rejects.toThrow(
      'the agent "Mute" declares no `events` and no `dialogs`',
    );
  });

  test("an event that is not a session event is a TypeError naming the argument and `sessionEvent`", async () => {
    const def = agent({ name: "E", events: { "*": () => undefined } });
    const bad = (value: unknown) => fireEvent(def, value as SessionEvent);
    // A raw "cannot read 'type' of null" was the answer before.
    await expect(bad(null)).rejects.toThrow(TypeError);
    await expect(bad(null)).rejects.toThrow(
      /fireEvent\(agent, event\): `event` must be a session event; got null.*sessionEvent\("<type>", fields\)/,
    );
    await expect(bad({})).rejects.toThrow(/got an object with no type/);
    await expect(bad({ type: 42 })).rejects.toThrow(/got an object whose type is number/);
  });
});

describe("fireEvent's context", () => {
  const seen = sessionSlot("seen", () => ({ ids: [] as string[] }));
  const def = agent({
    name: "Listener",
    events: {
      "userTranscript.committed": (event, ctx) => {
        seen.update(ctx, (draft) => {
          draft.ids.push(`${ctx.sessionId}:${ctx.env.ROOM ?? ""}:${event.text}`);
        });
        ctx.speech.say(event.text);
      },
    },
  });

  test("a partial one is completed: the handler reads the fields given, and gets a slot store and speech", async () => {
    await expect(
      fireEvent(def, sessionEvent("userTranscript.committed", { text: "hi" }), {
        sessionId: "s1",
        env: { ROOM: "kitchen" },
      }),
    ).resolves.toMatchObject({ typed: true });
  });

  test("a whole one is used as passed, so a second event sees the first's writes", async () => {
    const ctx = createToolContext({ sessionId: "s1" });
    await fireEvent(def, sessionEvent("userTranscript.committed", { text: "a" }), ctx);
    await fireEvent(def, sessionEvent("userTranscript.committed", { text: "b" }), ctx);
    expect(seen.get(ctx).ids).toEqual(["s1::a", "s1::b"]);
    expect(ctx.said.map((line) => line.text)).toEqual(["a", "b"]);
  });
});

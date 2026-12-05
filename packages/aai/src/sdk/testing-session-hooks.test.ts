// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, onTestFinished, test, vi } from "vitest";
import { agent } from "./define.ts";
import { sessionClientId } from "./session-client.ts";
import { sessionClientLocation } from "./session-location.ts";
import { sessionClientPhone } from "./session-phone.ts";
import { sessionSlot } from "./session-slot.ts";
import { sessionClientTimeZone } from "./session-time-zone.ts";
import { createRecordingWorkflows } from "./testing-recording-workflows.ts";
import { runSessionContext, runSessionEnd } from "./testing-session-hooks.ts";

describe("runSessionContext", () => {
  const def = agent({
    name: "Kitchen speaker",
    sessionContext: ({ clientId, env }) =>
      clientId ? { instructions: `${clientId} at ${env.SITE ?? "home"}.` } : undefined,
  });

  test("answers what the hook returns for the args the spec passed", async () => {
    await expect(
      runSessionContext(def, { clientId: "spk-1", env: { SITE: "cabin" } }),
    ).resolves.toEqual({
      instructions: "spk-1 at cabin.",
    });
    await expect(runSessionContext(def)).resolves.toBeUndefined();
  });

  test("hands the hook a fresh session id and a live, unaborted signal", async () => {
    const seen: { sessionId: string; aborted: boolean }[] = [];
    const probe = agent({
      name: "Probe",
      sessionContext: ({ sessionId, signal }) => {
        seen.push({ sessionId, aborted: signal.aborted });
      },
    });
    await runSessionContext(probe);
    await runSessionContext(probe);
    expect(seen.map((s) => s.aborted)).toEqual([false, false]);
    expect(seen[0]?.sessionId).not.toBe(seen[1]?.sessionId);
  });

  test("records the client's zone, location and phone so the real readers see them", async () => {
    const seen: unknown[] = [];
    const probe = agent({
      name: "Probe",
      sessionContext: (args) => {
        seen.push({
          clientId: sessionClientId(args),
          timeZone: sessionClientTimeZone(args),
          location: sessionClientLocation(args),
          phone: sessionClientPhone(args),
        });
      },
    });
    await runSessionContext(probe, {
      clientId: "u_1",
      clientTimeZone: "Europe/Paris",
      clientLocation: "45.5,-122.6",
      clientPhone: "+1 (503) 555-0123",
    });
    expect(seen).toEqual([
      {
        clientId: "u_1",
        timeZone: "Europe/Paris",
        location: "45.5,-122.6",
        phone: "+15035550123",
      },
    ]);
  });

  test("leaves the readers undefined when omitted, with nothing kept from an earlier run", async () => {
    const seen: unknown[] = [];
    const probe = agent({
      name: "Probe",
      sessionContext: (args) => {
        seen.push([
          sessionClientId(args),
          sessionClientTimeZone(args),
          sessionClientLocation(args),
          sessionClientPhone(args),
        ]);
      },
    });
    await runSessionContext(probe, {
      clientId: "u_1",
      clientTimeZone: "Asia/Tokyo",
      clientLocation: "Tokyo",
      clientPhone: "+15035550123",
    });
    await runSessionContext(probe);
    await runSessionContext(probe, { clientTimeZone: "Not/AZone", clientPhone: "555" });
    expect(seen.slice(1)).toEqual([
      [undefined, undefined, undefined, undefined],
      [undefined, undefined, undefined, undefined],
    ]);
  });

  test("refuses an agent with no sessionContext, naming it", async () => {
    await expect(runSessionContext(agent({ name: "Bare" }))).rejects.toThrow(
      /agent "Bare" declares no `sessionContext`/,
    );
  });
});

describe("runSessionEnd", () => {
  test("calls the hook with inert defaults and returns the context it used", async () => {
    const def = agent({ name: "Diary", onSessionEnd: () => undefined });
    const ctx = await runSessionEnd(def, { sessionId: "s1" });
    expect(ctx).toMatchObject({ sessionId: "s1", env: {}, transcript: [], lastEventIndex: -1 });
  });

  test("defaults the cursor from the transcript, and an explicit one wins", async () => {
    const def = agent({ name: "Diary", onSessionEnd: () => undefined });
    const transcript = [
      { role: "user", text: "a", at: 1 },
      { role: "assistant", text: "b", at: 2 },
    ];
    expect((await runSessionEnd(def, { transcript })).lastEventIndex).toBe(1);
    expect((await runSessionEnd(def, { transcript, lastEventIndex: 41 })).lastEventIndex).toBe(41);
  });

  test("reads the session's span off the test clock, and a pinned end wins", async () => {
    vi.useFakeTimers({ now: 5000 });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const def = agent({ name: "Diary", onSessionEnd: () => undefined });
    expect(await runSessionEnd(def)).toMatchObject({ startedAt: 5000, endedAt: 5000 });
    // A start alone: the end is now, never before it.
    expect(await runSessionEnd(def, { startedAt: 1000 })).toMatchObject({
      startedAt: 1000,
      endedAt: 5000,
    });
    expect(await runSessionEnd(def, { startedAt: 9000 })).toMatchObject({
      startedAt: 9000,
      endedAt: 9000,
    });
    // An end alone: a zero-length session at that instant.
    expect(await runSessionEnd(def, { endedAt: 2000 })).toMatchObject({
      startedAt: 2000,
      endedAt: 2000,
    });
    expect(await runSessionEnd(def, { startedAt: 1000, endedAt: 75_000 })).toMatchObject({
      startedAt: 1000,
      endedAt: 75_000,
    });
  });

  test("awaits the hook, so what it started and what it read are there to assert", async () => {
    const outcome = sessionSlot("outcome", () => ({ said: "" }));
    const read: string[] = [];
    const def = agent({
      name: "Diary",
      onSessionEnd: async (ctx) => {
        await Promise.resolve();
        read.push(outcome.get(ctx).said);
        await ctx.workflows.start("digest", {}, { key: `${ctx.sessionId}:${ctx.lastEventIndex}` });
      },
    });
    const workflows = createRecordingWorkflows();
    const ctx = await runSessionEnd(def, { sessionId: "s1", lastEventIndex: 41, workflows });
    expect(read).toEqual([""]);
    expect(workflows.started("digest").map((s) => s.options?.key)).toEqual(["s1:41"]);
    expect(outcome.get(ctx)).toEqual({ said: "" });
  });

  test("the default workflows client rejects, saying it was not stubbed", async () => {
    const def = agent({ name: "Diary", onSessionEnd: (ctx) => ctx.workflows.start("digest") });
    await expect(runSessionEnd(def)).rejects.toThrow(/ctx.workflows method was not stubbed/);
  });

  test("refuses an agent with no onSessionEnd", async () => {
    await expect(runSessionEnd(agent({ name: "Bare" }))).rejects.toThrow(
      /declares no `onSessionEnd`/,
    );
  });
});

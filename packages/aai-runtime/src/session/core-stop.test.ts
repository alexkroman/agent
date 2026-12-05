// Copyright 2026 the AAI authors. MIT license.
/**
 * `session.stopped`: the core's stop reports WHY, first, and only once.
 *
 * The runtime end of it — a dialog transition on `@session.stopped` committed
 * with the slot and read back by a resume — is `runtime/session-stopped.test.ts`.
 */

import { describe, expect, test, vi } from "vitest";
import { makeConfig } from "../_agent-test-utils.ts";
import { makeCore } from "./_core-harness.ts";
import { stopReasonOf } from "./attach.ts";

function stopsOf(events: readonly { type: string }[]): unknown[] {
  return events.filter((e) => e.type === "session.stopped");
}

describe("session.stopped", () => {
  test("is emitted once, with the noted reason, before the transport stops", async () => {
    const { core, sink, transport } = makeCore();
    await core.start();
    let stoppedSeenAtTransportStop = 0;
    vi.mocked(transport.stop).mockImplementation(async () => {
      stoppedSeenAtTransportStop = stopsOf(sink.events).length;
    });
    core.noteStopReason("hangup");
    await core.stop();
    await core.stop();
    expect(stopsOf(sink.events)).toEqual([
      expect.objectContaining({ type: "session.stopped", reason: "hangup" }),
    ]);
    expect(stoppedSeenAtTransportStop).toBe(1);
  });

  test("the FIRST note wins, so a close that follows endSession stays 'ended'", async () => {
    const { core, sink } = makeCore();
    await core.start();
    core.noteStopReason("ended");
    core.noteStopReason("hangup");
    await core.stop();
    expect(stopsOf(sink.events)).toEqual([expect.objectContaining({ reason: "ended" })]);
  });

  test("with no note, the reason is 'disconnect' (a runtime shutdown, a bare stop)", async () => {
    const { core, sink } = makeCore();
    await core.start();
    await core.stop();
    expect(stopsOf(sink.events)).toEqual([expect.objectContaining({ reason: "disconnect" })]);
  });

  test("a resume takeover ('superseded') emits nothing", async () => {
    const { core, sink } = makeCore();
    await core.start();
    core.noteStopReason("superseded");
    await core.stop();
    expect(stopsOf(sink.events)).toEqual([]);
  });

  test("a note after the stop began changes nothing", async () => {
    const { core, sink } = makeCore();
    await core.start();
    await core.stop();
    core.noteStopReason("ended");
    expect(stopsOf(sink.events)).toEqual([expect.objectContaining({ reason: "disconnect" })]);
  });

  test("the idle watchdog notes 'idle' before it closes, so the close cannot say 'hangup'", async () => {
    vi.useFakeTimers();
    try {
      const { core, sink } = makeCore({ agentConfig: makeConfig({ idleTimeoutMs: 1000 }) });
      await core.start();
      vi.advanceTimersByTime(1001);
      // What the close's detach would note.
      core.noteStopReason("hangup");
      await core.stop();
      const types = sink.events.map((e) => e.type);
      expect(types.indexOf("session.timedOut")).toBeLessThan(types.indexOf("session.stopped"));
      expect(stopsOf(sink.events)).toEqual([expect.objectContaining({ reason: "idle" })]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("stopReasonOf — what a far end's close says", () => {
  test.each([
    [undefined, "hangup"],
    [{}, "hangup"],
    [{ reason: "session ended by the agent" }, "hangup"],
    [{ code: 1000 }, "hangup"],
    [{ code: 1001 }, "hangup"],
    [{ code: 1005 }, "hangup"],
    [{ code: 1006 }, "disconnect"],
    [{ code: 1011 }, "disconnect"],
    [{ code: "ECONNRESET" }, "disconnect"],
  ] as const)("%j → %s", (info, reason) => {
    expect(stopReasonOf(info)).toBe(reason);
  });
});

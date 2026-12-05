// Copyright 2026 the AAI authors. MIT license.
/**
 * A hang-up reaches a declared dialog, and the move survives into a resume.
 *
 * The shape both `executive-inbox-agent` and `travel-concierge-agent` rely on:
 * a confirmation gate declares `"@session.stopped": "abandoned"` on a final
 * state, so a caller who hangs up with something staged cannot have it applied
 * by whoever resumes the id. That only holds if the stop's transition is
 * committed with the slot BEFORE the session's state is kept for the resume
 * window — which is what this file asserts, through a real runtime.
 */

import { dialog, type SessionStopReason } from "@alexkroman1/aai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeAgent } from "../_agent-test-utils.ts";
import { silentLogger } from "../_logger-test-utils.ts";
import { makeMockHandle } from "../_s2s-fixture-test-utils.ts";
import { makeClientSink } from "../_session-test-utils.ts";
import { _internals } from "../transports/s2s-transport.ts";
import { createRuntimeWithSeams } from "./runtime.ts";

const SID = "s-stopped";

function gateDialog() {
  return dialog("gate", {
    initial: "awaiting",
    states: {
      awaiting: {
        instruction: "Read the change back and wait for a yes.",
        on: { "@session.stopped": "abandoned" },
      },
      abandoned: { instruction: "The caller left; apply nothing.", final: true },
    },
  });
}

function runtimeWithGate() {
  const gate = gateDialog();
  const positions: string[] = [];
  const reasons: SessionStopReason[] = [];
  const runtime = createRuntimeWithSeams({
    agent: makeAgent({
      dialogs: [gate],
      events: {
        "session.stopped": (e) => reasons.push(e.reason),
        // Where the dialog is, read by an observer on the resumed session.
        "speech.started": (_e, ctx) => positions.push(gate.position(ctx).state),
      },
    }),
    env: {},
    logger: silentLogger,
  });
  return { runtime, positions, reasons };
}

describe("@session.stopped through a real runtime", () => {
  // The S2S socket is the one thing faked: `start()` is where a resume hydrates,
  // so the sessions here are really started.
  beforeEach(() => {
    vi.spyOn(_internals, "connectS2s").mockImplementation(async () => makeMockHandle());
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test.each(["hangup", "disconnect", "ended", "idle"] as const)(
    "a stop (%s) moves the dialog, and a resume of the id finds the final state",
    async (reason) => {
      const { runtime, positions, reasons } = runtimeWithGate();
      const first = runtime.createSession({ id: SID, agent: "a", client: makeClientSink() });
      first.configure(runtime.readyConfig);
      await first.start();
      first.report({ type: "speech.started" });

      first.noteStopReason(reason);
      await first.stop();

      const resumed = runtime.createSession({
        id: SID,
        agent: "a",
        client: makeClientSink(),
        resumed: true,
      });
      resumed.configure(runtime.readyConfig);
      await resumed.start();
      resumed.report({ type: "speech.started" });
      await resumed.stop();

      expect(reasons[0]).toBe(reason);
      expect(positions).toEqual(["awaiting", "abandoned"]);
    },
  );

  test("a resume TAKEOVER does not move the dialog: the caller is still there", async () => {
    const { runtime, positions, reasons } = runtimeWithGate();
    const first = runtime.createSession({ id: SID, agent: "a", client: makeClientSink() });
    first.configure(runtime.readyConfig);
    await first.start();

    first.noteStopReason("superseded");
    await first.stop();

    const resumed = runtime.createSession({
      id: SID,
      agent: "a",
      client: makeClientSink(),
      resumed: true,
    });
    resumed.configure(runtime.readyConfig);
    await resumed.start();
    resumed.report({ type: "speech.started" });

    expect(reasons).toEqual([]);
    expect(positions).toEqual(["awaiting"]);
  });
});

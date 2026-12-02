// Copyright 2026 the AAI authors. MIT license.
/**
 * Only the client a session is bound to may RESUME it — the real runtime, over
 * real sockets, through `createServerForRuntime`'s upgrade path.
 *
 * `?sessionId=` used to be all a resume needed: a connection naming another
 * client and a stolen id was handed the session's whole conversation, evicted
 * the owner's live socket, and re-bound the session into its own client history.
 * The check is `runtime/resume-ownership.ts`; this pins what a client SEES —
 * a different session id, nothing of the owner's conversation, the owner
 * undisturbed — on the memory backend, one process. The same claim across a
 * process restart, on Postgres, is in `self-hosted-restart.scenario.test.ts`.
 *
 * The transport is faked through the seam `session-resume-state.scenario.test.ts`
 * uses (`_internals.connectS2s`); the observation is the agent's OWN view, a tool
 * reporting `ctx.messages`, so "nothing replayed" means the model saw nothing.
 */

import { tool } from "@alexkroman1/aai";
import { sleep } from "@alexkroman1/aai/internal";
import { assemblyAIS2s } from "@alexkroman1/aai/s2s";
import { afterEach, describe, expect, test, vi } from "vitest";
import { WebSocket } from "ws";
import { silentLogger } from "../_logger-test-utils.ts";
import { makeMockHandle } from "../_s2s-fixture-test-utils.ts";
import { createRuntime } from "../runtime/index.ts";
import type { S2sCallbacks } from "../s2s/index.ts";
import { _internals as s2sTransportInternals } from "../transports/s2s-transport.ts";
import { createServerForRuntime } from "./server.ts";

type Frame = { type: string; sessionId?: string; result?: string };

type Harness = {
  port: number;
  /** The S2S callbacks of every session started, in start order. */
  sessions: S2sCallbacks[];
  close: () => Promise<void>;
};

let harness: Harness | undefined;

afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

async function serve(): Promise<Harness> {
  const sessions: S2sCallbacks[] = [];
  vi.spyOn(s2sTransportInternals, "connectS2s").mockImplementation(async (opts) => {
    sessions.push(opts.callbacks);
    return makeMockHandle();
  });
  const runtime = createRuntime({
    agent: {
      name: "ownership-probe",
      greeting: "Hello there.",
      systemPrompt: "You are a probe.",
      s2s: assemblyAIS2s(),
      maxSteps: 4,
      toolChoice: "auto",
      tools: {
        read_history: tool({
          description: "Report the conversation so far.",
          execute: (_args, ctx) => ({
            said: ctx.messages.map((m) => `${m.role}: ${String(m.content)}`),
          }),
        }),
      },
    },
    // Never dialled: the transport is the spy above. No `db`, so the memory backend.
    env: { ASSEMBLYAI_API_KEY: "not-dialled" },
    logger: silentLogger,
  });
  const server = createServerForRuntime({ runtime, logger: silentLogger });
  await server.listen(0, "127.0.0.1");
  const port = server.port;
  if (port === undefined) throw new Error("server did not report a port");
  return {
    port,
    sessions,
    close: async () => {
      await runtime.shutdown();
      await server.close();
    },
  };
}

type Client = {
  ws: WebSocket;
  frames: Frame[];
  /** The `count`th frame of `type` (the recorder is cumulative). */
  waitFor: (type: string, opts?: { count?: number }) => Promise<Frame>;
  /** This client's session's transport callbacks, once it has started. */
  callbacks: () => Promise<S2sCallbacks>;
};

async function connect(h: Harness, query: string): Promise<Client> {
  const startedBefore = h.sessions.length;
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}/websocket${query}`);
  const frames: Frame[] = [];
  ws.on("message", (data: Buffer) => {
    try {
      frames.push(JSON.parse(data.toString("utf8")) as Frame);
    } catch {
      // Binary audio: not what any assertion here reads.
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  const waitFor: Client["waitFor"] = (type, { count = 1 } = {}) =>
    vi.waitFor(
      () => {
        const nth = frames.filter((f) => f.type === type)[count - 1];
        if (nth) return nth;
        throw new Error(
          `fewer than ${count} "${type}" frame(s); saw [${frames.map((f) => f.type)}]`,
        );
      },
      { timeout: 5000, interval: 20 },
    );
  return {
    ws,
    frames,
    waitFor,
    // Connections here are opened one at a time, so this one's session is the
    // next to start after it connected.
    callbacks: () =>
      vi.waitFor(
        () => {
          const cb = h.sessions[startedBefore];
          if (!cb) throw new Error("this connection's session never started");
          return cb;
        },
        { timeout: 5000, interval: 20 },
      ),
  };
}

/** One completed turn; `reply.completed` is what flushes it to the backend. */
async function turn(client: Client, said: string, answered: string): Promise<void> {
  const cb = await client.callbacks();
  cb.onUserTranscript(said);
  cb.onReplyStarted(`reply-${said.slice(0, 8)}`);
  cb.onAgentTranscript(answered, false);
  cb.onReplyDone();
  await sleep(250);
}

/** The agent's own `ctx.messages`, read by a tool call on `client`'s session. */
async function readHistory(client: Client, callId: string): Promise<string> {
  const cb = await client.callbacks();
  const done = client.frames.filter((f) => f.type === "tool.completed").length;
  cb.onReplyStarted(`reply-${callId}`);
  cb.onToolCall(callId, "read_history", {});
  const frame = await client.waitFor("tool.completed", { count: done + 1 });
  cb.onReplyDone();
  return ((JSON.parse(frame.result ?? "{}") as { said?: string[] }).said ?? []).join("\n");
}

const ALICE = `alice-${process.pid}`;
const BOB = `bob-${process.pid}`;

describe("resuming a session bound to another client", () => {
  test("starts a NEW session with none of the owner's history, and leaves the owner's live socket alone", async () => {
    harness = await serve();
    const alice = await connect(harness, `?client=${ALICE}`);
    const { sessionId } = await alice.waitFor("session.configured");
    await turn(alice, "my PIN is 4471", "Noted.");

    const bob = await connect(harness, `?client=${BOB}&sessionId=${sessionId}`);
    const bobs = await bob.waitFor("session.configured");
    expect(bobs.sessionId).toBeTruthy();
    expect(bobs.sessionId).not.toBe(sessionId);
    expect(await readHistory(bob, "call-bob")).not.toContain("4471");
    expect(bob.frames.some((f) => f.type === "history.restored")).toBe(false);

    // Alice was not evicted: her socket is open and her session still answers,
    // with her own conversation in it.
    expect(alice.ws.readyState).toBe(WebSocket.OPEN);
    expect(await readHistory(alice, "call-alice")).toContain("my PIN is 4471");

    // And the session stayed in ALICE's client history: a fresh session of
    // Bob's is seeded with nothing of hers (a moved binding would seed it here).
    bob.ws.close();
    const bobAgain = await connect(harness, `?client=${BOB}`);
    await bobAgain.waitFor("session.configured");
    expect(await readHistory(bobAgain, "call-bob-again")).not.toContain("4471");
    bobAgain.ws.close();
    alice.ws.close();
  });

  test("the owner's own resume still continues the session, history and all", async () => {
    harness = await serve();
    const alice = await connect(harness, `?client=${ALICE}`);
    const { sessionId } = await alice.waitFor("session.configured");
    await turn(alice, "my PIN is 4471", "Noted.");
    alice.ws.close();
    await sleep(100);

    const back = await connect(harness, `?client=${ALICE}&sessionId=${sessionId}`);
    expect((await back.waitFor("session.configured")).sessionId).toBe(sessionId);
    await back.waitFor("history.restored");
    expect(await readHistory(back, "call-back")).toContain("my PIN is 4471");
    back.ws.close();
  });
});

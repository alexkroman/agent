// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />

/**
 * Specs for the outbound caller, in the order a call travels:
 *
 * - **The API** — auth, validation, and that a call is one run keyed by its
 *   id, against a stubbed `ctx.workflows`.
 * - **The brief** — that a session whose parameters this app did not sign is
 *   refused before it starts, and a signed one gets its task.
 * - **The session** — `press_keys`, `end_call`, and the hand-over of the
 *   transcript to the run as the session ends.
 * - **The run, durably** — `callFlow` on the real replay engine
 *   (`runWorkflow`) against a stubbed Twilio and model: it suspends while the
 *   phone rings and while the call is talked, resumes on the session's signal
 *   without dialling twice, and turns every way a call can go into a record.
 */

import agentDef from "virtual:aai/agent";
import {
  type RouteRequest,
  readCallBrief,
  type SessionCall,
  sessionCall,
  signCallBrief,
} from "@alexkroman1/aai";
import { sentDtmfCalls } from "@alexkroman1/aai/experimental";
import {
  createRouteContext,
  createRunSnapshot,
  createToolContext,
  endSessionCalls,
  type RunWorkflowOptions,
  runSessionContext,
  runSessionEnd,
  runWorkflow,
  type SessionContextOverrides,
  type SessionEndOverrides,
  stubGatewayRoute,
  stubPlaceCall,
  type TestToolContext,
} from "@alexkroman1/aai-runtime/testing";
import {
  describeAgent,
  installStubReporter,
  installStubWorkflows,
} from "@alexkroman1/aai-runtime/testing/vitest";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { createCall, getCall, listCalls, newCallId, toRecord } from "./api.ts";
import type { CallRecord } from "./api-types.ts";
import { voicemailSlot } from "./shared.ts";
import endCall from "./tools/end_call.ts";
import pressKeys from "./tools/press_keys.ts";
import call, {
  type CallEnded,
  type CallInput,
  RING_BUDGET_MS,
  RING_POLL_MS,
} from "./workflows/call.ts";

const SECRET = "test-calls-key";
const PROMPT =
  "Call Maria for Mission Dental to confirm her cleaning tomorrow at 2:30pm. " +
  "If she needs to reschedule, offer Thursday at 10am or Friday at 4pm.";

/** A request to one of the routes, authorized unless the case says otherwise. */
function request(over: Partial<RouteRequest> = {}): RouteRequest {
  return {
    method: "GET",
    path: "/v1/calls",
    params: {},
    query: {},
    headers: { authorization: SECRET },
    body: undefined,
    ...over,
  } as RouteRequest;
}

/** A route context over a stubbed workflow client. */
function routeContext(
  workflows = installStubWorkflows({ agent: agentDef }),
  env: Record<string, string> = { CALLS_API_KEY: SECRET },
) {
  return createRouteContext({ env, workflows });
}

/** What a thrown `routeError` carries, without naming its class. */
async function refusal(promise: unknown): Promise<{ status: number; message: string }> {
  try {
    await promise;
  } catch (err: unknown) {
    return err as { status: number; message: string };
  }
  throw new Error("expected the route to refuse");
}

/** The call a session is on, as the phone bridge hands it in: this app's signed brief. */
async function placedCall(id: string, prompt = PROMPT, secret = SECRET): Promise<SessionCall> {
  const ctx = createToolContext({
    call: {
      carrier: "twilio",
      callId: "CA1",
      parameters: await signCallBrief({ id, prompt }, secret),
    },
  });
  const placed = sessionCall(ctx);
  if (placed === undefined) throw new Error("the context was given a call");
  return placed;
}

/**
 * Run `onSessionEnd` as the session `ctx` was on ends: the session's own id and
 * slots (so a fact a tool wrote during the call is readable), the agent's
 * secret, and whatever the case adds. `runSessionEnd` fills the rest and fails
 * if the agent stops declaring the hook.
 */
function endSession(ctx: TestToolContext, over: SessionEndOverrides) {
  return runSessionEnd(agentDef, {
    sessionId: ctx.sessionId,
    env: { CALLS_API_KEY: SECRET },
    slots: ctx.slots,
    ...over,
  });
}

describeAgent(agentDef, (run) => {
  test("answers Twilio calls and declares the call workflow and its routes", () => {
    expect(agentDef.telephony).toEqual(["twilio"]);
    expect(Object.keys(agentDef.workflows ?? {})).toContain("call");
    expect(Object.keys(agentDef.routes ?? {})).toEqual(
      expect.arrayContaining(["POST /v1/calls", "GET /v1/calls", "GET /v1/calls/:id"]),
    );
    // An outbound call: the person who answers speaks first.
    expect(agentDef.greeting).toBe("");
  });

  describe("POST /v1/calls", () => {
    const body = {
      phone_number: "+14155550132",
      prompt: PROMPT,
      webhook_url: "https://example.com/hooks/calls",
    };

    test("starts one run, keyed by the call id it answers with", async () => {
      const workflows = installStubWorkflows({ agent: agentDef });
      const answer = (await createCall(
        request({ method: "POST", body }),
        routeContext(workflows),
      )) as { status: number; body: CallRecord };

      expect(answer.status).toBe(201);
      expect(answer.body).toMatchObject({
        status: "queued",
        phone_number: body.phone_number,
        transcript: [],
      });
      expect(answer.body.id).toMatch(/^call_[0-9a-f]{16}$/);
      expect(workflows.start).toHaveBeenCalledWith(
        call,
        expect.objectContaining({ ...body, id: answer.body.id }),
        { key: answer.body.id, label: body.phone_number },
      );
    });

    test("accepts `Bearer <key>` as well as the bare key", async () => {
      const ctx = routeContext();
      await createCall(
        request({ method: "POST", body, headers: { authorization: `Bearer ${SECRET}` } }),
        ctx,
      );
      expect(ctx.workflows.start).toHaveBeenCalledOnce();
    });

    test("refuses a wrong key, and is off entirely without CALLS_API_KEY", async () => {
      const ctx = routeContext();
      expect(
        await createCall(
          request({ method: "POST", body, headers: { authorization: "nope" } }),
          ctx,
        ),
      ).toMatchObject({ status: 401 });
      expect(
        await createCall(request({ method: "POST", body }), routeContext(undefined, {})),
      ).toMatchObject({ status: 503, body: { error: expect.stringMatching(/CALLS_API_KEY/) } });
      expect(ctx.workflows.start).not.toHaveBeenCalled();
    });

    test("refuses a number that is not E.164 and a missing prompt, saying which", async () => {
      const ctx = routeContext();
      const refused = (await createCall(
        request({ method: "POST", body: { phone_number: "415-555-0132", prompt: " " } }),
        ctx,
      )) as { status: number; body: { error: string } };
      expect(refused.status).toBe(400);
      expect(refused.body.error).toMatch(/E\.164/);
      expect(refused.body.error).toMatch(/prompt is required/);
      expect(ctx.workflows.start).not.toHaveBeenCalled();
    });

    test("mints a distinct id per call", () => {
      expect(new Set(Array.from({ length: 50 }, newCallId)).size).toBe(50);
    });
  });

  describe("GET /v1/calls/:id and GET /v1/calls", () => {
    test("a finished call is the run's output", async () => {
      const record: CallRecord = {
        id: "call_done",
        status: "completed",
        outcome: "answered",
        phone_number: "+14155550132",
        created_at: 1,
        duration_seconds: 74,
        summary: "Maria rebooked for Thursday at 10am.",
        transcript: [{ role: "agent", text: "Hi, is this Maria?" }],
      };
      const workflows = installStubWorkflows({
        agent: agentDef,
        runs: [createRunSnapshot(call, { key: "call_done", status: "completed", output: record })],
      });
      const ctx = routeContext(workflows);
      expect(await getCall(request({ params: { id: "call_done" } }), ctx)).toEqual(record);
      expect(workflows.find).toHaveBeenCalledWith(call, "call_done", { limit: 1 });
      expect(await listCalls(request(), ctx)).toEqual({ calls: [record] });
    });

    test("a call still going says the stage its run last reported", async () => {
      // `queued` before the run has reported anything, then whatever `callFlow`
      // reported last — read with `lastLine`, never inferred from the run status.
      const live = (lastLine?: string) =>
        installStubWorkflows({
          agent: agentDef,
          lastLine,
          runs: [
            createRunSnapshot(call, {
              runId: "wrun_live",
              key: "call_live",
              status: "running",
              createdAt: 5,
              label: "+14155550132",
            }),
          ],
        });
      const read = (workflows: ReturnType<typeof live>) =>
        getCall(request({ params: { id: "call_live" } }), routeContext(workflows));
      const base = {
        id: "call_live",
        phone_number: "+14155550132",
        created_at: 5,
        transcript: [],
      };

      expect(await read(live())).toEqual({
        ...base,
        status: "queued",
        summary: "+14155550132: dialling.",
      });
      const ringing = live("ringing");
      expect(await read(ringing)).toEqual({
        ...base,
        status: "ringing",
        summary: "+14155550132: ringing, waiting for an answer.",
      });
      expect(ringing.lastLine).toHaveBeenCalledWith("wrun_live");
      expect(await read(live("in-progress"))).toEqual({
        ...base,
        status: "in-progress",
        summary: "+14155550132: on the call.",
      });
      // The list reads the same stage for each running call.
      expect(await listCalls(request(), routeContext(live("in-progress")))).toMatchObject({
        calls: [{ id: "call_live", status: "in-progress" }],
      });
    });

    test("a finished call reads no progress line", async () => {
      const workflows = installStubWorkflows({
        agent: agentDef,
        lastLine: "in-progress",
        runs: [createRunSnapshot(call, { key: "call_bad", status: "failed", error: "boom" })],
      });
      await getCall(request({ params: { id: "call_bad" } }), routeContext(workflows));
      expect(workflows.lastLine).not.toHaveBeenCalled();
    });

    test("a run that failed says why; an unknown id is a 404", async () => {
      const failed = installStubWorkflows({
        agent: agentDef,
        runs: [createRunSnapshot(call, { key: "call_bad", status: "failed", error: "boom" })],
      });
      expect(
        await getCall(request({ params: { id: "call_bad" } }), routeContext(failed)),
      ).toMatchObject({ status: "failed", error: "boom" });
      expect(
        await refusal(getCall(request({ params: { id: "call_none" } }), routeContext())),
      ).toMatchObject({ status: 404 });
    });
  });

  describe("the call brief", () => {
    test("sessionContext refuses an unsigned stream and briefs a signed one", async () => {
      const sessionContext = (over: SessionContextOverrides) =>
        runSessionContext(agentDef, { env: { CALLS_API_KEY: SECRET }, ...over });

      expect(await sessionContext({ sessionId: "s_web" })).toMatchObject({
        refuse: expect.any(String),
      });
      expect(
        await sessionContext({
          sessionId: "s_stranger",
          call: await placedCall("call_1", PROMPT, "another-key"),
        }),
      ).toMatchObject({ refuse: expect.any(String) });

      expect(
        await sessionContext({ sessionId: "s_signed", call: await placedCall("call_1") }),
      ).toMatchObject({ greeting: "", instructions: expect.stringContaining(PROMPT) });
    });
  });

  describe("the session", () => {
    test("end_call hangs up", async () => {
      const ctx = createToolContext({ sessionId: "s_1" });
      const result = await run(endCall, {}, ctx);

      expect(result).toMatchObject({ ended: expect.any(Boolean) });
      expect(endSessionCalls(ctx)).toHaveLength(1);
      expect(voicemailSlot.get(ctx)).toBe(false);
    });

    test("end_call after a voicemail message records the fact for the session's end", async () => {
      const ctx = createToolContext({ sessionId: "s_1" });
      await run(endCall, { voicemail: true }, ctx);

      expect(endSessionCalls(ctx)).toHaveLength(1);
      expect(voicemailSlot.get(ctx)).toBe(true);
    });

    test("press_keys plays the keys into the call", async () => {
      const ctx = createToolContext({ sessionId: "s_1" });
      const result = await run(pressKeys, { keys: "2#" }, ctx);

      expect(result).toMatchObject({ pressed: "2#" });
      expect(sentDtmfCalls(ctx)).toEqual(["2#"]);
    });

    test("press_keys refuses a key no phone has, so the model can retry", async () => {
      const ctx = createToolContext({ sessionId: "s_1" });
      await expect(run(pressKeys, { keys: "one" }, ctx)).rejects.toThrow(/not a phone key/);
      expect(sentDtmfCalls(ctx)).toEqual([]);
    });

    test("press_keys sends the keys a model spells with spaces, commas or pauses", async () => {
      const ctx = createToolContext({ sessionId: "s_1" });
      await run(pressKeys, { keys: "2 0 4 #" }, ctx);
      await run(pressKeys, { keys: "0w2" }, ctx);
      expect(sentDtmfCalls(ctx)).toEqual(["204#", "0w2"]);
    });

    test("press_keys on a call that has ended says so", async () => {
      // A context whose session has no audio to play into — what `sendDtmf`
      // sees once the line has dropped.
      const ctx = { ...createToolContext({ sessionId: "s_1" }), sessionId: "s_gone" };
      expect(await run(pressKeys, { keys: "1" }, ctx)).toEqual({
        pressed: null,
        error: "The call has ended.",
      });
    });

    test("hands the transcript to the call's run as the session ends, by the call's key", async () => {
      const workflows = installStubWorkflows({ agent: agentDef });
      const ctx = createToolContext({ sessionId: "s_1" });

      await endSession(ctx, {
        call: await placedCall("call_42"),
        workflows,
        transcript: [
          { role: "user", text: "Hello?", at: 3000 },
          { role: "assistant", text: "Hi, is this Maria?", at: 6000 },
        ],
        // The line's own span, not the transcript's: the pickup before the
        // first line and the goodbye after the last are part of the call.
        startedAt: 1000,
        endedAt: 75_000,
      });

      // `signalRun` holds the payload for the run by default, so a call shorter
      // than one ring poll still reaches a run not yet parked on it.
      expect(workflows.signalRun).toHaveBeenCalledWith(call, "call_42", "callEnded", {
        transcript: [
          { role: "callee", text: "Hello?" },
          { role: "agent", text: "Hi, is this Maria?" },
        ],
        duration_seconds: 74,
        voicemail: false,
      });
    });

    test("the voicemail fact end_call wrote rides on the signal", async () => {
      const workflows = installStubWorkflows({ agent: agentDef });
      const ctx = createToolContext({ sessionId: "s_vm" });
      await run(endCall, { voicemail: true }, ctx);

      await endSession(ctx, {
        call: await placedCall("call_43"),
        workflows,
        transcript: [{ role: "assistant", text: "Hi Maria, please call us back.", at: 9000 }],
        startedAt: 1000,
        endedAt: 21_000,
      });

      // One committed line, and still the time the line was open.
      expect(workflows.signalRun).toHaveBeenCalledWith(
        call,
        "call_43",
        "callEnded",
        expect.objectContaining({ voicemail: true, duration_seconds: 20 }),
      );
    });

    test("a session that was never a placed call hands nothing over", async () => {
      const workflows = installStubWorkflows({ agent: agentDef });
      await endSession(createToolContext({ sessionId: "s_none" }), { workflows });
      expect(workflows.signalRun).not.toHaveBeenCalled();
    });
  });

  describe("the run is DURABLE", () => {
    const INPUT: CallInput = {
      id: "call_7Hq2xK9mPz",
      phone_number: "+14155550132",
      prompt: PROMPT,
      webhook_url: "https://example.com/hooks/calls",
      created_at: 1_700_000_000_000,
    };
    const ENDED: CallEnded = {
      transcript: [
        { role: "agent", text: "Hi, is this Maria? I'm calling from Mission Dental." },
        { role: "callee", text: "Something came up at work. Anything later this week?" },
        { role: "agent", text: "I have Thursday at 10am or Friday at 4pm." },
        { role: "callee", text: "Thursday at 10 works." },
      ],
      duration_seconds: 74,
      voicemail: false,
    };
    const SUMMARY = "Maria rebooked for Thursday at 10am.";

    beforeEach(() => {
      vi.stubEnv("TWILIO_ACCOUNT_SID", "AC123");
      vi.stubEnv("TWILIO_AUTH_TOKEN", "token");
      vi.stubEnv("TWILIO_FROM_NUMBER", "+14155550100");
      vi.stubEnv("CALLS_API_KEY", SECRET);
      vi.stubEnv("ASSEMBLYAI_API_KEY", "sk-test");
    });

    /** Twilio, the model and the webhook behind the one published `stepFetch`. */
    function stubWorld(options: Parameters<typeof stubPlaceCall>[0] = {}, summary = SUMMARY) {
      const model = stubGatewayRoute(JSON.stringify({ summary }));
      const webhook = vi.fn((_body: unknown) => ({ status: 204, body: "" }));
      const twilio = stubPlaceCall({
        status: (placed) => (placed.polls === 1 ? "ringing" : "in-progress"),
        publicUrl: "https://caller.example.com",
        ...options,
        otherwise: (req) =>
          model.route(req) ??
          webhook(
            JSON.parse(
              typeof req.body === "string" ? req.body : new TextDecoder().decode(req.body),
            ),
          ),
      });
      onTestFinished(() => twilio.restore());
      return { twilio, model: model.calls, webhook };
    }

    // Keyed by the call id, as `POST /v1/calls` starts it: the key is what the
    // body's `waitForSignal` and the session's `signalRun` derive the token from.
    function start(options?: RunWorkflowOptions) {
      return runWorkflow(agentDef, "call", INPUT, { key: INPUT.id, ...options });
    }

    test("rings, parks on the call, and resumes on the session's signal into the finished record", async () => {
      const world = stubWorld();
      // What `GET /v1/calls/:id` would answer at each stage: the newest line the
      // run reported, mapped the way `toRecord` maps `lastLine`.
      const reported = installStubReporter();
      const live = createRunSnapshot(call, { key: INPUT.id, status: "running" });
      const stage = () => toRecord(live, reported.lines.at(-1)).status;
      expect(stage()).toBe("queued");

      const handle = await start();

      // Suspended between ring polls, with the dial already journaled.
      expect(handle.status).toBe("running");
      expect(stage()).toBe("ringing");
      expect(world.twilio.calls).toHaveLength(1);
      const placed = world.twilio.calls[0];
      expect(placed?.to).toBe(INPUT.phone_number);
      expect(placed?.webhookUrl).toBe("https://caller.example.com/phone?carrier=twilio");
      // The answering session can verify the brief it was handed.
      expect(await readCallBrief({ parameters: placed?.parameters ?? {} }, SECRET)).toEqual({
        id: INPUT.id,
        prompt: PROMPT,
      });

      await handle.advanceSleep(); // answered — now parked on the call
      expect(handle.status).toBe("running");
      expect(stage()).toBe("in-progress");

      await handle.signalRun("callEnded", ENDED);
      expect(handle.signalled).toBe(true);
      expect(handle.status).toBe("completed");

      const expected: CallRecord = {
        id: INPUT.id,
        status: "completed",
        phone_number: INPUT.phone_number,
        created_at: INPUT.created_at,
        outcome: "answered",
        duration_seconds: 74,
        summary: SUMMARY,
        transcript: ENDED.transcript,
      };
      expect(handle.output).toEqual(expected);
      // Each stage reported once, across every walk of the body.
      expect(reported.lines).toEqual(["ringing", "in-progress"]);
      expect(world.webhook).toHaveBeenCalledWith(expected);
      // One dial, one model call, across every suspension — and no hang-up: the
      // session ended the call itself.
      expect(world.twilio.calls).toHaveLength(1);
      expect(world.model).toHaveLength(1);
      expect(world.twilio.hangUps).toEqual([]);
    });

    test("a worker that dies after dialling resumes without ringing the phone again", async () => {
      const world = stubWorld();
      const handle = await start({ crashAt: "ring" }); // dies in the first ring poll
      await handle.restart(); // a new worker: the dial is journaled, the poll runs again
      await handle.advanceSleep();
      await handle.signalRun("callEnded", ENDED);

      expect(handle.status).toBe("completed");
      expect(world.twilio.calls).toHaveLength(1);
    });

    test("voicemail is the outcome when the session said it reached a machine", async () => {
      stubWorld({}, "Left a message asking Maria to call back.");
      const handle = await start();
      await handle.advanceSleep();
      await handle.signalRun("callEnded", { ...ENDED, voicemail: true });
      expect(handle.output).toMatchObject({ outcome: "voicemail" });
    });

    test("nobody answering completes as no-answer, with no model call", async () => {
      const world = stubWorld({ status: "no-answer" });
      const reported = installStubReporter();
      const handle = await start();

      // It rang, and was never answered: no `in-progress` was ever reported.
      expect(reported.lines).toEqual(["ringing"]);
      expect(handle.status).toBe("completed");
      expect(handle.output).toMatchObject({ outcome: "no-answer", transcript: [] });
      expect(world.model).toHaveLength(0);
      expect(world.webhook).toHaveBeenCalledOnce();
      // Over already, so there was nothing to hang up.
      expect(world.twilio.hangUps).toEqual([]);
    });

    test("a phone that only ever rings is hung up once the ring budget is spent", async () => {
      const world = stubWorld({ status: "ringing" });
      const handle = await start();
      for (let i = 0; i < RING_BUDGET_MS / RING_POLL_MS; i++) await handle.advanceSleep();
      expect(handle.output).toMatchObject({ outcome: "no-answer" });
      // The run hung up before it gave up: a late pick-up finds no call.
      expect(world.twilio.hangUps).toEqual([world.twilio.calls[0]]);
      expect(world.twilio.calls[0]?.hungUp).toBe("canceled");
    });

    test("a dial Twilio refuses completes as failed, with Twilio's reason", async () => {
      const world = stubWorld({ dial: { status: 400, code: 21_219, message: "unverified" } });
      const handle = await start();

      expect(handle.status).toBe("completed");
      expect(handle.output).toMatchObject({ outcome: "failed", error: expect.any(String) });
      // Not retried: a refusal asks the same way next time.
      expect(world.twilio.calls).toHaveLength(1);
    });

    test("a transcript that never arrives closes the window and hangs up the call", async () => {
      const world = stubWorld();
      const handle = await start();
      await handle.advanceSleep();
      await handle.expireWaits();

      expect(handle.status).toBe("completed");
      expect(handle.output).toMatchObject({
        outcome: "answered",
        error: expect.stringMatching(/transcript/),
      });
      // Still live by the carrier's word, so the run ended it rather than leave it.
      expect(world.twilio.hangUps).toEqual([world.twilio.calls[0]]);
      expect(world.twilio.calls[0]?.hungUp).toBe("completed");
    });
  });
});

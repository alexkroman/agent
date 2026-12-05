// Copyright 2026 the AAI authors. MIT license.

import { afterEach, describe, expect, test } from "vitest";
import { stepFetch } from "./step-fetch.ts";
import { PlaceCallError, stepCallStatus, stepEndCall, stepPlaceCall } from "./step-place-call.ts";
import { type StubPlaceCall, stubPlaceCall } from "./testing-place-call.ts";

const credentials = { accountSid: "AC00000000000000000000000000000001", authToken: "t" };
const dial = {
  carrier: "twilio" as const,
  to: "+15555550177",
  from: "+15555550100",
  agentUrl: "https://caller.example.test",
  credentials,
};

let twilio: StubPlaceCall | undefined;
afterEach(() => twilio?.restore());

describe("stubPlaceCall", () => {
  test("records each dial as the answering session would see it, and answers a call id", async () => {
    twilio = stubPlaceCall();
    const { callId } = await stepPlaceCall({
      ...dial,
      parameters: { call: `c"1<&>` },
      timeLimitS: 120,
    });
    expect(twilio.calls).toEqual([
      {
        callId,
        to: "+15555550177",
        from: "+15555550100",
        webhookUrl: "https://caller.example.test/phone?carrier=twilio",
        parameters: { call: `c"1<&>` },
        timeLimitS: 120,
        ringTimeoutS: 30,
        polls: 0,
        hungUp: undefined,
      },
    ]);
    expect(callId).toMatch(/^CA\d{32}$/);
  });

  test("status reads follow the call, counting polls", async () => {
    twilio = stubPlaceCall({ status: (call) => (call.polls < 3 ? "ringing" : "completed") });
    const { callId } = await stepPlaceCall(dial);
    const seen: string[] = [];
    for (let i = 0; i < 3; i++)
      seen.push(await stepCallStatus({ carrier: "twilio", callId, credentials }));
    expect(seen).toEqual(["ringing", "ringing", "completed"]);
    expect(twilio.calls[0]?.polls).toBe(3);
  });

  test("a hang-up is recorded, and moves the call to canceled or completed", async () => {
    twilio = stubPlaceCall({ status: (call) => (call.polls < 2 ? "ringing" : "in-progress") });
    const ringing = (await stepPlaceCall(dial)).callId;
    const answered = (await stepPlaceCall(dial)).callId;
    await stepCallStatus({ carrier: "twilio", callId: answered, credentials });
    expect(await stepEndCall({ carrier: "twilio", callId: ringing, credentials })).toBe("canceled");
    expect(await stepEndCall({ carrier: "twilio", callId: answered, credentials })).toBe(
      "completed",
    );
    expect(twilio.hangUps.map((call) => [call.callId, call.hungUp])).toEqual([
      [ringing, "canceled"],
      [answered, "completed"],
    ]);
    // Over now: a status read says so, and a second hang-up ends nothing.
    expect(await stepCallStatus({ carrier: "twilio", callId: ringing, credentials })).toBe(
      "canceled",
    );
    expect(await stepEndCall({ carrier: "twilio", callId: ringing, credentials })).toBe("canceled");
    expect(twilio.hangUps).toHaveLength(2);
  });

  test("a call already over is not hung up", async () => {
    twilio = stubPlaceCall({ status: "no-answer" });
    const { callId } = await stepPlaceCall(dial);
    expect(await stepEndCall({ carrier: "twilio", callId, credentials })).toBe("no-answer");
    expect(twilio.hangUps).toEqual([]);
  });

  test("a staged refusal goes through the SDK's own classification", async () => {
    twilio = stubPlaceCall({ dial: { status: 400, code: 21_219 } });
    const err = await stepPlaceCall(dial).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlaceCallError);
    expect(err).toMatchObject({ code: 21_219, retryable: false });
    expect(twilio.calls[0]?.callId).toBeUndefined();
  });

  test("anything else goes to `otherwise`, and with none it is a finding", async () => {
    twilio = stubPlaceCall({ otherwise: () => ({ body: { ok: true } }) });
    expect(await (await stepFetch("https://db.example.test/rows")).json()).toEqual({ ok: true });
    twilio.restore();
    twilio = stubPlaceCall();
    await expect(stepFetch("https://db.example.test/rows")).rejects.toThrow(/no route/);
  });
});

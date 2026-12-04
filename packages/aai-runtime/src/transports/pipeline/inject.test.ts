// Copyright 2026 the AAI authors. MIT license.
// Injected-turn specs: `injectTurn` makes the agent speak with nobody having
// said anything — the verb a durable run finishing needs (see
// `host/workflow-notify.ts`). The instruction reaches the LLM as a user
// message and is never surfaced as a user transcript, exactly as the silence
// nudge's prompt is.

import { describe, expect, test, vi } from "vitest";
import { createFakeLanguageModel, type ScriptedPart } from "../../_pipeline-test-fakes.ts";
import { makeOpts, useVirtualTime } from "../_pipeline-transport-harness.ts";
import { createPipelineTransport } from "./transport.ts";

useVirtualTime();

describe("injectTurn", () => {
  test("takes a turn from an instruction nobody spoke", async () => {
    const llm = createFakeLanguageModel({
      script: [{ type: "text", text: "Your research is done — tulips were mostly fine." }],
    });
    const { opts, callbacks } = makeOpts({ llm });
    const t = createPipelineTransport(opts);
    await t.start();

    void t.injectTurn?.("The research you started has finished. Tell the caller.");

    await vi.waitFor(() => {
      expect(callbacks.reported("reply.completed")).toHaveBeenCalled();
    });
    expect(JSON.stringify(llm.calls[0]?.prompt)).toContain("has finished");
    // Never a user transcript: nobody said this, and a client rendering it as
    // the caller's own words would be a lie about the conversation.
    expect(callbacks.reported("userTranscript.committed")).not.toHaveBeenCalled();
    expect(callbacks.reported("agentTranscript.committed")).toHaveBeenCalledWith({
      type: "agentTranscript.committed",
      text: "Your research is done — tulips were mostly fine.",
    });
    await t.stop();
  });

  test("resolves 'told' once the reply was spoken", async () => {
    const llm = createFakeLanguageModel({
      script: [{ type: "text", text: "Your report is ready." }],
    });
    const { opts } = makeOpts({ llm });
    const t = createPipelineTransport(opts);
    await t.start();

    const outcome = t.injectTurn?.("Their report is ready.");
    await vi.advanceTimersByTimeAsync(5000);

    await expect(outcome).resolves.toBe("told");
    await t.stop();
  });

  test("a failed model call is SILENT, rolled back, and resolves 'failed'", async () => {
    // The production failure (#1704): the gateway 500s through every retry,
    // and the runtime used to apologize with `errorPhrase` for a turn nobody
    // asked for — while `announce()` had already told the app it was handled.
    const outage: ScriptedPart[] = [{ type: "error", error: new Error("Internal Server Error") }];
    // The turn fails; the gateway is back by the app's retry.
    const llm = createFakeLanguageModel({
      steps: [outage, [{ type: "text", text: "Your research is in." }]],
    });
    const { opts, tts, callbacks } = makeOpts({ llm, deadAirCoverMs: 0 });
    const t = createPipelineTransport(opts);
    await t.start();

    const outcome = t.injectTurn?.("The research you started has finished.");
    await vi.advanceTimersByTimeAsync(30_000);

    await expect(outcome).resolves.toBe("failed");
    expect(tts.last()?.textChunks.join("") ?? "").not.toContain("Sorry");
    expect(callbacks.reported("agentTranscript.committed")).not.toHaveBeenCalled();
    // The app retries. The first instruction does not stand in history
    // unanswered ahead of it, so the model sees the news once.
    const retry = t.injectTurn?.("Their research came back: tulips are fine.");
    await vi.advanceTimersByTimeAsync(5000);
    await expect(retry).resolves.toBe("told");
    const prompt = JSON.stringify(llm.calls.at(-1)?.prompt);
    expect(prompt).toContain("tulips are fine");
    expect(prompt).not.toContain("has finished");
    await t.stop();
  });

  test("a caller's own failed turn still hears errorPhrase", async () => {
    const llm = createFakeLanguageModel({
      script: [{ type: "error", error: new Error("Internal Server Error") }],
    });
    const { opts, stt, tts } = makeOpts({ llm, deadAirCoverMs: 0 });
    const t = createPipelineTransport(opts);
    await t.start();
    stt.last()?.fireFinal("are you there?");

    await vi.waitFor(() => {
      expect(tts.last()?.textChunks.join("")).toContain("Sorry, I had a problem");
    });
    await t.stop();
  });

  test("says nothing once the transport has stopped", async () => {
    const llm = createFakeLanguageModel({ script: [{ type: "text", text: "too late" }] });
    const { opts } = makeOpts({ llm });
    const t = createPipelineTransport(opts);
    await t.start();
    await t.stop();

    const outcome = t.injectTurn?.("The research you started has finished.");
    await vi.advanceTimersByTimeAsync(50);

    await expect(outcome).resolves.toBe("dropped");
    // A run that lands while the caller is hanging up is the ordinary race,
    // and the answer is silence rather than a turn on a dead session.
    expect(llm.calls).toHaveLength(0);
  });
});

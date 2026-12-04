// Copyright 2026 the AAI authors. MIT license.
// Injected-turn specs: `injectTurn` makes the agent speak with nobody having
// said anything — the verb a durable run finishing needs (see
// `host/workflow-notify.ts`). The instruction reaches the LLM as a user
// message and is never surfaced as a user transcript, exactly as the silence
// nudge's prompt is.

import { describe, expect, test, vi } from "vitest";
import { createFakeLanguageModel } from "../../_pipeline-test-fakes.ts";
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

  test("resolves TOLD once the reply was spoken", async () => {
    const llm = createFakeLanguageModel({
      script: [{ type: "text", text: "Your report is ready." }],
    });
    const { opts } = makeOpts({ llm });
    const t = createPipelineTransport(opts);
    await t.start();

    await expect(t.injectTurn?.("Their report is ready. Tell them.")).resolves.toBe("told");
    await t.stop();
  });

  test("a FAILED model call resolves FAILED and says nothing in its place", async () => {
    // The production failure: a gateway outage outlasted the bounded retries,
    // the caller heard the `errorPhrase` for a turn they never started, and
    // the app had no way to tell the news was never told.
    const failure = { type: "error", error: new Error("Internal Server Error") } as const;
    const llm = createFakeLanguageModel({
      steps: [[failure], [{ type: "text", text: "Tulips fine." }]],
    });
    const { opts, tts, callbacks } = makeOpts({ llm });
    const t = createPipelineTransport(opts);
    await t.start();

    await expect(t.injectTurn?.("The tulip research finished.")).resolves.toBe("failed");
    // No apology for a question nobody asked.
    expect(tts.last()?.textChunks.join("") ?? "").not.toContain("Sorry, I had a problem");
    expect(callbacks.reported("agentTranscript.committed")).not.toHaveBeenCalled();

    // And the instruction is rolled back, so the retry the caller of
    // `announce` makes is the only copy the model sees.
    const callsBefore = llm.calls.length;
    await expect(t.injectTurn?.("The tulip research finished, again.")).resolves.toBe("told");
    const prompt = JSON.stringify(llm.calls[callsBefore]?.prompt);
    expect(prompt).toContain("finished, again");
    expect(prompt).not.toContain("The tulip research finished.");
    await t.stop();
  });

  test("resolves DROPPED once the transport has stopped", async () => {
    const llm = createFakeLanguageModel({ script: [{ type: "text", text: "too late" }] });
    const { opts } = makeOpts({ llm });
    const t = createPipelineTransport(opts);
    await t.start();
    await t.stop();

    await expect(t.injectTurn?.("The research you started has finished.")).resolves.toBe("dropped");
  });

  test("says nothing once the transport has stopped", async () => {
    const llm = createFakeLanguageModel({ script: [{ type: "text", text: "too late" }] });
    const { opts } = makeOpts({ llm });
    const t = createPipelineTransport(opts);
    await t.start();
    await t.stop();

    void t.injectTurn?.("The research you started has finished.");
    await vi.advanceTimersByTimeAsync(50);

    // A run that lands while the caller is hanging up is the ordinary race,
    // and the answer is silence rather than a turn on a dead session.
    expect(llm.calls).toHaveLength(0);
  });
});

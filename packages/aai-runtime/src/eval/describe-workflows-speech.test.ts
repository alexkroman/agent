// Copyright 2026 the AAI authors. MIT license.
/**
 * `describeWorkflowEval`'s VOICE default: a LIVE suite given no `speech`
 * publishes the real synthesizer, a case's `installStubSpeech` replaces it, and
 * a SCRIPTED suite publishes none.
 *
 * Nothing here dials: the real synthesizer is told an unsupported language,
 * which it refuses before it opens a socket — and that refusal is what tells it
 * apart from the engine's "no synthesizer published" one.
 */

import { agent, workflow } from "@alexkroman1/aai";
import { stepSpeak } from "@alexkroman1/aai/step";
import { installStubSpeech } from "@alexkroman1/aai/testing/vitest";
import { expect, vi } from "vitest";
import { z } from "zod";
import { describeWorkflowEval } from "./describe-workflows.ts";

const speak = workflow({
  input: z.object({ language: z.string() }),
  run: async (input: { language: string }) => {
    const spoken = await stepSpeak("hello there", { voice: "aai-peter", language: input.language });
    return { bytes: spoken.pcm.length };
  },
});

const speaker = agent({
  name: "Speaker App",
  mode: "workflow-app",
  workflows: { speak },
  requiredEnv: ["ASSEMBLYAI_API_KEY"],
});

// Read at COLLECTION time, so stubbed here rather than in a hook.
vi.stubEnv("AAI_EVAL_STUB", "");
vi.stubEnv("ASSEMBLYAI_API_KEY", "live-key-never-sent");

describeWorkflowEval(speaker, (test) => {
  test("a live suite publishes the real synthesizer", async ({ app, mode }) => {
    expect(mode).toBe("live");
    const run = await app.run(speak, { language: "xx-not-a-language" });
    expect(run.status).toBe("failed");
    // The REAL synthesizer's own refusal, not the unpublished slot's.
    expect(run.error).toMatch(/^stepSpeak: /);
    expect(run.error).not.toMatch(/no speech synthesizer|unavailable/i);
  });

  test("a case's stub still replaces it", async ({ app }) => {
    const speech = installStubSpeech({ pcmBytes: 48 });
    const run = await app.run(speak, { language: "en" });
    expect(run.output).toEqual({ bytes: 48 });
    expect(speech.calls).toHaveLength(1);
  });
});

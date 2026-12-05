// Copyright 2026 the AAI authors. MIT license.
/**
 * How one delegated attempt settles — the function both the runner and
 * `stubDelegate` spread into their result. Its complaint is what the runner
 * SENDS BACK to the subagent as the revision request, so the wording is
 * behaviour, not decoration.
 */

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { DEFAULT_EMPTY_ANSWER_COMPLAINT, settleDelegateReply } from "./delegate-shape.ts";
import { speaker } from "./speaker.ts";

const verdict = speaker({
  name: "verdict",
  systemPrompt: "Decide.",
  schema: z.object({ met: z.boolean() }),
});
const pass = () => undefined;

describe("settleDelegateReply", () => {
  it("rejects a blank answer first, asking neither the schema nor the guardrail", async () => {
    const judge = vi.fn(() => "never consulted");
    expect(await settleDelegateReply(verdict, " \n", judge)).toEqual({
      accepted: false,
      complaint: DEFAULT_EMPTY_ANSWER_COMPLAINT,
    });
    expect(judge).not.toHaveBeenCalled();
    const custom = speaker({ name: "w", systemPrompt: "Write.", emptyAnswerComplaint: "Say it." });
    expect(await settleDelegateReply(custom, "", pass)).toEqual({
      accepted: false,
      complaint: "Say it.",
    });
  });

  it("accepts a schema-less subagent's prose with nothing parsed", async () => {
    const plain = speaker({ name: "plain", systemPrompt: "Answer." });
    expect(await settleDelegateReply(plain, "Just prose.", pass)).toEqual({ accepted: true });
  });

  it("parses matching JSON onto `object`, fenced or bare", async () => {
    expect(await settleDelegateReply(verdict, '{"met":true}', pass)).toEqual({
      accepted: true,
      object: { met: true },
    });
    expect(await settleDelegateReply(verdict, '```json\n{"met":false}\n```', pass)).toEqual({
      accepted: true,
      object: { met: false },
    });
  });

  it("asks for JSON when the reply does not parse, and never asks the guardrail", async () => {
    const judge = vi.fn(() => "never consulted");
    const settled = await settleDelegateReply(verdict, "It holds.", judge);
    expect(settled).toEqual({
      accepted: false,
      complaint: expect.stringMatching(/^Answer with JSON only/),
    });
    expect(judge).not.toHaveBeenCalled();
  });

  it("names the schema's own issues when JSON parses but misses the shape", async () => {
    const settled = await settleDelegateReply(verdict, '{"met":"yes"}', pass);
    expect(settled).not.toHaveProperty("object");
    expect(settled.complaint).toMatch(/^Your JSON did not match the required shape: .*met/);
  });

  it("keeps `object` on a guardrail rejection, whose reply DID parse", async () => {
    expect(
      await settleDelegateReply(verdict, '{"met":false}', async () => "cite a source"),
    ).toEqual({
      accepted: false,
      object: { met: false },
      complaint: "cite a source",
    });
  });
});

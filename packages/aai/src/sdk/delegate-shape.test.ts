// Copyright 2026 the AAI authors. MIT license.
/**
 * The shape check both the runner and `stubDelegate` run. Its complaint is
 * what the runner SENDS BACK to the subagent as the revision request, so the
 * wording is behaviour, not decoration.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { checkDelegateShape } from "./delegate-shape.ts";
import { speaker } from "./speaker.ts";

const verdict = speaker({
  name: "verdict",
  systemPrompt: "Decide.",
  schema: z.object({ met: z.boolean() }),
});

describe("checkDelegateShape", () => {
  it("passes a subagent with no schema with nothing parsed, prose and all", async () => {
    const plain = speaker({ name: "plain", systemPrompt: "Answer." });
    expect(await checkDelegateShape(plain, "Just prose.")).toEqual({});
  });

  it("parses matching JSON, fenced or bare", async () => {
    expect(await checkDelegateShape(verdict, '{"met":true}')).toEqual({ value: { met: true } });
    expect(await checkDelegateShape(verdict, '```json\n{"met":false}\n```')).toEqual({
      value: { met: false },
    });
  });

  it("asks for JSON when the reply does not parse", async () => {
    const shape = await checkDelegateShape(verdict, "It holds.");
    expect(shape).not.toHaveProperty("value");
    expect(shape.issue).toMatch(/^Answer with JSON only/);
  });

  it("names the schema's own issues when JSON parses but misses the shape", async () => {
    const shape = await checkDelegateShape(verdict, '{"met":"yes"}');
    expect(shape).not.toHaveProperty("value");
    expect(shape.issue).toMatch(/^Your JSON did not match the required shape: .*met/);
  });
});

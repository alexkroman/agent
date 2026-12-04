// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { GenerateSchemaMismatchError } from "../generate.ts";
import { isRoutedGenerateScript, routedGenerate } from "./_stub-generate.ts";

describe("isRoutedGenerateScript", () => {
  test("a string or an array is positional; an object is routed", () => {
    expect(isRoutedGenerateScript("line")).toBe(false);
    expect(isRoutedGenerateScript(["a", { text: "b" }])).toBe(false);
    expect(isRoutedGenerateScript({ reply: "x" })).toBe(true);
    expect(isRoutedGenerateScript({ routes: {} })).toBe(true);
  });
});

describe("routedGenerate", () => {
  const generate = routedGenerate({
    routes: {
      grader: (call) => ({ object: { pass: call.prompt === "good" } }),
      json: '{"pass":true}',
      prose: "not json",
      answerer: "the answer",
    },
  });

  test("answers each call by its system prompt", async () => {
    await expect(generate({ system: "answerer", prompt: "q" })).resolves.toEqual({
      text: "the answer",
    });
    const schema = z.object({ pass: z.boolean() });
    await expect(generate({ system: "grader", prompt: "good", schema })).resolves.toEqual({
      text: '{"pass":true}',
      object: { pass: true },
    });
    await expect(generate({ system: "grader", prompt: "bad", schema })).resolves.toMatchObject({
      object: { pass: false },
    });
  });

  test("a bare string answering a schema call is read as the model's JSON", async () => {
    const schema = z.object({ pass: z.boolean() });
    await expect(generate({ system: "json", prompt: "q", schema })).resolves.toMatchObject({
      object: { pass: true },
    });
    await expect(generate({ system: "prose", prompt: "q", schema })).rejects.toBeInstanceOf(
      GenerateSchemaMismatchError,
    );
  });

  test("a reply the schema rejects is a schema mismatch, not a typed lie", async () => {
    const schema = z.object({ pass: z.string() });
    await expect(generate({ system: "grader", prompt: "good", schema })).rejects.toBeInstanceOf(
      GenerateSchemaMismatchError,
    );
  });

  test("an unrouted system prompt rejects, naming it", async () => {
    await expect(generate({ system: "who", prompt: "q" })).rejects.toThrow(/no route.*"who"/);
  });
});

// Copyright 2026 the AAI authors. MIT license.
// `toolOutcomeOf`, `classifyToolResult` and `toolCompletedBody`: how a
// `tool.completed` says how its call ended, and how a reader gets it back.

import { describe, expect, test } from "vitest";
import { serializeToolFailure } from "./_tool-failure-wire.ts";
import { classifyToolResult, toolCompletedBody } from "./_tool-outcome.ts";
import { MAX_TOOL_RESULT_CHARS } from "./constants.ts";
import { toolOutcomeOf } from "./tool-outcome.ts";

describe("classifyToolResult", () => {
  test.each([
    ['{"order":"#W1"}', "ok"],
    ["plain text answer", "ok"],
    ['{"error":"no such order"}', "failed"],
    ["Error: upstream returned 502", "failed"],
    [serializeToolFailure("Not in this state.", "dialog"), "refused"],
    [serializeToolFailure("Billing is speaking.", "persona"), "refused"],
    [serializeToolFailure("Already failed.", "repeated_failure"), "refused"],
    [serializeToolFailure("Unknown tool: x", "unknown_tool"), "invalid"],
    [serializeToolFailure("Invalid arguments", "invalid_arguments"), "invalid"],
    [serializeToolFailure("cancelled before it ran", "cancelled"), "cancelled"],
  ])("%s → %s", (result, outcome) => {
    expect(classifyToolResult(result)).toBe(outcome);
  });
});

describe("toolCompletedBody", () => {
  test("names the call, classifies the result, and leaves truncated off when nothing was cut", () => {
    expect(toolCompletedBody({ toolCallId: "c1", toolName: "look", result: "{}" })).toEqual({
      type: "tool.completed",
      toolCallId: "c1",
      toolName: "look",
      result: "{}",
      outcome: "ok",
    });
  });

  test("a given outcome wins over the classification", () => {
    const body = toolCompletedBody({
      toolCallId: "c1",
      toolName: "look",
      result: serializeToolFailure("Maximum tool steps reached."),
      outcome: "refused",
    });
    expect(body.outcome).toBe("refused");
  });

  test("classifies the WHOLE result, then caps it and says so", () => {
    const result = JSON.stringify({ error: "x".repeat(MAX_TOOL_RESULT_CHARS) });
    const body = toolCompletedBody({ toolCallId: "c1", toolName: "look", result });
    expect(body.outcome).toBe("failed");
    expect(body.truncated).toBe(true);
    expect(body.result.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS);
  });
});

describe("toolOutcomeOf", () => {
  test("an ok result is parsed and taken out of a dialog envelope", () => {
    expect(
      toolOutcomeOf({
        result: JSON.stringify({ state: "serving.readingBack", done: false, result: { a: 1 } }),
        outcome: "ok",
      }),
    ).toEqual({ outcome: "ok", value: { a: 1 }, error: undefined });
  });

  test("an ok result that is not JSON comes back as the string", () => {
    expect(toolOutcomeOf({ result: "72F", outcome: "ok" })).toEqual({
      outcome: "ok",
      value: "72F",
      error: undefined,
    });
  });

  test("a failure or refusal hands back the sentence the model read", () => {
    expect(
      toolOutcomeOf({ result: serializeToolFailure("Not here.", "dialog"), outcome: "refused" }),
    ).toEqual({ outcome: "refused", value: undefined, error: "Not here." });
    expect(toolOutcomeOf({ result: "unavailable tool", outcome: "invalid" })).toEqual({
      outcome: "invalid",
      value: undefined,
      error: "unavailable tool",
    });
  });

  test("an event from before `outcome` existed is classified off its result", () => {
    expect(toolOutcomeOf({ result: serializeToolFailure("Not here.", "dialog") }).outcome).toBe(
      "refused",
    );
    expect(toolOutcomeOf({ result: '{"error":"nope"}' })).toEqual({
      outcome: "failed",
      value: undefined,
      error: "nope",
    });
    expect(toolOutcomeOf({ result: '{"result":{"order":"#W1"}}' }).value).toEqual({
      result: { order: "#W1" },
    });
  });
});

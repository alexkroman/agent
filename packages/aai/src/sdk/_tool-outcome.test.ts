// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { classifyToolResult, toolCompletedBody } from "./_tool-outcome.ts";
import { MAX_TOOL_RESULT_CHARS } from "./constants.ts";

describe("classifyToolResult", () => {
  test("maps a refusal by its reason", () => {
    expect(classifyToolResult('{"error":"x","reason":"cancelled"}')).toBe("cancelled");
    expect(classifyToolResult('{"error":"x","reason":"unknown_tool"}')).toBe("invalid");
    expect(classifyToolResult('{"error":"x","reason":"invalid_arguments"}')).toBe("invalid");
    expect(classifyToolResult('{"error":"x","reason":"dialog"}')).toBe("refused");
  });

  test("a ToolFailure or an Error string is failed; anything else is ok", () => {
    expect(classifyToolResult('{"error":"nope"}')).toBe("failed");
    expect(classifyToolResult("Error: boom")).toBe("failed");
    expect(classifyToolResult('{"rows":[]}')).toBe("ok");
    expect(classifyToolResult("plain text")).toBe("ok");
  });
});

describe("toolCompletedBody", () => {
  test("carries the name and the classified outcome, uncut", () => {
    const body = toolCompletedBody({ toolCallId: "c1", toolName: "pay", result: '{"ok":true}' });
    expect(body).toEqual({
      type: "tool.completed",
      toolCallId: "c1",
      toolName: "pay",
      result: '{"ok":true}',
      outcome: "ok",
    });
  });

  test("an explicit outcome wins, and a capped result is marked truncated", () => {
    const long = JSON.stringify({ error: "x".repeat(MAX_TOOL_RESULT_CHARS) });
    const body = toolCompletedBody({
      toolCallId: "c2",
      toolName: "t",
      result: long,
      outcome: "refused",
    });
    expect(body.outcome).toBe("refused");
    expect(body.truncated).toBe(true);
    expect(body.result.length).toBeLessThan(long.length);
    // Classified whole, before the cap: a cut result would no longer parse.
    expect(toolCompletedBody({ toolCallId: "c3", toolName: "t", result: long }).outcome).toBe(
      "failed",
    );
  });
});

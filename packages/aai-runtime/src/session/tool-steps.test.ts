// Copyright 2026 the AAI authors. MIT license.
// `runToolStep`, through `createSessionCore`: a settled call's result waits for
// its reply's `reply.done` to reach the transport, the provider reads a record
// collection as rows while the event keeps the tool's own string, and a
// barged-in reply's late result is never routed into the next one.

import { describe, expect, test, vi } from "vitest";
import { makeConfig } from "../_agent-test-utils.ts";
import { flush } from "../_timing-test-utils.ts";
import { makeCore } from "./_core-harness.ts";

describe("createSessionCore — tool call pending results", () => {
  test("tool_call executes, tool_call_done fires, reply_done forwards results to transport", async () => {
    const executeTool = vi.fn(async () => "tool-output");
    const { core, sink, transport } = makeCore({ executeTool });
    await core.start();
    core.onReplyStarted("r1");
    core.report({ type: "tool.called", toolCallId: "cid", toolName: "my_tool", args: {} });
    await flush();
    core.report({ type: "reply.completed" });
    await vi.waitFor(() =>
      expect(transport.sendToolResult).toHaveBeenCalledWith("cid", "tool-output"),
    );
    expect(sink.events).toContainEqual(expect.objectContaining({ type: "tool.completed" }));
  });

  test("the provider reads a record collection as rows; the tool.completed event keeps the tool's own string", async () => {
    const raw = JSON.stringify([
      { id: "1", ok: true },
      { id: "2", ok: false },
      { id: "3", ok: true },
    ]);
    const { core, sink, transport } = makeCore({ executeTool: vi.fn(async () => raw) });
    await core.start();
    core.onReplyStarted("r1");
    core.report({ type: "tool.called", toolCallId: "cid", toolName: "my_tool", args: {} });
    await flush();
    core.report({ type: "reply.completed" });
    const rows =
      "3 records (key column: index; ok: 2 true, 1 false): index | id | ok\n0 | 1 | true\n1 | 2 | false\n2 | 3 | true";
    await vi.waitFor(() => expect(transport.sendToolResult).toHaveBeenCalledWith("cid", rows));
    expect(sink.events).toContainEqual(
      expect.objectContaining({ type: "tool.completed", result: raw }),
    );
  });

  test("a barged-in reply's late tool result is not forwarded to the next reply", async () => {
    const slow = Promise.withResolvers<string>();
    const executeTool = vi.fn(() => slow.promise);
    const { core, transport } = makeCore({ executeTool });
    await core.start();

    // Reply r1 issues a slow tool and completes its turn (done is queued
    // behind the pending tool).
    core.onReplyStarted("r1");
    core.report({ type: "tool.called", toolCallId: "cid1", toolName: "slow", args: {} });
    core.report({ type: "reply.completed" });

    // Barge-in cancels r1; a new reply r2 starts.
    core.report({ type: "reply.cancelled" });
    core.onReplyStarted("r2");

    // r1's tool finally resolves — its result belongs to the cancelled reply
    // and must not be routed into r2.
    slow.resolve("slow-output");
    await flush();
    core.report({ type: "reply.completed" });
    await flush();

    expect(transport.sendToolResult).not.toHaveBeenCalledWith("cid1", "slow-output");
  });
});

describe("createSessionCore — every tool.completed names the call and how it ended", () => {
  /** The session's `tool.completed` events, by call id. */
  function completions(sink: ReturnType<typeof makeCore>["sink"]) {
    return sink.events.flatMap((e) => (e.type === "tool.completed" ? [e] : []));
  }

  test("a result is ok, a returned failure failed, a gate's refusal refused", async () => {
    const results: Record<string, string> = {
      a: '{"order":"#W1"}',
      b: '{"error":"no such order"}',
      c: '{"error":"Not in this state.","reason":"dialog"}',
    };
    const executeTool = vi.fn(async (name: string) => results[name] ?? "");
    const { core, sink } = makeCore({ executeTool });
    await core.start();
    core.onReplyStarted("r1");
    for (const name of ["a", "b", "c"]) {
      core.report({ type: "tool.called", toolCallId: `c_${name}`, toolName: name, args: {} });
    }
    await flush();
    expect(completions(sink).map((e) => [e.toolCallId, e.toolName, e.outcome])).toEqual([
      ["c_a", "a", "ok"],
      ["c_b", "b", "failed"],
      ["c_c", "c", "refused"],
    ]);
  });

  test("an executor rejection completes as failed", async () => {
    const executeTool = vi.fn(async () => {
      throw new Error("credential missing");
    });
    const { core, sink } = makeCore({ executeTool });
    await core.start();
    core.onReplyStarted("r1");
    core.report({ type: "tool.called", toolCallId: "cid", toolName: "pay", args: {} });
    await flush();
    expect(completions(sink)).toEqual([
      expect.objectContaining({
        toolCallId: "cid",
        toolName: "pay",
        outcome: "failed",
        result: "credential missing",
      }),
    ]);
  });

  test("the maxSteps refusal emits the SAME failure the model received, as refused", async () => {
    const executeTool = vi.fn(async () => "ok");
    const { core, sink, transport } = makeCore({
      executeTool,
      agentConfig: makeConfig({ maxSteps: 1 }),
    });
    await core.start();
    core.onReplyStarted("r1");
    core.report({ type: "tool.called", toolCallId: "c1", toolName: "look", args: {} });
    core.report({ type: "tool.called", toolCallId: "c2", toolName: "look", args: {} });
    await flush();
    core.report({ type: "reply.completed" });
    await vi.waitFor(() => expect(transport.sendToolResult).toHaveBeenCalledTimes(2));
    const toModel = vi.mocked(transport.sendToolResult).mock.calls.find(([id]) => id === "c2")?.[1];
    expect(toModel).toContain("Maximum tool steps reached");
    const refused = completions(sink).find((e) => e.toolCallId === "c2");
    expect(refused).toMatchObject({ toolName: "look", outcome: "refused", result: toModel });
    expect(executeTool).toHaveBeenCalledOnce();
  });
});

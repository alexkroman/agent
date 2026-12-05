// @vitest-environment jsdom

import type { StandardSchemaV1 } from "@alexkroman1/aai";
import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createMockSessionCore, renderHookWithSession, tick } from "./_react-test-utils.ts";
import {
  lastSocket,
  type MockWebSocket,
  MockWebSocketConstructor,
  makeConfig,
  resetLastSocket,
} from "./_session-core-test-utils.ts";
import { useEvent, useToolCallStart, useToolResult } from "./hooks.ts";
import { createBrowserSession } from "./session/index.ts";
import type { ToolCallInfo } from "./types.ts";

function createMockCore(toolCalls: ToolCallInfo[] = []) {
  return createMockSessionCore({ state: "ready", toolCalls, started: true });
}

function makeToolCall(overrides: Partial<ToolCallInfo> = {}): ToolCallInfo {
  return {
    callId: "tc-1",
    name: "test_tool",
    args: {},
    status: "done",
    result: JSON.stringify({ ok: true }),
    seq: 1,
    afterMessageId: -1,
    ...overrides,
  };
}

describe("useToolResult", () => {
  it("fires callback for completed tool call matching name", () => {
    const core = createMockCore([makeToolCall({ name: "add_pizza" })]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolResult("add_pizza", cb), core);
    expect(cb).toHaveBeenCalledOnce();
    expect(cb.mock.calls[0]?.at(0)).toEqual({ ok: true });
  });

  it("does not fire for non-matching tool name", () => {
    const core = createMockCore([makeToolCall({ name: "other_tool" })]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolResult("add_pizza", cb), core);
    expect(cb).not.toHaveBeenCalled();
  });

  it("fires only once per callId (deduplication)", () => {
    const tc = makeToolCall({ callId: "tc-1" });
    const core = createMockCore([tc]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolResult("test_tool", cb), core);
    expect(cb).toHaveBeenCalledOnce();
    act(() => core.update({ toolCalls: [tc] }));
    expect(cb).toHaveBeenCalledOnce();
  });

  it("fires for all tools when no name filter", () => {
    const core = createMockCore([
      makeToolCall({ callId: "tc-1", name: "tool_a", seq: 1 }),
      makeToolCall({ callId: "tc-2", name: "tool_b", seq: 2 }),
    ]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolResult(cb), core);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it("does not fire for pending tool calls", () => {
    const core = createMockCore([makeToolCall({ status: "pending", result: undefined })]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolResult("test_tool", cb), core);
    expect(cb).not.toHaveBeenCalled();
  });

  it("fires when a pending tool call later completes", () => {
    const pending = makeToolCall({ status: "pending", result: undefined });
    const core = createMockCore([pending]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolResult("test_tool", cb), core);
    expect(cb).not.toHaveBeenCalled();

    act(() => core.update({ toolCalls: [{ ...pending, status: "done", result: '{"ok":true}' }] }));
    expect(cb).toHaveBeenCalledOnce();

    // No re-fire once the watermark has passed the completed call.
    act(() => core.update({ toolCalls: [{ ...pending, status: "done", result: '{"ok":true}' }] }));
    expect(cb).toHaveBeenCalledOnce();
  });

  it("handles out-of-order completion without re-firing", () => {
    const first = makeToolCall({ callId: "tc-1", seq: 1, status: "pending", result: undefined });
    const second = makeToolCall({ callId: "tc-2", seq: 2, status: "done" });
    const core = createMockCore([first, second]);
    const cb = vi.fn();
    // tc-2 completed while tc-1 (inserted earlier) is still pending.
    renderHookWithSession(() => useToolResult(cb), core);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb.mock.calls[0]?.at(2)).toMatchObject({ callId: "tc-2" });

    // tc-1 completes later — fires exactly once, tc-2 does not re-fire.
    act(() => core.update({ toolCalls: [{ ...first, status: "done", result: "{}" }, second] }));
    expect(cb).toHaveBeenCalledTimes(2);
    expect(cb.mock.calls[1]?.at(2)).toMatchObject({ callId: "tc-1" });

    act(() => core.update({ toolCalls: [{ ...first, status: "done", result: "{}" }, second] }));
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it("resets dedup state when the tool call list empties (session reset)", () => {
    const tc = makeToolCall();
    const core = createMockCore([tc]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolResult("test_tool", cb), core);
    expect(cb).toHaveBeenCalledOnce();

    act(() => core.update({ toolCalls: [] }));
    act(() => core.update({ toolCalls: [tc] }));
    expect(cb).toHaveBeenCalledTimes(2);
  });
});

describe("useToolCallStart", () => {
  it("fires callback for pending tool call matching name", () => {
    const core = createMockCore([
      makeToolCall({ callId: "tc-1", name: "search", status: "pending", result: undefined }),
    ]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolCallStart("search", cb), core);
    expect(cb).toHaveBeenCalledOnce();
  });

  it("fires for all tools when no name filter", () => {
    const core = createMockCore([
      makeToolCall({ callId: "tc-1", name: "a", status: "pending", result: undefined, seq: 1 }),
      makeToolCall({ callId: "tc-2", name: "b", status: "pending", result: undefined, seq: 2 }),
    ]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolCallStart(cb), core);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it("does not fire for a tool call first seen already done", () => {
    const core = createMockCore([makeToolCall({ status: "done" })]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolCallStart(cb), core);
    expect(cb).not.toHaveBeenCalled();
  });

  it("fires when a call first appears already done in a live update (coalesced frames)", () => {
    // tool_call + tool_call_done can land in one commit: the call is first
    // seen with status "done", but it still *started* during this session,
    // so the start hook must fire (exactly once).
    const core = createMockCore([]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolCallStart(cb), core);
    expect(cb).not.toHaveBeenCalled();

    const done = makeToolCall({ status: "done" });
    act(() => core.update({ toolCalls: [done] }));
    expect(cb).toHaveBeenCalledOnce();
    expect(cb.mock.calls[0]?.at(0)).toMatchObject({ callId: "tc-1" });

    // No re-fire on a later snapshot containing the same call.
    act(() => core.update({ toolCalls: [done] }));
    expect(cb).toHaveBeenCalledOnce();
  });

  it("fires once per callId even as status changes", () => {
    const pending = makeToolCall({ status: "pending", result: undefined });
    const core = createMockCore([pending]);
    const cb = vi.fn();
    renderHookWithSession(() => useToolCallStart(cb), core);
    expect(cb).toHaveBeenCalledOnce();

    act(() => core.update({ toolCalls: [{ ...pending, status: "done", result: "{}" }] }));
    expect(cb).toHaveBeenCalledOnce();
  });
});

describe("tool-call hooks across history.restored (#1840)", () => {
  // Over a REAL session: the bug is between the hooks' seq watermark and the
  // numbering the message handlers mint, so a mock core cannot show it.
  afterEach(() => resetLastSocket());

  function frame(socket: MockWebSocket | null, msg: Record<string, unknown>): void {
    act(() => socket?.simulateMessage(JSON.stringify(msg)));
  }

  function callAndComplete(socket: MockWebSocket | null, id: string): void {
    frame(socket, { type: "tool.called", toolCallId: id, toolName: "recommend", args: {} });
    frame(socket, { type: "tool.completed", toolCallId: id, result: '{"ok":true}' });
  }

  it("still fires both hooks for a new call after a restore with fewer calls", () => {
    sessionStorage.clear();
    resetLastSocket();
    const core = createBrowserSession({
      platformUrl: "ws://localhost:3000",
      WebSocket: MockWebSocketConstructor,
    });
    onTestFinished(() => core.disconnect());
    core.connect();
    const socket = lastSocket;
    socket?.simulateOpen();
    socket?.simulateMessage(makeConfig());

    const started = vi.fn();
    const results = vi.fn();
    renderHookWithSession(() => {
      useToolCallStart("recommend", started);
      useToolResult("recommend", results);
    }, core);

    for (const id of ["a1", "a2", "a3", "a4", "a5"]) callAndComplete(socket, id);
    frame(socket, { type: "session.reset" });
    callAndComplete(socket, "b1");
    callAndComplete(socket, "b2");
    expect(started).toHaveBeenCalledTimes(7);
    expect(results).toHaveBeenCalledTimes(7);

    // A reconnect: the server restores only the two calls since the reset.
    frame(socket, {
      type: "history.restored",
      messages: [],
      toolCalls: ["b1", "b2"].map((callId) => ({
        callId,
        name: "recommend",
        args: {},
        status: "done",
        result: '{"ok":true}',
        afterMessageIndex: -1,
      })),
    });
    // Calls the hooks already fired for do not fire again.
    expect(started).toHaveBeenCalledTimes(7);
    expect(results).toHaveBeenCalledTimes(7);

    frame(socket, { type: "tool.called", toolCallId: "c1", toolName: "recommend", args: {} });
    expect(started).toHaveBeenCalledTimes(8);
    expect(started.mock.calls[7]?.at(0)).toMatchObject({ callId: "c1" });
    frame(socket, { type: "tool.completed", toolCallId: "c1", result: '{"n":1}' });
    expect(results).toHaveBeenCalledTimes(8);
    expect(results.mock.calls[7]?.at(0)).toEqual({ n: 1 });
  });
});

describe("useEvent", () => {
  it("fires callback for matching custom_event", () => {
    const core = createMockCore();
    act(() =>
      core.update({ customEvents: [{ id: 1, event: "score_update", data: { score: 42 } }] }),
    );
    const cb = vi.fn();
    renderHookWithSession(() => useEvent("score_update", cb), core);
    expect(cb).toHaveBeenCalledOnce();
    expect(cb.mock.calls[0]?.at(0)).toEqual({ score: 42 });
  });

  it("ignores non-matching events", () => {
    const core = createMockCore();
    act(() =>
      core.update({ customEvents: [{ id: 1, event: "other_event", data: { foo: "bar" } }] }),
    );
    const cb = vi.fn();
    renderHookWithSession(() => useEvent("score_update", cb), core);
    expect(cb).not.toHaveBeenCalled();
  });

  it("does not re-fire for already-seen events", () => {
    const core = createMockCore();
    act(() =>
      core.update({ customEvents: [{ id: 1, event: "score_update", data: { score: 1 } }] }),
    );
    const cb = vi.fn();
    renderHookWithSession(() => useEvent("score_update", cb), core);
    expect(cb).toHaveBeenCalledOnce();
    // Add a second event — only the new one should fire
    act(() =>
      core.update({
        customEvents: [
          { id: 1, event: "score_update", data: { score: 1 } },
          { id: 2, event: "score_update", data: { score: 2 } },
        ],
      }),
    );
    expect(cb).toHaveBeenCalledTimes(2);
    expect(cb.mock.calls[1]?.at(0)).toEqual({ score: 2 });
  });

  it("resets the watermark when the event list empties (session reset)", () => {
    const core = createMockCore();
    act(() => core.update({ customEvents: [{ id: 1, event: "score_update", data: { n: 1 } }] }));
    const cb = vi.fn();
    renderHookWithSession(() => useEvent("score_update", cb), core);
    expect(cb).toHaveBeenCalledOnce();

    act(() => core.update({ customEvents: [] }));
    // A fresh session may reuse low ids — they must fire again after a reset.
    act(() => core.update({ customEvents: [{ id: 1, event: "score_update", data: { n: 2 } }] }));
    expect(cb).toHaveBeenCalledTimes(2);
    expect(cb.mock.calls[1]?.at(0)).toEqual({ n: 2 });
  });
});

/** A Standard Schema built by hand (zod is not a dependency here): `{ score: number }`. */
function scoreSchema(async = false): StandardSchemaV1<unknown, { score: number }> {
  const check = (value: unknown) =>
    typeof value === "object" &&
    value !== null &&
    "score" in value &&
    typeof value.score === "number"
      ? { value: { score: value.score } }
      : { issues: [{ message: "expected { score: number }" }] };
  return {
    "~standard": {
      version: 1,
      vendor: "hand-built",
      validate: (value) => (async ? Promise.resolve(check(value)) : check(value)),
    },
  };
}

describe("useEvent with a schema", () => {
  it("delivers data that matches, typed as the schema's output", () => {
    const core = createMockCore();
    const scores: number[] = [];
    renderHookWithSession(
      () => useEvent("score_update", scoreSchema(), (d) => scores.push(d.score)),
      core,
    );
    act(() =>
      core.update({ customEvents: [{ id: 1, event: "score_update", data: { score: 42 } }] }),
    );
    expect(scores).toEqual([42]);
  });

  it("drops data that does not match, warning once per hook", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const core = createMockCore();
    const cb = vi.fn();
    renderHookWithSession(() => useEvent("score_update", scoreSchema(), cb), core);
    act(() =>
      core.update({
        customEvents: [
          { id: 1, event: "score_update", data: { score: "high" } },
          { id: 2, event: "score_update", data: null },
          { id: 3, event: "score_update", data: { score: 7 } },
        ],
      }),
    );
    expect(cb.mock.calls).toEqual([[{ score: 7 }]]);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toMatch(
      /useEvent\("score_update"\).*expected \{ score: number \}/,
    );
  });

  it("awaits an async validator", async () => {
    const core = createMockCore();
    const cb = vi.fn();
    renderHookWithSession(() => useEvent("score_update", scoreSchema(true), cb), core);
    await act(async () => {
      core.update({ customEvents: [{ id: 1, event: "score_update", data: { score: 1 } }] });
      await tick();
    });
    expect(cb.mock.calls).toEqual([[{ score: 1 }]]);
  });

  it("delivers async results in ARRIVAL order, however long each check takes", async () => {
    // The first event's check settles LAST; the callback must still see it first.
    const pending: ((r: { value: unknown }) => void)[] = [];
    const schema = manualSchema(
      (data) => new Promise((resolve) => pending.push(() => resolve({ value: data }))),
    );
    const core = createMockCore();
    const cb = vi.fn();
    renderHookWithSession(() => useEvent("score_update", schema, cb), core);
    act(() =>
      core.update({
        customEvents: [
          { id: 1, event: "score_update", data: "first" },
          { id: 2, event: "score_update", data: "second" },
        ],
      }),
    );
    await act(async () => {
      pending[1]?.({ value: undefined });
      await tick();
      pending[0]?.({ value: undefined });
      await tick();
    });
    expect(cb.mock.calls).toEqual([["first"], ["second"]]);
  });

  it("delivers nothing after unmount, for a check still in flight", async () => {
    let settle: (() => void) | undefined;
    const schema = manualSchema(
      (data) =>
        new Promise((resolve) => {
          settle = () => resolve({ value: data });
        }),
    );
    const core = createMockCore();
    const cb = vi.fn();
    const { unmount } = renderHookWithSession(() => useEvent("score_update", schema, cb), core);
    act(() => core.update({ customEvents: [{ id: 1, event: "score_update", data: 1 }] }));
    unmount();
    await act(async () => {
      settle?.();
      await tick();
    });
    expect(cb).not.toHaveBeenCalled();
  });

  it("treats a validator that THROWS or REJECTS as a failure: dropped, warned, batch goes on", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const schema = manualSchema((data) => {
      if (data === "throw") throw new Error("validator blew up");
      if (data === "reject") return Promise.reject(new Error("async refine failed"));
      return { value: data };
    });
    const core = createMockCore();
    const cb = vi.fn();
    renderHookWithSession(() => useEvent("score_update", schema, cb), core);
    await act(async () => {
      core.update({
        customEvents: [
          { id: 1, event: "score_update", data: "throw" },
          { id: 2, event: "score_update", data: "ok" },
        ],
      });
      await tick();
    });
    expect(cb.mock.calls).toEqual([["ok"]]);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/could not be validated: validator blew up/);

    // A rejection is reported the same way rather than escaping unhandled.
    warn.mockClear();
    const other = createMockCore();
    renderHookWithSession(() => useEvent("score_update", schema, cb), other);
    await act(async () => {
      other.update({ customEvents: [{ id: 1, event: "score_update", data: "reject" }] });
      await tick();
    });
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/could not be validated: async refine failed/);
  });

  it("warns once per EVENT NAME, so a hook that switches names warns again", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    const core = createMockCore();
    const { rerender } = renderHookWithSession(
      ({ name }: { name: string }) => useEvent(name, scoreSchema(), vi.fn()),
      core,
      { initialProps: { name: "a" } },
    );
    act(() => core.update({ customEvents: [{ id: 1, event: "a", data: null }] }));
    rerender({ name: "b" });
    act(() =>
      core.update({
        customEvents: [
          { id: 1, event: "a", data: null },
          { id: 2, event: "b", data: null },
        ],
      }),
    );
    expect(warn.mock.calls.map((call) => String(call[0]).slice(0, 13))).toEqual([
      'useEvent("a")',
      'useEvent("b")',
    ]);
  });
});

/** A Standard Schema whose `validate` is the spec's own. */
function manualSchema(
  validate: (data: unknown) => { value: unknown } | Promise<{ value: unknown }>,
): StandardSchemaV1 {
  return { "~standard": { version: 1, vendor: "manual", validate } };
}

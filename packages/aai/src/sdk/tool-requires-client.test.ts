// Copyright 2026 the AAI authors. MIT license.

import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { createToolContext } from "./_testing-context.ts";
import { tool } from "./define.ts";
import { setSessionClient } from "./session-client.ts";
import { runTool } from "./testing-tools.ts";
import { toolset } from "./toolset.ts";

function rememberTool(requiresClient: true | string) {
  const body = vi.fn((args: { fact: string }, _ctx: unknown, client: { clientId: string }) => ({
    saved: args.fact,
    for: client.clientId,
  }));
  const def = tool({
    description: "Remember a fact",
    inputSchema: z.object({ fact: z.string() }),
    requiresClient,
    execute: (args, ctx, client) => body(args, ctx, client),
  });
  return { def, body };
}

describe("tool({ requiresClient })", () => {
  test("refuses a session with no client id before the body runs, with the SDK's sentence", () => {
    const { def, body } = rememberTool(true);
    const result = def.execute({ fact: "tea" }, createToolContext());
    expect(result).toEqual({
      error: expect.stringMatching(/device with its own id/),
      reason: "no_client",
    });
    expect(body).not.toHaveBeenCalled();
  });

  test("a string requirement is the sentence the model reads", () => {
    const { def } = rememberTool("This only works when you're signed in.");
    expect(def.execute({ fact: "tea" }, createToolContext())).toEqual({
      error: "This only works when you're signed in.",
      reason: "no_client",
    });
  });

  test("passes { clientId } as the third argument when the session has one", () => {
    const { def, body } = rememberTool(true);
    const ctx = createToolContext({ clientId: "kitchen" });
    expect(def.execute({ fact: "tea" }, ctx)).toEqual({ saved: "tea", for: "kitchen" });
    expect(body).toHaveBeenCalledWith({ fact: "tea" }, ctx, { clientId: "kitchen" });
  });

  test("the returned def carries no requirement field — the check is in its execute", () => {
    const { def } = rememberTool(true);
    expect("requiresClient" in def).toBe(false);
    expect(def.description).toBe("Remember a fact");
  });

  test("without requiresClient, tool() is the identity", () => {
    const def = { description: "Echo", execute: () => "hi" };
    expect(tool(def)).toBe(def);
  });

  test("runTool honours it: refused without a client, run with createToolContext({ clientId })", async () => {
    const { def } = rememberTool("Sign in first.");
    expect(await runTool(def, { fact: "tea" })).toEqual({
      error: "Sign in first.",
      reason: "no_client",
    });
    expect(await runTool(def, { fact: "tea" }, createToolContext({ clientId: "porch" }))).toEqual({
      saved: "tea",
      for: "porch",
    });
  });

  test("a toolset runs it the same way, keyed by the live session's client", async () => {
    const { def } = rememberTool(true);
    const set = toolset("files", { remember: def });
    setSessionClient("sess-requires-client", "hall");
    const ctx = createToolContext({ sessionId: "sess-requires-client" });
    expect(set.gate("remember", ctx)).toBeUndefined();
    expect(await set.execute("remember", { fact: "tea" }, ctx)).toEqual({
      saved: "tea",
      for: "hall",
    });
    expect(await set.execute("remember", { fact: "tea" }, createToolContext())).toMatchObject({
      reason: "no_client",
    });
  });
});

// Copyright 2026 the AAI authors. MIT license.
/**
 * Specs for the published subagent harness: that it drives the REAL runner (a
 * gated tool's refusal reaches the model as a tool result, arguments are
 * validated, the parent env reaches the tools, a nested delegate is refused,
 * a guardrail revision reads the next script entry) and that the projection
 * joins each call with its result across attempts.
 */

import { speaker, tool, toolFailure } from "@alexkroman1/aai";
import { describe, expect, test } from "vitest";
import { z } from "zod";
import { NESTED_DELEGATE_MESSAGE } from "../subagent.ts";
import { runSubagent } from "./run-subagent.ts";

/** A gate in the shape of a read-only cut: reads pass, anything else is refused. */
const READS = new Set(["GMAIL_FETCH_EMAILS"]);
const execute = tool({
  description: "Run actions",
  inputSchema: z.object({ slugs: z.array(z.string()) }),
  execute: ({ slugs }) => {
    const refused = slugs.filter((s) => !READS.has(s));
    return refused.length > 0
      ? toolFailure(`${refused.join(", ")} isn't a read, and no change was confirmed.`)
      : { ran: slugs };
  },
});

describe("runSubagent", () => {
  test("reports each tool call WITH its result — a gate's refusal included", async () => {
    const triage = speaker({ name: "triage", systemPrompt: "Read only.", tools: { execute } });

    const run = await runSubagent(triage, "Reply to Ana.", {
      script: [
        { toolCalls: [{ name: "execute", input: { slugs: ["GMAIL_FETCH_EMAILS"] } }] },
        { toolCalls: [{ name: "execute", input: { slugs: ["GMAIL_SEND_EMAIL"] } }] },
        { text: "I would reply to Ana; that needs confirming." },
      ],
    });

    expect(run.result.text).toBe("I would reply to Ana; that needs confirming.");
    expect(run.result.steps).toBe(3);
    // The parent's view: calls, never results.
    expect(run.result.toolCalls.map((c) => c.name)).toEqual(["execute", "execute"]);
    expect(run.toolCalls.map((c) => c.args)).toEqual([
      { slugs: ["GMAIL_FETCH_EMAILS"] },
      { slugs: ["GMAIL_SEND_EMAIL"] },
    ]);
    expect(String(run.toolCalls[0]?.result)).toContain("GMAIL_FETCH_EMAILS");
    expect(String(run.toolCalls[1]?.result)).toContain("GMAIL_SEND_EMAIL isn't a read");
  });

  test("validates arguments through the real executor", async () => {
    const sub = speaker({ name: "s", systemPrompt: "S.", tools: { execute } });
    const run = await runSubagent(sub, "t", {
      script: [{ toolCalls: [{ name: "execute", input: { wrong: 1 } }] }, { text: "no" }],
    });
    expect(String(run.toolCalls[0]?.result)).not.toContain("ran");
    expect(String(run.toolCalls[0]?.result)).toMatch(/slugs/);
  });

  test("hands the tools the parent's env and an empty conversation", async () => {
    const seen: { key: string | undefined; messages: number }[] = [];
    const probe = tool({
      description: "p",
      execute: (_args, ctx) => {
        seen.push({ key: ctx.env.KEY, messages: ctx.messages.length });
        return "ok";
      },
    });
    const sub = speaker({ name: "s", systemPrompt: "S.", tools: { probe } });
    await runSubagent(sub, "t", {
      env: { KEY: "v" },
      script: [{ toolCalls: [{ name: "probe" }] }, { text: "done" }],
    });
    expect(seen).toEqual([{ key: "v", messages: 0 }]);
  });

  test("refuses a nested ctx.delegate as the deployed runner does", async () => {
    const nest = tool({
      description: "n",
      execute: async (_args, ctx) =>
        await ctx.delegate(speaker({ name: "inner", systemPrompt: "I." }), { task: "x" }),
    });
    const sub = speaker({ name: "s", systemPrompt: "S.", tools: { nest } });
    const run = await runSubagent(sub, "t", {
      script: [{ toolCalls: [{ name: "nest" }] }, { text: "done" }],
    });
    expect(String(run.toolCalls[0]?.result)).toContain(NESTED_DELEGATE_MESSAGE.slice(0, 40));
  });

  test("a guardrail revision reads the next script entry, and both attempts are reported", async () => {
    const sub = speaker({
      name: "s",
      systemPrompt: "S.",
      guardrail: ({ text }) => (text.includes("source") ? true : "Cite a source."),
    });
    const run = await runSubagent(sub, "t", {
      script: [{ text: "Yes." }, { text: "Yes, per the source." }],
    });
    expect(run.result).toMatchObject({
      text: "Yes, per the source.",
      revisions: 1,
      accepted: true,
    });
    expect(run.texts).toEqual(["Yes.", "Yes, per the source."]);
  });
});

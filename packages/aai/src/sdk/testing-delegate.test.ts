// Copyright 2026 the AAI authors. MIT license.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createToolContext } from "./_testing-context.ts";
import { DEFAULT_GUARDRAIL_MAX_REVISIONS, speaker } from "./speaker.ts";
import { stubDelegate } from "./testing-delegate.ts";

const researcher = speaker({ name: "researcher", systemPrompt: "Research." });
const checker = speaker({ name: "fact-checker", systemPrompt: "Check." });

describe("subagent", () => {
  it("returns its definition unchanged", () => {
    const def = { name: "researcher", systemPrompt: "Research." };
    expect(speaker(def)).toBe(def);
  });
});

describe("stubDelegate", () => {
  it("answers a single route for every subagent", async () => {
    const desk = stubDelegate({ reply: "Found it." });
    const result = await desk.delegate(researcher, { task: "look" });
    expect(result).toEqual({
      text: "Found it.",
      steps: 1,
      toolCalls: [],
      revisions: 0,
      accepted: true,
    });
    expect(await desk.delegate(checker, { task: "check" })).toMatchObject({ text: "Found it." });
  });

  it("stages a run the subagent's guardrail never accepted", async () => {
    const desk = stubDelegate({
      routes: { researcher: { text: "thin", complaint: "no sources" } },
    });

    // The complaint IS the rejection — a spec cannot describe one without the
    // other, because the runtime never produces one without the other.
    expect(await desk.delegate(researcher, { task: "look" })).toMatchObject({
      text: "thin",
      accepted: false,
      complaint: "no sources",
    });
  });

  it("routes by subagent name and records every call", async () => {
    const desk = stubDelegate({
      routes: { researcher: "A finding.", "fact-checker": "It checks out." },
    });

    expect((await desk.delegate(researcher, { task: "look" })).text).toBe("A finding.");
    expect((await desk.delegate(checker, { task: "verify", context: "be strict" })).text).toBe(
      "It checks out.",
    );

    expect(desk.calls.map((call) => call.subagent.name)).toEqual(["researcher", "fact-checker"]);
    expect(desk.calls.map((call) => call.task)).toEqual(["look", "verify"]);
    expect(desk.calls[1]?.options.context).toBe("be strict");
  });

  it("lets a route shift its own script", async () => {
    const queue = ["first", "second"];
    const desk = stubDelegate({ routes: { researcher: () => queue.shift() ?? "empty" } });
    expect((await desk.delegate(researcher, { task: "a" })).text).toBe("first");
    expect((await desk.delegate(researcher, { task: "b" })).text).toBe("second");
    expect((await desk.delegate(researcher, { task: "c" })).text).toBe("empty");
  });

  it("fills a cost report from the tool calls a route declares", async () => {
    const desk = stubDelegate({
      routes: {
        researcher: { text: "Two lookups.", toolCalls: [{ name: "search", input: { q: "a" } }] },
      },
    });
    const result = await desk.delegate(researcher, { task: "a" });
    // One more step than tool calls — the answering step. See `envelope`.
    expect(result.steps).toBe(2);
    expect(result.toolCalls).toEqual([{ name: "search", input: { q: "a" } }]);
  });

  it("rejects an unrouted subagent, naming it and the routes there are", async () => {
    const desk = stubDelegate({ routes: { researcher: "A finding." } });
    await expect(desk.delegate(checker, { task: "verify" })).rejects.toThrow(
      /no route for subagent "fact-checker".*Routed subagents: researcher/s,
    );
  });
});

describe("stubDelegate, for a subagent declaring a schema", () => {
  // These pin the stub to the RUNNER's outcomes (`runUntilAccepted`): both run
  // `checkDelegateShape`, so a spec can reach every branch production has.
  const verdict = speaker({
    name: "verdict",
    systemPrompt: "Decide.",
    schema: z.object({ met: z.boolean() }),
  });

  it("parses a matching reply onto `object`, fence and all", async () => {
    const desk = stubDelegate({ reply: '```json\n{"met":true}\n```' });
    const result = await desk.delegate(verdict, { task: "x" });
    expect(result).toMatchObject({ accepted: true, object: { met: true } });
    // Narrowed the way an author's code is: no cast, no optional read.
    expect(result.accepted && result.object.met).toBe(true);
  });

  it("RESOLVES a reply that misses the shape unaccepted, with no object", async () => {
    const desk = stubDelegate({ reply: '{"met":"yes"}' });
    const result = await desk.delegate(verdict, { task: "x" });
    expect(result.accepted).toBe(false);
    // The runner gives up only once its revision budget is spent.
    expect(result.revisions).toBe(DEFAULT_GUARDRAIL_MAX_REVISIONS);
    expect(result).not.toHaveProperty("object");
    expect(result.complaint).toMatch(/did not match the required shape/);
  });

  it("RESOLVES prose unaccepted, asking for JSON", async () => {
    const desk = stubDelegate({ reply: "I think it holds." });
    expect(await desk.delegate(verdict, { task: "x" })).toMatchObject({
      accepted: false,
      complaint: expect.stringMatching(/JSON only/),
    });
  });

  it("an unaccepted run spends the subagent's OWN budget, and a staged count wins", async () => {
    const patient = speaker({ ...verdict, maxRevisions: 3 });
    expect(
      (await stubDelegate({ reply: "prose" }).delegate(patient, { task: "x" })).revisions,
    ).toBe(3);
    const staged = stubDelegate({ reply: { text: "prose", revisions: 0 } });
    expect((await staged.delegate(patient, { task: "x" })).revisions).toBe(0);
    expect(
      (await stubDelegate({ reply: '{"met":true}' }).delegate(patient, { task: "x" })).revisions,
    ).toBe(0);
  });

  it("keeps `object` on a guardrail rejection, whose reply DID parse", async () => {
    const desk = stubDelegate({ reply: { text: '{"met":false}', complaint: "cite a source" } });
    expect(await desk.delegate(verdict, { task: "x" })).toMatchObject({
      accepted: false,
      object: { met: false },
      complaint: "cite a source",
    });
  });

  it("names the shape, not a staged complaint, when both miss — as the runner checks it first", async () => {
    const desk = stubDelegate({ reply: { text: "prose", complaint: "cite a source" } });
    expect(await desk.delegate(verdict, { task: "x" })).toMatchObject({
      accepted: false,
      complaint: expect.stringMatching(/JSON only/),
    });
  });
});

describe("createToolContext", () => {
  it("defaults delegate to a rejection naming the helper to reach for", async () => {
    const ctx = createToolContext();
    await expect(ctx.delegate(researcher, { task: "look" })).rejects.toThrow(/stubDelegate/);
  });

  it("takes a stubbed delegate", async () => {
    const desk = stubDelegate({ reply: "Found it." });
    const ctx = createToolContext({ delegate: desk.delegate });
    expect((await ctx.delegate(researcher, { task: "look" })).text).toBe("Found it.");
  });

  it("holds a run open while an async route is pending, and counts the overlap", async () => {
    let release: (reply: string) => void = () => undefined;
    const gate = new Promise<string>((resolve) => {
      release = resolve;
    });
    const desk = stubDelegate({ routes: { researcher: () => gate } });

    const runs = [
      desk.delegate(researcher, { task: "a" }),
      desk.delegate(researcher, { task: "b" }),
    ];
    let settled = false;
    void Promise.all(runs).then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(desk.peakInFlight).toBe(2);

    release("Found it.");
    expect((await Promise.all(runs)).map((r) => r.text)).toEqual(["Found it.", "Found it."]);
  });

  it("reads a peak of 1 for runs awaited one after another, failures included", async () => {
    const desk = stubDelegate({ routes: { researcher: "Found it." } });
    await desk.delegate(researcher, { task: "a" });
    await expect(desk.delegate(checker, { task: "b" })).rejects.toThrow(/fact-checker/);
    await desk.delegate(researcher, { task: "c" });
    expect(desk.peakInFlight).toBe(1);
  });

  it("reports a rejecting async route as a rejected run", async () => {
    const desk = stubDelegate({ reply: () => Promise.reject(new Error("search down")) });
    await expect(desk.delegate(researcher, { task: "a" })).rejects.toThrow("search down");
  });
});

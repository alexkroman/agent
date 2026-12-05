// Copyright 2026 the AAI authors. MIT license.

import { describe, expect, test } from "vitest";
import { createToolContext } from "./_testing-context.ts";
import type { AgentGuardrail } from "./agent-guardrails.ts";
import type { AgentSessionContext } from "./agent-session-context.ts";
import { sessionSlot } from "./session-slot.ts";
import { judgeAgentGuardrails } from "./testing-agent-guardrails.ts";

const noDoses: AgentGuardrail = (text) =>
  /\b\d+\s?mg\b/i.test(text) ? "Please check with your pharmacist." : true;
const noNames: AgentGuardrail = (text) => (/\bDr\./.test(text) ? "No names." : true);

describe("judgeAgentGuardrails", () => {
  test("answers true when every guardrail accepts", async () => {
    const def = { name: "Pharmacy", outputGuardrails: [noDoses, noNames] };
    expect(await judgeAgentGuardrails(def, "output", "Your order is ready.")).toEqual({
      verdict: true,
      blocked: false,
      errors: [],
    });
  });

  test("the first refusal across the list wins, and names its index", async () => {
    const def = { outputGuardrails: [noNames, noDoses, () => "never reached"] };
    expect(await judgeAgentGuardrails(def, "output", "Take 200 mg.")).toEqual({
      verdict: "Please check with your pharmacist.",
      blocked: true,
      by: 1,
      errors: [],
    });
  });

  test('"" is acceptance, as the runtime reads it', async () => {
    const def = { outputGuardrails: [() => "", noDoses] };
    const judged = await judgeAgentGuardrails(def, "output", "Fine.");
    expect(judged.verdict).toBe(true);
    expect(judged.blocked).toBe(false);
  });

  test("a throwing guardrail fails open and is reported", async () => {
    const boom = new Error("classifier down");
    const def = {
      outputGuardrails: [
        () => {
          throw boom;
        },
        noDoses,
      ],
    };
    expect(await judgeAgentGuardrails(def, "output", "Hello.")).toEqual({
      verdict: true,
      blocked: false,
      errors: [boom],
    });
    // The later guardrail still runs after the throw.
    const blocked = await judgeAgentGuardrails(def, "output", "Take 5 mg.");
    expect(blocked).toMatchObject({ blocked: true, by: 1, errors: [boom] });
  });

  test("awaits an async guardrail", async () => {
    const def = {
      inputGuardrails: [async (text: string) => (text.includes("SSN") ? "No." : true)],
    };
    expect(await judgeAgentGuardrails(def, "input", "my SSN is")).toMatchObject({
      verdict: "No.",
      by: 0,
    });
  });

  test("runs the list for the direction asked, and throws when it is absent or empty", async () => {
    const def = { name: "Desk", inputGuardrails: [noDoses], outputGuardrails: [] };
    expect((await judgeAgentGuardrails(def, "input", "5 mg")).blocked).toBe(true);
    await expect(judgeAgentGuardrails(def, "output", "5 mg")).rejects.toThrow(
      /"Desk" declares no `outputGuardrails`/,
    );
    await expect(judgeAgentGuardrails({}, "input", "x")).rejects.toThrow(
      /declares no `inputGuardrails`/,
    );
  });

  test("hands a default session context whose slots a guardrail can read", async () => {
    const strikes = sessionSlot("test.judge-strikes", () => ({ count: 0 }));
    const seen: AgentSessionContext[] = [];
    const def = {
      outputGuardrails: [
        (_text: string, ctx: AgentSessionContext) => {
          seen.push(ctx);
          return strikes.get(ctx).count === 0 || "Too many strikes.";
        },
      ],
    };
    expect((await judgeAgentGuardrails(def, "output", "hi")).verdict).toBe(true);
    expect(seen[0]).toMatchObject({ env: {}, turn: 0 });
    expect(seen[0]?.sessionId).toMatch(/^test-session-/);

    // A spec's own context — the one its tools wrote to — is passed through.
    const ctx = createToolContext();
    strikes.update(ctx, (draft) => {
      draft.count = 2;
    });
    expect((await judgeAgentGuardrails(def, "output", "hi", { ctx })).verdict).toBe(
      "Too many strikes.",
    );
    expect(seen[1]).toBe(ctx);
  });
});

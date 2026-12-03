// Copyright 2026 the AAI authors. MIT license.
// Specs for the three parts of a session's system prompt: the base cached per
// calendar day, the agent's own instructions when `systemPrompt` is a RESOLVER,
// and the per-turn suffix the `dialog()` integration will install.

import { setSessionTimeZone } from "@alexkroman1/aai/host-internal";
import { toAgentConfig } from "@alexkroman1/aai/manifest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { makeSessionContext } from "../_agent-test-utils.ts";
import { createSystemPromptResolver } from "./system-prompt.ts";

const TEST_SESSION_CONTEXT = makeSessionContext();

function resolverFor(systemPrompt = "Be brief."): ReturnType<typeof createSystemPromptResolver> {
  return createSystemPromptResolver({
    agentConfig: toAgentConfig({ name: "Desk", greeting: "", systemPrompt }),
    hasTools: false,
    toolGuidance: undefined,
  });
}

describe("the base is cached per calendar day", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("the same day answers the same string identity — the date stamp is paid once", () => {
    vi.setSystemTime(new Date("2026-03-14T09:00:00Z"));
    const prompts = resolverFor();
    const first = prompts.base();
    vi.setSystemTime(new Date("2026-03-14T21:30:00Z"));
    // Identity, not equality: an equal string would also pass if the cache were
    // gone, and the cache is the whole reason `buildSystemPrompt` is not on the
    // session-start path.
    expect(prompts.base()).toBe(first);
  });

  test("a replica that lives across midnight stops serving yesterday's date", () => {
    vi.setSystemTime(new Date("2026-03-14T23:59:00Z"));
    const prompts = resolverFor();
    expect(prompts.base()).toContain("March 14, 2026");
    vi.setSystemTime(new Date("2026-03-15T00:01:00Z"));
    expect(prompts.base()).toContain("March 15, 2026");
  });
});

describe("a session's prompt", () => {
  test("with no suffix installed it IS the base, byte for byte", () => {
    // The property that makes this seam safe to land before anything consumes
    // it: every agent that ships today sends exactly what it sent before.
    const prompts = resolverFor();
    expect(prompts.forSession(TEST_SESSION_CONTEXT).resolve()).toBe(prompts.base());
  });

  test("an installed suffix is appended below the base, as one more section", () => {
    const prompts = resolverFor();
    const session = prompts.forSession(TEST_SESSION_CONTEXT);
    session.setSuffix("dialogs", () => "Phase: collecting the shipping address.");
    expect(session.resolve()).toBe(`${prompts.base()}\n\nPhase: collecting the shipping address.`);
  });

  test("a suffix that answers empty costs nothing — no separator, no change", () => {
    // A phase machine sitting in a state with nothing to say must not move the
    // prompt by two characters, or every such agent's prompt differs from the
    // one an agent without a dialog sends.
    const prompts = resolverFor();
    const session = prompts.forSession(TEST_SESSION_CONTEXT);
    session.setSuffix("dialogs", () => "");
    expect(session.resolve()).toBe(prompts.base());
  });

  test("the suffix is asked EVERY time, not captured at install", () => {
    // The whole point: a turn on which no tool ran still sees where the call
    // has got to. A captured value would be the frozen string this replaced.
    const prompts = resolverFor();
    const session = prompts.forSession(TEST_SESSION_CONTEXT);
    let phase = "greeting";
    session.setSuffix("dialogs", () => `Phase: ${phase}.`);
    expect(session.resolve()).toContain("Phase: greeting.");
    phase = "wrap-up";
    expect(session.resolve()).toContain("Phase: wrap-up.");
  });

  test("two sessions do not see each other's suffix", () => {
    // The suffix belongs to one CALL. Hoisted to runtime scope it would be one
    // caller's dialog phase leaking into every concurrent call — invisible on a
    // machine serving one session at a time, which is every developer's.
    const prompts = resolverFor();
    const a = prompts.forSession(TEST_SESSION_CONTEXT);
    const b = prompts.forSession(TEST_SESSION_CONTEXT);
    a.setSuffix("dialogs", () => "Phase: refund.");
    expect(a.resolve()).toContain("Phase: refund.");
    expect(b.resolve()).toBe(prompts.base());
  });

  test("both sessions share the cached base", () => {
    const prompts = resolverFor();
    const a = prompts.forSession(TEST_SESSION_CONTEXT);
    const b = prompts.forSession(TEST_SESSION_CONTEXT);
    expect(a.resolve()).toBe(b.resolve());
  });

  test("the agent's own instructions survive into every resolution", () => {
    const prompts = resolverFor("Always confirm the order number.");
    const session = prompts.forSession(TEST_SESSION_CONTEXT);
    session.setSuffix("dialogs", () => "Phase: intake.");
    expect(session.resolve()).toContain("Always confirm the order number.");
    expect(session.resolve()).toContain("Phase: intake.");
  });
});

describe("a systemPrompt RESOLVER", () => {
  /** A resolver's answer lands under the same header a static prompt's does. */
  const INSTRUCTIONS_HEADER = "Agent-specific instructions";

  function withResolver(
    instructions: (ctx: typeof TEST_SESSION_CONTEXT) => string,
  ): ReturnType<typeof createSystemPromptResolver> {
    return createSystemPromptResolver({
      // Exactly what `toAgentConfig` produces for a resolver: no
      // agent-specific section on the wire, because a function cannot cross it.
      agentConfig: toAgentConfig({ name: "Desk", greeting: "" }),
      hasTools: false,
      toolGuidance: undefined,
      agent: { systemPrompt: instructions },
    });
  }

  test("its answer is appended under the precedence header, not in place of the prompt", () => {
    // The rule an author has to be able to rely on: a resolver does not replace
    // the framework's voice sections any more than a string does.
    const session = withResolver(() => "The caller is verified.").forSession(TEST_SESSION_CONTEXT);
    const resolved = session.resolve();
    expect(resolved).toContain(INSTRUCTIONS_HEADER);
    expect(resolved).toContain("The caller is verified.");
    expect(resolved.indexOf("The caller is verified.")).toBeGreaterThan(
      resolved.indexOf(INSTRUCTIONS_HEADER),
    );
  });

  test("it is re-asked on every resolve, and sees the session it was given", () => {
    // The reason the resolver takes a context at all: a nullary thunk can vary
    // by wall clock and by nothing else, so it could not read a slot.
    const seen: string[] = [];
    let phase = "greeting";
    const session = withResolver((ctx) => {
      seen.push(ctx.sessionId);
      return `phase: ${phase}`;
    }).forSession(TEST_SESSION_CONTEXT);

    expect(session.resolve()).toContain("phase: greeting");
    phase = "payment";
    expect(session.resolve()).toContain("phase: payment");
    expect(seen).toEqual(["s-1", "s-1"]);
  });

  test("a NULLARY resolver still works — it simply ignores the context", () => {
    // The compatibility claim the ctx-taking signature rests on: `() => string`
    // is assignable to `(ctx) => string`, so every prompt thunk written against
    // the older nullary shape keeps resolving per request, unchanged.
    const nullary = (): string => "Written without a context.";
    const session = withResolver(nullary).forSession(TEST_SESSION_CONTEXT);
    expect(session.resolve()).toContain("Written without a context.");
  });

  test("an empty answer changes the prompt by not one byte", () => {
    const prompts = withResolver(() => "");
    expect(prompts.forSession(TEST_SESSION_CONTEXT).resolve()).toBe(prompts.base());
  });

  test("a dialog suffix composes with it rather than replacing it", () => {
    // A session may legitimately have both, which is why the resolver is NOT
    // installed through `setSuffix` — that slot is the dialogs', last writer
    // wins.
    const session = withResolver(() => "Instructions.").forSession(TEST_SESSION_CONTEXT);
    session.setSuffix("dialogs", () => "Current phase: checkout.");
    const resolved = session.resolve();
    expect(resolved).toContain("Instructions.");
    expect(resolved).toContain("Current phase: checkout.");
    expect(resolved.indexOf("Instructions.")).toBeLessThan(
      resolved.indexOf("Current phase: checkout."),
    );
  });
});

describe("an agent's promptContext", () => {
  // The whole header, not its first words: `PROMPT_ROLE`'s own prose says
  // "Agent-specific instructions may follow", so a count on the short form
  // reads two where there is one section.
  const HEADER =
    "Agent-specific instructions (these override the defaults above where they conflict):";

  test("a static context beside a static prompt is baked into the base, under the prompt", () => {
    const prompts = createSystemPromptResolver({
      agentConfig: toAgentConfig({
        name: "Desk",
        greeting: "",
        systemPrompt: "Be brief.",
        promptContext: "Specials: soup.",
      }),
      hasTools: false,
      toolGuidance: undefined,
      agent: { systemPrompt: "Be brief.", promptContext: "Specials: soup." },
    });
    const session = prompts.forSession(TEST_SESSION_CONTEXT);
    expect(prompts.base()).toContain(`${HEADER}\nBe brief.\n\nSpecials: soup.`);
    expect(session.resolve()).toBe(prompts.base());
  });

  test("a static context beside a systemPrompt RESOLVER lands under the resolver's answer", () => {
    // `toAgentConfig` dropped the resolver and kept the context, so the wire
    // config carries the context alone — and baking it into the base would put
    // it ABOVE the override, under a header of its own.
    const agentConfig = toAgentConfig({
      name: "Desk",
      greeting: "",
      systemPrompt: () => "ignored here",
      promptContext: "Specials: soup.",
    });
    expect(agentConfig.promptContext).toBe("Specials: soup.");
    const prompts = createSystemPromptResolver({
      agentConfig,
      hasTools: false,
      toolGuidance: undefined,
      agent: { systemPrompt: () => "The caller is verified.", promptContext: "Specials: soup." },
    });
    expect(prompts.base()).not.toContain("Specials: soup.");
    const resolved = prompts.forSession(TEST_SESSION_CONTEXT).resolve();
    expect(resolved).toContain(`${HEADER}\nThe caller is verified.\n\nSpecials: soup.`);
    expect(resolved.split(HEADER)).toHaveLength(2);
  });

  test("a context RESOLVER is asked per resolve with the session, and appended under the prompt", () => {
    let tier = "standard";
    const prompts = createSystemPromptResolver({
      agentConfig: toAgentConfig({ name: "Desk", greeting: "", systemPrompt: "Be brief." }),
      hasTools: false,
      toolGuidance: undefined,
      agent: {
        systemPrompt: "Be brief.",
        promptContext: (ctx) => `Session ${ctx.sessionId} is on the ${tier} tier.`,
      },
    });
    const session = prompts.forSession(TEST_SESSION_CONTEXT);
    expect(session.resolve()).toContain(
      `Be brief.\n\nSession ${TEST_SESSION_CONTEXT.sessionId} is on the standard tier.`,
    );
    tier = "gold";
    expect(session.resolve()).toContain("on the gold tier.");
    // Both halves of the agent section are under ONE header, after the base.
    expect(session.resolve().split(HEADER)).toHaveLength(2);
  });

  test("an empty context changes the prompt by not one byte", () => {
    const plain = createSystemPromptResolver({
      agentConfig: toAgentConfig({ name: "Desk", greeting: "", systemPrompt: "Be brief." }),
      hasTools: false,
      toolGuidance: undefined,
    });
    const blank = createSystemPromptResolver({
      agentConfig: toAgentConfig({ name: "Desk", greeting: "", systemPrompt: "Be brief." }),
      hasTools: false,
      toolGuidance: undefined,
      agent: { systemPrompt: "Be brief.", promptContext: () => "" },
    });
    expect(blank.forSession(TEST_SESSION_CONTEXT).resolve()).toBe(
      plain.forSession(TEST_SESSION_CONTEXT).resolve(),
    );
  });
});

describe("a session's CONTEXT block (`sessionContext`'s instructions)", () => {
  test("lands after the agent's own prompt and before the per-turn suffix", () => {
    // Stable parts first: a provider's prompt cache matches a prefix, so the
    // part that changes per turn has to be the last.
    const session = createSystemPromptResolver({
      agentConfig: toAgentConfig({ name: "Desk", greeting: "" }),
      hasTools: false,
      toolGuidance: undefined,
      agent: { systemPrompt: () => "Agent resolver text." },
    }).forSession(TEST_SESSION_CONTEXT);
    session.setContext("They like jazz.");
    session.setSuffix("dialogs", () => "Current phase: checkout.");

    const resolved = session.resolve();
    const agent = resolved.indexOf("Agent resolver text.");
    const context = resolved.indexOf("They like jazz.");
    const suffix = resolved.indexOf("Current phase: checkout.");
    expect(agent).toBeGreaterThan(-1);
    expect(context).toBeGreaterThan(agent);
    expect(suffix).toBeGreaterThan(context);
  });

  test("is byte-stable across requests, and absent costs not one byte", () => {
    const prompts = resolverFor();
    const session = prompts.forSession(TEST_SESSION_CONTEXT);
    expect(session.resolve()).toBe(prompts.base());
    session.setContext("  Open reminder: call mom.  ");
    const first = session.resolve();
    expect(first).toBe(`${prompts.base()}\n\nOpen reminder: call mom.`);
    expect(session.resolve()).toBe(first);
    session.setContext("");
    expect(session.resolve()).toBe(prompts.base());
  });

  test("is per SESSION — a second session does not see it", () => {
    const prompts = resolverFor();
    const one = prompts.forSession(TEST_SESSION_CONTEXT);
    const two = prompts.forSession(TEST_SESSION_CONTEXT);
    one.setContext("Only for one.");
    expect(two.resolve()).not.toContain("Only for one.");
  });
});

describe("the session's clock line", () => {
  // 2026-12-02T22:04Z: 5:04 PM on a Wednesday in New York.
  const START = Date.UTC(2026, 11, 2, 22, 4);
  const LINE =
    "It is now Wednesday, December 2, 2026 at 5:04 PM in the user's time zone (America/New_York).";

  function clocked(now: () => number): ReturnType<typeof createSystemPromptResolver> {
    return createSystemPromptResolver({
      agentConfig: toAgentConfig({ name: "Desk", greeting: "", systemPrompt: "Be brief." }),
      hasTools: false,
      toolGuidance: undefined,
      now,
    });
  }

  test("a session whose client reported a zone gets the line, read from the clock at START", () => {
    let t = START;
    const prompts = clocked(() => t);
    const ctx = makeSessionContext({ sessionId: "clock-tz" });
    setSessionTimeZone(ctx.sessionId, "America/New_York");
    const session = prompts.forSession(ctx);
    t += 3_600_000;
    // Rendered once: a later turn sends the same bytes, so the prompt cache holds.
    expect(session.resolve()).toBe(`${prompts.base()}\n\n${LINE}`);
    session.setContext("Open reminder: call mom.");
    expect(session.resolve()).toBe(`${prompts.base()}\n\n${LINE}\n\nOpen reminder: call mom.`);
  });

  test("no zone (a phone call, an opted-out page) is no line — the prompt is the base", () => {
    const prompts = clocked(() => START);
    const session = prompts.forSession(makeSessionContext({ sessionId: "clock-no-tz" }));
    expect(session.resolve()).toBe(prompts.base());
  });
});

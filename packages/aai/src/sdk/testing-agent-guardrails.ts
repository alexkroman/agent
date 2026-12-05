// Copyright 2026 the AAI authors. MIT license.
/**
 * Running an AGENT's guardrail list the way the runtime does — from a spec.
 *
 * `runGuardrail` (`testing-guardrail.ts`) calls a subagent's one guardrail. An
 * agent declares a LIST per direction (`inputGuardrails`, `outputGuardrails`),
 * and the list has a contract a hand-written loop gets wrong: the first refusal
 * wins, `""` is acceptance, and a guardrail that throws fails open and is
 * reported. {@link judgeAgentGuardrails} delegates to the runtime's own loop
 * (`runAgentGuardrails`, `agent-guardrails.ts`), so a spec and a live call
 * cannot disagree about what a verdict means.
 *
 * @module testing-agent-guardrails
 */

import { createSlotStore, nextTestSessionId } from "./_testing-context.ts";
import { type AgentGuardrail, runAgentGuardrails } from "./agent-guardrails.ts";
import type { AgentSessionContext } from "./agent-session-context.ts";

/**
 * Which of an agent's two guardrail lists to run: `"input"` is
 * `inputGuardrails` (what the caller said), `"output"` is `outputGuardrails`
 * (what the agent is about to say).
 *
 * @public
 */
export type AgentGuardrailDirection = "input" | "output";

/**
 * What {@link judgeAgentGuardrails} accepts besides the def and the text.
 *
 * @input
 * @public
 */
export type JudgeAgentGuardrailsOptions = {
  /**
   * The session the guardrails read. Pass the context a spec's tools wrote to
   * (a `createToolContext()` result is one) when a guardrail reads slots.
   * Omitted, a fresh session: a new `sessionId`, an empty `env`, an empty real
   * slot store and `turn` 0.
   */
  ctx?: AgentSessionContext | undefined;
};

/**
 * The runtime's answer for one text, as {@link judgeAgentGuardrails} reports
 * it.
 *
 * @sealed
 * @public
 */
export type AgentGuardrailJudgement = {
  /**
   * `true` when every guardrail accepted (or failed open), else the refusal the
   * agent says in place of the turn — the first non-empty string in list order.
   */
  verdict: true | string;
  /** `true` when a guardrail refused: `verdict` is a string. */
  blocked: boolean;
  /** The index in the list of the guardrail that refused; absent when none did. */
  by?: number;
  /**
   * What each guardrail that THREW threw, in list order. The runtime reports
   * these on the session's error stream and lets the text through.
   */
  errors: unknown[];
};

const FIELDS = {
  input: "inputGuardrails",
  output: "outputGuardrails",
} as const satisfies Record<AgentGuardrailDirection, string>;

/**
 * Run an agent's `inputGuardrails` or `outputGuardrails` over one text with the
 * runtime's semantics, and report the verdict.
 *
 * The guardrails run in order and the first refusal wins; a guardrail that
 * returns `""` has accepted; a guardrail that throws fails open, and its throw
 * lands in `errors` instead of failing the spec. Async guardrails are awaited.
 *
 * **Throws when the def declares no guardrails in that direction**, rather than
 * answering `true`: a spec calling this is asserting that a check exists, and a
 * def that lost its list should fail here, not pass by default.
 *
 * @example
 * ```ts
 * import { agent } from "@alexkroman1/aai";
 * import { judgeAgentGuardrails } from "@alexkroman1/aai/testing";
 *
 * const pharmacy = agent({
 *   name: "Pharmacy Line",
 *   outputGuardrails: [
 *     (text) => (/\b\d+\s?mg\b/i.test(text) ? "Please check with your pharmacist." : true),
 *   ],
 * });
 *
 * await judgeAgentGuardrails(pharmacy, "output", "Take 200 mg.");
 * // { verdict: "Please check with your pharmacist.", blocked: true, by: 0, errors: [] }
 * await judgeAgentGuardrails(pharmacy, "output", "Your order is ready.");
 * // { verdict: true, blocked: false, errors: [] }
 * ```
 *
 * @public
 */
export async function judgeAgentGuardrails(
  def: {
    readonly name?: string | undefined;
    readonly inputGuardrails?: readonly AgentGuardrail[] | undefined;
    readonly outputGuardrails?: readonly AgentGuardrail[] | undefined;
  },
  direction: AgentGuardrailDirection,
  text: string,
  options: JudgeAgentGuardrailsOptions = {},
): Promise<AgentGuardrailJudgement> {
  const field = FIELDS[direction];
  const guardrails = def[field];
  if (guardrails === undefined || guardrails.length === 0) {
    throw new Error(
      `judgeAgentGuardrails: the agent${def.name ? ` "${def.name}"` : ""} declares no ` +
        `\`${field}\`, so there is nothing to run.`,
    );
  }
  const ctx: AgentSessionContext = options.ctx ?? {
    sessionId: nextTestSessionId(),
    env: {},
    slots: createSlotStore(),
    turn: 0,
  };
  const errors: unknown[] = [];
  const onError = (err: unknown): void => {
    errors.push(err);
  };
  // One guardrail at a time through the runtime's own loop, which is the same
  // order and the same per-verdict rule as one call over the whole list — and
  // is how the refusing index is known without a second copy of that rule.
  for (const [index, guardrail] of guardrails.entries()) {
    const refusal = await runAgentGuardrails([guardrail], text, ctx, onError);
    if (refusal !== undefined) return { verdict: refusal, blocked: true, by: index, errors };
  }
  return { verdict: true, blocked: false, errors };
}

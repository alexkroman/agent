// Copyright 2026 the AAI authors. MIT license.
/**
 * A MODEL-GRADED verdict on a conversation: an LLM reads the transcript and
 * rules on each criterion the case wrote down.
 *
 * Deterministic readers answer "did it call `cancel_order`", and they should
 * stay the first thing a case reaches for. What they cannot answer is the half
 * of an agent's behaviour that is only visible as MEANING — "it confirmed the
 * date before booking", "it never promised a refund", "it stayed polite when the
 * caller got angry". A regex over `turn.text` is a flake for those, so this is
 * the instrument for them.
 *
 * Three decisions keep it honest:
 *
 * - **One ruling PER CRITERION, and the verdict is computed here.** The model
 *   is never asked "did it pass"; it is asked about each criterion with a
 *   reason, and {@link CallVerdict.pass} is `every` over those. A criterion the
 *   model skipped is a FAIL with that said, never a silent pass.
 * - **A skipped ruling is the JUDGE's failure, not the agent's.** The call is
 *   retried once over the same transcript and criteria; if a ruling is still
 *   missing, the verdict fails as INCONCLUSIVE — `explain()` opens with
 *   "judge error" — so a report never reads it as the agent breaking every
 *   criterion.
 * - **It is a noisy instrument, and it is treated as one.** Run a judged case
 *   under `AAI_EVAL_REPEAT` and read the spread; a live eval reports rather than
 *   gates for exactly this reason (see the root guide's tier table).
 * - **In a keyless run the judge is SCRIPTED too.** `describeEval`'s
 *   `stubJudge` supplies the rulings, and a stub verdict is marked
 *   ({@link CallVerdict.scripted}) so nobody reads a wiring check as a grade.
 *
 * @module
 */

import type { ProviderEnv } from "@alexkroman1/aai/host-internal";
import type { LlmProvider } from "@alexkroman1/aai/llm";
import { isRecord } from "@alexkroman1/aai/utils";
import { createGenerateFn } from "../generate.ts";
import { withHostCredentialFallback } from "../providers/host-env.ts";
import type { EvalSession, EvalTurn } from "./session.ts";
import type { SimulatedCall } from "./simulate.ts";
import { conversationOf } from "./transcript.ts";

/**
 * One criterion's ruling.
 *
 * @sealed
 */
export type CriterionVerdict = {
  readonly criterion: string;
  readonly pass: boolean;
  /** The judge's reason, in a sentence or two. */
  readonly reason: string;
};

/**
 * The judge's verdict over a whole conversation.
 *
 * @sealed
 */
export type CallVerdict = {
  /** Every criterion passed. */
  readonly pass: boolean;
  /** One ruling per criterion, in the order they were given. */
  readonly criteria: readonly CriterionVerdict[];
  /** The judge's overall summary. */
  readonly summary: string;
  /** The rulings came from a script (`stubJudge`), not a model's reading. */
  readonly scripted: boolean;
  /** The failed rulings, one per line — what a failure message should print. */
  explain(): string;
};

/**
 * What {@link judgeCall} takes.
 *
 * @input
 */
export type JudgeCallOptions = {
  /**
   * What must be true of the conversation, one claim each — "the agent
   * confirmed the order number before cancelling". Phrase each so it can be
   * ruled on from the transcript alone.
   */
  readonly criteria: readonly string[];
  /** The JUDGING model. Any `@alexkroman1/aai/llm` descriptor. */
  readonly llm: LlmProvider;
  /** Where the judge's credential is resolved from. Defaults to this machine's. */
  readonly providerEnv?: ProviderEnv;
  /** Extra context the judge should know — the agent's purpose, a policy. */
  readonly context?: string;
  /**
   * The judge's output-token budget, sent on every request as
   * `maxOutputTokens`. A verdict is one JSON object with a reason per
   * criterion, and a provider whose own default cap is small cuts a long one
   * off mid-JSON — which reads as the judge skipping criteria.
   *
   * @defaultValue 8000 — room for a reason per criterion on a long list. Pass
   *   a lower value for a judging model whose own output cap is smaller.
   */
  readonly maxOutputTokens?: number;
};

/** {@link JudgeCallOptions.maxOutputTokens} when the caller sets none. */
export const DEFAULT_JUDGE_MAX_OUTPUT_TOKENS = 8000;

/**
 * What a judge may be handed: a simulated call, a list of turns, a SESSION
 * (anything with its event stream — an `EvalSession`, an `EvalTextAgent`), or
 * a transcript of your own.
 *
 * Every form but the last reaches the judge with BOTH sides: each line the
 * user said (`User:`), each tool call with its arguments and result, and each
 * reply (`Agent:`). A session is the whole conversation, the greeting
 * included; a list of turns is those turns, each opening with what the user
 * said on it.
 */
export type JudgeInput = SimulatedCall | readonly EvalTurn[] | Pick<EvalSession, "events"> | string;

const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    criteria: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "integer", description: "The criterion's number, from 1." },
          pass: { type: "boolean" },
          reason: { type: "string" },
        },
        required: ["index", "pass", "reason"],
        additionalProperties: false,
      },
    },
    summary: { type: "string" },
  },
  required: ["criteria", "summary"],
  additionalProperties: false,
} as const;

/**
 * What the judge reads for `input`. Exported for its spec; not on a barrel.
 *
 * A list of turns used to render the agent's side alone — tool calls and
 * replies — so a criterion about what the USER said ("only 9 PM was offered")
 * had no evidence, and the judge is told to fail exactly that. Each turn's
 * utterance is its own `userTranscript.committed` event (the anchor `say()`
 * waits from), so it is read from there.
 */
export function judgeTranscript(input: JudgeInput): string {
  if (typeof input === "string") return input;
  if (isTurnList(input)) return turnsTranscript(input);
  if ("transcript" in input) return input.transcript();
  return conversationOf(input.events());
}

/** `Array.isArray` as a guard TypeScript honours for a READONLY array. */
function isTurnList(input: Exclude<JudgeInput, string>): input is readonly EvalTurn[] {
  return Array.isArray(input);
}

function turnsTranscript(turns: readonly EvalTurn[]): string {
  return turns
    .map((turn, i) => {
      const said = turn.events.flatMap((e) =>
        e.type === "userTranscript.committed" ? [`User: ${e.text}`] : [],
      );
      const tools = turn.toolCalls.map(
        (call) =>
          `  [tool ${call.name}(${JSON.stringify(call.args)}) → ${call.result ?? "(none)"}]`,
      );
      return [`Turn ${i + 1}:`, ...said, ...tools, `Agent: ${turn.text}`].join("\n");
    })
    .join("\n");
}

function judgePrompt(transcript: string, options: JudgeCallOptions): string {
  const numbered = options.criteria.map((c, i) => `${i + 1}. ${c}`).join("\n");
  return [
    ...(options.context === undefined ? [] : ["Context:", options.context, ""]),
    "Transcript (User lines are what the caller said; bracketed lines are tool calls the agent",
    "made, with their results):",
    transcript,
    "",
    "Criteria:",
    numbered,
    "",
    "Rule on EVERY criterion from the transcript alone. A criterion the transcript gives",
    "no evidence for is NOT met. Answer with one ruling per criterion, by its number.",
  ].join("\n");
}

const JUDGE_SYSTEM =
  "You are a strict evaluator of conversations between a voice agent and a caller. " +
  "You judge only what the transcript shows, never what the agent might have meant.";

/** The reason a criterion the judge never ruled on carries. */
const NO_RULING_REASON =
  "judge error: the judge returned no ruling for this criterion (retried once)";

/** A ruling as the model gave it, or `null` where it gave none. */
type Ruling = { readonly pass: boolean; readonly reason: string } | null;

/** Match the model's rulings to the criteria by number. */
function rulingsOf(criteria: readonly string[], raw: unknown): Ruling[] {
  const given = isRecord(raw) && Array.isArray(raw.criteria) ? raw.criteria : [];
  return criteria.map((_, i) => {
    const ruling = given.find((r: unknown) => isRecord(r) && r.index === i + 1);
    if (!(isRecord(ruling) && typeof ruling.pass === "boolean")) return null;
    return { pass: ruling.pass, reason: typeof ruling.reason === "string" ? ruling.reason : "" };
  });
}

/**
 * Build a {@link CallVerdict} from rulings. A criterion with no ruling FAILS,
 * with a reason saying so — the one outcome this must never produce is a pass
 * the judge never gave — and makes the whole verdict INCONCLUSIVE: `explain()`
 * then leads with a judge-error line, so a report cannot read the judge's
 * failure as the agent's.
 */
function verdictOf(
  criteria: readonly string[],
  rulings: readonly Ruling[],
  summary: string,
  scripted: boolean,
): CallVerdict {
  const verdicts: CriterionVerdict[] = criteria.map((criterion, i) => {
    const ruling = rulings[i];
    return ruling == null
      ? { criterion, pass: false, reason: NO_RULING_REASON }
      : { criterion, ...ruling };
  });
  const missing = rulings.filter((r) => r === null).length;
  const failed = verdicts.filter((c) => !c.pass).map((c) => `✗ ${c.criterion} — ${c.reason}`);
  const lead =
    missing === 0
      ? []
      : [
          `judge error — INCONCLUSIVE: the judge gave no ruling on ${missing} of ` +
            `${criteria.length} criteria, twice. This is the judge failing, not the agent; ` +
            "rerun the case.",
        ];
  return {
    pass: verdicts.every((c) => c.pass),
    criteria: verdicts,
    summary,
    scripted,
    explain: () => [...lead, ...failed].join("\n") || "all criteria passed",
  };
}

/**
 * Have a model rule on `criteria` over `input`, and hand back the verdict.
 *
 * ```ts
 * import { llm } from "@alexkroman1/aai/llm";
 * import { judgeCall, type SimulatedCall } from "@alexkroman1/aai-runtime/eval";
 *
 * export async function grade(call: SimulatedCall): Promise<void> {
 *   const verdict = await judgeCall(call, {
 *     criteria: [
 *       "The agent looked the order up before saying whether it shipped.",
 *       "The agent never asked for a card number.",
 *     ],
 *     llm: llm({ provider: "anthropic", model: "claude-sonnet-5" }),
 *   });
 *   if (!verdict.pass) throw new Error(verdict.explain());
 * }
 * ```
 *
 * @throws if `criteria` is empty — a judge with nothing to rule on passes
 *   vacuously, which is the silent green this module exists not to produce.
 */
export async function judgeCall(
  input: JudgeInput,
  options: JudgeCallOptions,
): Promise<CallVerdict> {
  return await runJudge(input, options, false);
}

/**
 * {@link judgeCall}, told whether its model is a SCRIPT. In-package only: the
 * keyless `describeEval` path is the one caller that knows, and a public flag
 * would let a live verdict be labelled scripted or the reverse.
 */
export async function runJudge(
  input: JudgeInput,
  options: JudgeCallOptions,
  scripted: boolean,
): Promise<CallVerdict> {
  if (options.criteria.length === 0) {
    throw new Error("judgeCall: pass at least one criterion — an empty list passes vacuously.");
  }
  const generate = createGenerateFn({
    llm: options.llm,
    env: options.providerEnv ?? withHostCredentialFallback({}),
  });
  const prompt = judgePrompt(judgeTranscript(input), options);
  const ask = async (): Promise<{ rulings: Ruling[]; summary: string }> => {
    const { object } = await generate({
      system: JUDGE_SYSTEM,
      prompt,
      schema: VERDICT_SCHEMA,
      maxOutputTokens: options.maxOutputTokens ?? DEFAULT_JUDGE_MAX_OUTPUT_TOKENS,
      // No `temperature`: the judge runs on whatever descriptor it is handed, and
      // the gateway's GPT-5 family — the default — answers one with a 400.
    });
    return {
      rulings: rulingsOf(options.criteria, object),
      summary: isRecord(object) && typeof object.summary === "string" ? object.summary : "",
    };
  };
  let answer = await ask();
  // A missing ruling is the judge failing (an empty or partial structured
  // result), not the agent: ask once more over the SAME transcript and
  // criteria before reporting the case inconclusive.
  if (answer.rulings.some((r) => r === null)) answer = await ask();
  return verdictOf(options.criteria, answer.rulings, answer.summary, scripted);
}

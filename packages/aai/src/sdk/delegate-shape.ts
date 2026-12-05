// Copyright 2026 the AAI authors. MIT license.
/**
 * How ONE attempt of a delegated run settles: the real runner's
 * (`aai-runtime`'s `runUntilAccepted`) and `stubDelegate`'s.
 *
 * Shared rather than mirrored because the two disagreeing is a test that
 * lies: a stub that rejected a mis-shaped reply where the runner resolved it
 * `accepted: false` made a spec's `try`/`catch` the branch it exercised, and
 * production take the other one. So everything a result's tail depends on —
 * the order of the checks, when `object` is present, what `accepted` means —
 * is decided here once, and each caller only spreads it.
 *
 * @module delegate-shape
 */

import { safeJsonParse, stripJsonFence } from "./safe-json-parse.ts";
import type { DelegateResult, SpeakerDef } from "./speaker.ts";
import { formatSchemaIssues } from "./standard-schema.ts";

/**
 * The tail of a {@link DelegateResult} one attempt settles: whether it was
 * accepted, the parsed `object` when the reply had the schema's shape, and the
 * complaint when it was not accepted.
 *
 * @internal
 */
export type SettledReply = Pick<DelegateResult, "accepted" | "complaint"> & {
  readonly object?: unknown;
};

/**
 * The complaint a BLANK answer is sent back with when the speaker names none
 * ({@link SpeakerDef.emptyAnswerComplaint}).
 *
 * @internal
 */
export const DEFAULT_EMPTY_ANSWER_COMPLAINT =
  "You ended without answering. Answer now from what you have already found — say what you could not find rather than saying nothing.";

/**
 * Settle one attempt: a BLANK answer first, then the SHAPE, then the judgement.
 *
 * A blank answer — a subagent that spent its step budget and ended on an empty
 * message — is rejected before anything else, whatever the speaker declares: an
 * empty answer is never one a caller can use, and neither a schema nor a
 * guardrail is the right question to ask of it. It spends a revision like any
 * other rejection.
 *
 * A subagent declaring a {@link SpeakerDef.schema} must answer JSON matching
 * it; a reply that does not is rejected with the schema's own issues, and the
 * guardrail is NOT asked — a guardrail asked to judge a malformed answer is
 * being asked the wrong question. A reply that parsed carries `object` whether
 * or not `judge` then accepts it. A subagent with no schema skips the shape
 * check entirely: a plain prose subagent must not be asked for JSON it was
 * never told to write.
 *
 * `judge` is the guardrail's verdict as a complaint or `undefined` — the
 * runner's real guardrail, or a stub's staged complaint.
 *
 * @internal
 */
export async function settleDelegateReply(
  sub: SpeakerDef,
  text: string,
  judge: () => string | undefined | Promise<string | undefined>,
): Promise<SettledReply> {
  if (!text.trim()) return rejected(sub.emptyAnswerComplaint ?? DEFAULT_EMPTY_ANSWER_COMPLAINT);
  let parsed: { object?: unknown } = {};
  if (sub.schema) {
    const json = safeJsonParse(stripJsonFence(text));
    if (json === undefined) {
      return rejected(
        "Answer with JSON only — no prose, no code fence. What you sent could not be parsed as JSON.",
      );
    }
    const result = await sub.schema["~standard"].validate(json);
    if (result.issues) {
      return rejected(
        `Your JSON did not match the required shape: ${formatSchemaIssues(result.issues)}`,
      );
    }
    parsed = { object: result.value };
  }
  const complaint = await judge();
  return complaint === undefined
    ? { ...parsed, accepted: true }
    : { ...parsed, accepted: false, complaint };
}

function rejected(complaint: string): SettledReply {
  return { accepted: false, complaint };
}

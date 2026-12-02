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
 * Settle one attempt: the SHAPE first, then the judgement.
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

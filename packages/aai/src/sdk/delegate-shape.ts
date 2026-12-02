// Copyright 2026 the AAI authors. MIT license.
/**
 * The ONE shape check a delegated reply meets: the real runner's
 * (`aai-runtime`'s `runUntilAccepted`) and `stubDelegate`'s.
 *
 * Shared rather than mirrored because the two disagreeing is a test that
 * lies: a stub that rejected a mis-shaped reply where the runner resolved it
 * `accepted: false` made a spec's `try`/`catch` the branch it exercised, and
 * production take the other one.
 *
 * @module delegate-shape
 */

import { safeJsonParse } from "./safe-json-parse.ts";
import type { SpeakerDef } from "./speaker.ts";
import { formatSchemaIssues } from "./standard-schema.ts";
import { stripJsonFence } from "./step-generate-json.ts";

/**
 * What {@link checkDelegateShape} found: the parsed value, or the complaint to
 * send back. Neither, for a subagent that declares no schema.
 *
 * @internal
 */
export type DelegateShape = { value?: unknown; issue?: string };

/**
 * Check one attempt against {@link SpeakerDef.schema}, if it declares one.
 *
 * Answers the parsed value, or the complaint to send back. A subagent with no
 * schema passes with nothing parsed — the shape check is opt-in, and a plain
 * prose subagent must not be asked for JSON it was never told to write.
 *
 * @internal
 */
export async function checkDelegateShape(sub: SpeakerDef, text: string): Promise<DelegateShape> {
  if (!sub.schema) return {};
  const parsed = safeJsonParse(stripJsonFence(text));
  if (parsed === undefined) {
    return {
      issue:
        "Answer with JSON only — no prose, no code fence. What you sent could not be parsed as JSON.",
    };
  }
  const result = await sub.schema["~standard"].validate(parsed);
  if (result.issues) {
    return {
      issue: `Your JSON did not match the required shape: ${formatSchemaIssues(result.issues)}`,
    };
  }
  return { value: result.value };
}

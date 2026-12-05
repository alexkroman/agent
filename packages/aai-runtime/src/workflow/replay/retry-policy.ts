// Copyright 2026 the AAI authors. MIT license.
/**
 * A step's RETRY POLICY: given a failed attempt, does the step go again, and on
 * which budget?
 *
 * Split from `workflow/replay/step.ts` so the replay engine and the eval
 * engine (`eval/workflow-engine.ts`) decide a retry with ONE function. The two
 * differ in everything around the decision — the replay engine journals, holds
 * an attempt charge and really sleeps; the eval engine does none of that — and
 * agree on the decision itself, which is what a case measuring a body under
 * the production retry contract needs. A second copy of these few lines is how
 * the two would drift.
 *
 * Nothing here journals, sleeps or touches a charge: it decides, and it
 * narrates. The caller waits the delay out (or records it) and runs the body
 * again.
 *
 * @module
 */

import { stepReport } from "@alexkroman1/aai/step";
import { FatalError, RetryableError } from "@alexkroman1/aai/step-errors";
import { errorMessage, isRecord } from "@alexkroman1/aai/utils";

/**
 * The longest this will hold a worker waiting to retry a step.
 *
 * A `RetryableError` may name any delay — a rate limiter answering
 * `Retry-After: 300` is ordinary — and honouring it literally would park a
 * worker for five minutes on a run that is doing nothing. So a delay is CLAMPED
 * here, which means a long `retryAfter` is treated as a floor the engine
 * approximates rather than a promise it keeps.
 *
 * Stated plainly because it is the one place this engine is weaker than the
 * DevKit's, which re-enqueued instead of waiting — and it is still OPEN. The
 * machinery a fix would use exists (`journal.claimSleep` plus the suspension
 * channel in `workflow/replay/suspend.ts`): a delay over this cap should park
 * the walk instead, costing nothing. Nothing here does that yet — this clamps
 * and blocks.
 */
export const MAX_IN_PROCESS_RETRY_MS = 30_000;

/** How long to wait before a retryable step's next attempt, clamped. */
function retryDelay(err: unknown): number {
  const at = RetryableError.is(err) ? err.retryAfter.getTime() - Date.now() : 0;
  return Math.min(Math.max(at, 0), MAX_IN_PROCESS_RETRY_MS);
}

/**
 * Is this failure the far side asking the step to COME BACK LATER — a
 * `RetryableError` that NAMED a `retryAfter`, still ahead of the clock?
 *
 * That is the one failure `StepOptions.maxWaits` counts separately: `orFail`
 * mints it from a `Retry-After` on a 429/503, and a rate limit met by a
 * fan-out is the case that spent a whole attempt budget on nobody's fault. A
 * retryable error whose delay has already passed is a plain failure, as is
 * one that named none. The second half is read off `retryAfterNamed`, not the
 * clock: the class fills a one-second default, which is "still in the
 * future" on every catch, and testing the clock alone made every unclassified
 * transient failure — a bare `RetryableError`, a 503 with no header — a free
 * retry under `maxWaits`. An error from an older copy of the class carries no
 * such field and reads as unnamed, which is the direction that spends.
 */
function isRetryAfterWait(err: unknown): boolean {
  return (
    RetryableError.is(err) && err.retryAfterNamed === true && err.retryAfter.getTime() > Date.now()
  );
}

/**
 * Refuse a `maxWaits` no loop can count: a non-negative integer, or unset.
 *
 * At the step's declaration, as `ctx.poll` refuses its budget — a `1.5` read
 * as "wait 2 of 1.5" and a negative or `NaN` silently acted as unset, which is
 * a budget the author did not write.
 */
export function assertMaxWaits(name: string, maxWaits: number | undefined): void {
  if (maxWaits === undefined) return;
  if (!(Number.isInteger(maxWaits) && maxWaits >= 0)) {
    throw new RangeError(
      `ctx.step(${JSON.stringify(name)}): maxWaits must be a non-negative integer, got ${String(maxWaits)}`,
    );
  }
}

/**
 * The two budgets one walk spends on one step: tries (`maxAttempts`) and
 * waited-out delays (`maxWaits`). Both local to whoever runs the loop.
 *
 * `tries` counts runs of the body INCLUDING the one that just failed, so the
 * loop increments it before each run.
 */
export type Budgets = { tries: number; waits: number };

/** The two numbers from `StepOptions` the decision reads, already defaulted. */
export type RetryPolicy = {
  readonly name: string;
  readonly maxAttempts: number;
  readonly maxWaits?: number | undefined;
};

/**
 * What {@link decideRetry} answered.
 *
 * `attempt` is the attempt that just FAILED, which is the number the narration
 * names; for a `wait` it is also the number the next run of the body carries,
 * since a wait spends no attempt.
 */
export type RetryDecision =
  | { readonly kind: "fail" }
  | { readonly kind: "retry"; readonly attempt: number; readonly delayMs: number }
  | {
      readonly kind: "wait";
      readonly attempt: number;
      readonly delayMs: number;
      readonly taken: number;
      readonly max: number;
    };

/**
 * Decide whether a failed attempt gets another go, spending from `budgets`.
 *
 * Two ways to go again. A far side's own "come back later", when the body
 * opted in with `maxWaits` and has waits left, is a WAIT out of that budget:
 * the try just made is handed back (`tries--` meets the loop's `tries++`, so
 * the next run of the body is the same attempt number). Anything else that is
 * not a `FatalError` is a TRY while tries remain. Once the waits are spent a
 * delay is a failure like any other, which is what stops a far side holding a
 * step forever.
 */
export function decideRetry(policy: RetryPolicy, budgets: Budgets, err: unknown): RetryDecision {
  const maxWaits = policy.maxWaits;
  if (maxWaits !== undefined && budgets.waits < maxWaits && isRetryAfterWait(err)) {
    budgets.waits++;
    const attempt = budgets.tries;
    budgets.tries--;
    return { kind: "wait", attempt, delayMs: retryDelay(err), taken: budgets.waits, max: maxWaits };
  }
  if (FatalError.is(err) || budgets.tries >= policy.maxAttempts) return { kind: "fail" };
  return { kind: "retry", attempt: budgets.tries, delayMs: retryDelay(err) };
}

/**
 * A failure's own message, plus the message of whatever CAUSED it.
 *
 * The `cause` is the half nothing downstream keeps. `stepFailure` rebuilds a
 * failed step from `entry.error.message` alone — deliberately, since an `Error`
 * does not survive the journal's codec as a class — so a retry's chain exists
 * in exactly one place: the live value in the loop's `catch`. Losing it costs
 * the sentence that explains the failure rather than merely naming it. The
 * shipped instance is the full scratch disk: `step-files.ts` wraps an `ENOSPC`
 * in a sentence carrying the path and the mount's capacity, and it is the
 * WRAPPER's message that is worth reading — but a wrapper that says only
 * "conversion failed" would leave the reader with nothing at all.
 *
 * NOT `errorDetail`, which is `message + stack`: a stack is the wrong artifact
 * for the two readers this line has (see {@link reportRetry}) — one is a page
 * that renders the line verbatim — and it would not have carried the chain
 * anyway, `Error.prototype.stack` in Node saying nothing about `cause`.
 *
 * One link deep. A chain of wrappers is a design problem, not a thing to print,
 * and the second link is where the useful specificity almost always is.
 */
function withCause(err: unknown): string {
  const message = errorMessage(err);
  const cause = isRecord(err) ? err.cause : undefined;
  if (cause === undefined) return message;
  const because = errorMessage(cause);
  // A wrapper that re-uses its cause's message (or embeds it, which is what
  // `${message}: ${cause}` composition produces) has nothing to add.
  return because === "" || message.includes(because)
    ? message
    : `${message} — caused by ${because}`;
}

/**
 * Narrate a failure that is about to be RETRIED or waited out.
 *
 * Every non-final failure gets one line, because a step that fails three times
 * with nothing anywhere saying why reads, on the page, as a slow step: the run
 * was once hitting a full disk in ~5.5 s and retrying into it while its only
 * visible output was the body's own progress line, repeated.
 *
 * `stepReport()`, not a logger: it reaches BOTH readers (`createStepReporter`
 * writes the server log line as well as the run's stream), and the stream is the
 * only channel that reaches the person waiting. A step's final failure message
 * already reaches the page through the run's `error`, so a non-final one is the
 * same sentence, earlier, about an attempt that did not stick.
 *
 * Written as ONE self-contained sentence, and called OUTSIDE the step context:
 * the line names the step and the attempt itself, which keeps the reporter's
 * own `(attempt N)` suffix from doubling up on it.
 *
 * `stepReport()` swallows its own failures and resolves either way, so awaiting
 * it cannot fail a step or lose an attempt.
 */
export async function reportRetry(
  policy: RetryPolicy,
  decision: Exclude<RetryDecision, { kind: "fail" }>,
  err: unknown,
): Promise<void> {
  const { name, maxAttempts } = policy;
  const { attempt, delayMs } = decision;
  // A wait is narrated as what it is — the far side's own delay, spending
  // nothing — so a reader does not count it against the budget the next line
  // would otherwise report.
  await stepReport(
    decision.kind === "retry"
      ? `Step ${name} failed on attempt ${attempt} of ${maxAttempts}, ` +
          `retrying in ${delayMs}ms: ${withCause(err)}`
      : `Step ${name} was asked to retry in ${delayMs}ms (wait ${decision.taken} of ${decision.max}, ` +
          `attempt ${attempt} of ${maxAttempts} not spent): ${withCause(err)}`,
  );
}

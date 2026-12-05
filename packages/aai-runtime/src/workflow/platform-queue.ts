// Copyright 2026 the AAI authors. MIT license.
/**
 * The guest half of the platform-owned queue: a dispatch becomes one HTTP
 * request to the platform's enqueue route.
 *
 * The platform owns the queue table, the claim, the delivery sweep and the
 * bearer-gated door into each guest, so per-run ordering, backoff, abandonment
 * and a delayed delivery are all its business; what is left here is one POST.
 *
 * ## Failing is CORRECT, and the platform's retry is why
 *
 * A rejection here fails the step that was enqueueing, which fails the delivery
 * that ran it, which the sweep retries with backoff — against a freshly brokered
 * guest. So the failure modes that would be alarming in a queue client are
 * routine: a redeploy invalidates this sandbox's bearer (the retry lands on the
 * new guest and succeeds), a connection shortage answers 503 (the retry waits),
 * a partitioned platform database answers 503 the same way. What must NOT happen
 * is reporting success for a message that was not written, so nothing here is
 * best-effort and nothing is swallowed.
 */

import { isRecord } from "@alexkroman1/aai/utils";
import { PLATFORM_ROUTES, type PlatformEndpoint, platformPost } from "../platform/index.ts";
import { encodeTypedJson } from "./typed-json.ts";

/**
 * How long one enqueue may take.
 *
 * A single indexed INSERT on the platform's database, reached over the platform's
 * own network — so this bounds a hung socket rather than real work. Short, because
 * the delivery that dispatched it awaits it, and a delivery parked on a dead
 * socket holds a delivery slot on the platform side too.
 */
const ENQUEUE_TIMEOUT_MS = 15_000;

/** What the platform's `POST /:slug/workflow-enqueue` accepts. */
type EnqueueBody = {
  queueName: string;
  runId: string;
  data: string;
  deploymentId?: string | undefined;
  idempotencyKey?: string | undefined;
  headers?: Record<string, string> | undefined;
  delaySeconds?: number | undefined;
};

/**
 * What this client needs to reach the platform.
 *
 * An alias of {@link PlatformEndpoint}: the four platform clients take exactly the
 * same credential pair, which is why one `resolvePlatformQueue()` result is already
 * handed to three of them. The name is kept because it is what the call sites read.
 */
export type PlatformQueueOptions = PlatformEndpoint;

/**
 * The run id a queue payload belongs to.
 *
 * The platform serializes a run's messages against each other on this, so a
 * message with no run id would be ordered against nothing. Every real payload has
 * one, under one of three keys: `runId`, `workflowRunId`, or a health check's
 * `correlationId` — which is the right key for it, since a health check is its
 * own one-message run.
 *
 * @internal
 */
export function payloadRunId(message: unknown): string | undefined {
  if (!isRecord(message)) return undefined;
  for (const key of ["runId", "workflowRunId", "correlationId"]) {
    const value = message[key];
    if (typeof value === "string" && value !== "") return value;
  }
  return undefined;
}

/**
 * Post one message to the platform's enqueue route.
 *
 * Returns the message id the platform SETTLED on, which is not always a new one:
 * an idempotency key collapses onto a row already queued, and the caller
 * correlates on the id it is handed back.
 *
 * The one platform route that answers OUTSIDE the `{result}` envelope, which is
 * why this reads the reply itself rather than going through `platformResult`. A
 * 200 whose body will not parse has to read as "no message id" — the same failure
 * as a 200 that omits it — because a syntax error here would say nothing about
 * what the caller is missing.
 *
 * @internal
 */
export async function enqueueToPlatform(
  options: PlatformQueueOptions,
  body: EnqueueBody,
): Promise<string> {
  // The error carries the platform's own reply: it answers 400 naming the field it
  // rejected, and 501 when the deployment has no queue at all. Without it the only
  // record is a status code on a step that failed for no stated reason.
  const text = await platformPost(options, {
    route: PLATFORM_ROUTES.workflowEnqueue,
    label: "enqueue",
    timeoutMs: ENQUEUE_TIMEOUT_MS,
    body: JSON.stringify(body),
  });
  const messageId = messageIdOf(text);
  if (messageId === undefined) {
    // A 200 with no id is a platform that changed its contract. Throwing means the
    // step retries and the run survives; returning a made-up id would let the
    // caller correlate against something that does not exist.
    throw new Error("enqueue answered 200 without a messageId");
  }
  return messageId;
}

/** The `messageId` out of an enqueue reply, or `undefined` for any body without one. */
function messageIdOf(text: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  const messageId = parsed.messageId;
  return typeof messageId === "string" && messageId !== "" ? messageId : undefined;
}

/**
 * Build the send function the platform dispatcher (`platform-dispatch.ts`)
 * posts each delivery through.
 *
 * @internal
 */
export function createPlatformQueueSend(options: PlatformQueueOptions): (
  queueName: string,
  message: unknown,
  queueOptions?: {
    deploymentId?: string | undefined;
    idempotencyKey?: string | undefined;
    headers?: Record<string, string> | undefined;
    delaySeconds?: number | undefined;
  },
) => Promise<{ messageId: string | null }> {
  return async (queueName, message, queueOptions = {}) => {
    const runId = payloadRunId(message);
    if (runId === undefined) {
      // Loud, and it fails the step rather than inventing a key. A payload with no
      // run id cannot be ordered against that run's other messages, which is the
      // one guarantee the platform's claim provides.
      throw new Error(`queue payload for ${queueName} carries no run id`);
    }
    const messageId = await enqueueToPlatform(options, {
      queueName,
      runId,
      // devalue's output is binary, and the platform's payload column is jsonb
      // because its claim reads `runId` out of it — so the bytes ride as base64.
      // The inner encoding is `workflow/typed-json.ts`'s tagged-envelope JSON, so
      // binary survives the trip.
      data: Buffer.from(encodeTypedJson(message)).toString("base64"),
      ...queueOptions,
    });
    return { messageId };
  };
}

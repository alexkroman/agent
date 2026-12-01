// Copyright 2026 the AAI authors. MIT license.
/**
 * `POST /:slug/workflow-progress` — a deployed run's PROGRESS channel: what
 * `stepReport()` writes, what `WorkflowClient.lastLine` reads, and what a page
 * polling `GET /workflows/runs/:id/stream` is answered from.
 *
 * The shape is `workflow-keys.ts`'s: a few methods behind one bearer check, the
 * slug taken from the BEARER and never from the body, and every field read before
 * an admin connection is reserved.
 *
 * ## What it closes
 *
 * A deployed run's journal has been durable since `workflow-journal.ts`; its
 * narration lived in `createMemoryStreams` inside a sandbox that self-exits after
 * `AGENT_IDLE_EXIT_MS`. A run resumed in a fresh sandbox reported into an empty
 * log, so a progress page lost its history and `lastLine` answered `undefined`
 * for a run that had been narrating fine.
 *
 * @internal
 */

import { PLATFORM_ROUTES } from "@alexkroman1/aai-runtime/internal";
import { HTTPException } from "hono/http-exception";
import { isOneOf, requiredString } from "../_body-fields.ts";
import type { AppContext } from "../context.ts";
import { createLogger } from "../logger.ts";
import {
  guestSlug,
  guestTrace,
  notConfigured,
  type PlatformCall,
  readMethodBody,
  withReserved,
} from "../platform/_route.ts";
import type { AdminDb } from "../platform/lock.ts";
import * as progress from "../platform/workflow-progress.ts";

const log = createLogger("workflow.progress");

/** This route's own path under `/:slug`, from the table both ends read. */
export const WORKFLOW_PROGRESS_ROUTE = PLATFORM_ROUTES.workflowProgress;

/**
 * Cap on a request body.
 *
 * A write carries ONE chunk — a line of narration, or one structured `stepEmit`
 * segment — so this is far below the journal's 8 MiB. It bounds what one write
 * can put in the platform's database, where a namespace holds up to
 * `STREAM_CAP + STREAM_SLACK` of them: 1,100 chunks at this cap is a few hundred
 * megabytes, which is the reason not to raise it casually. A write past it is a
 * 413 that `stepReport`/`stepEmit` swallow — the run keeps going, the line is lost.
 */
export const MAX_WORKFLOW_PROGRESS_BODY_BYTES = 262_144;

/**
 * Longest run id or namespace this route stores.
 *
 * A run id is the engine's own ULID-shaped string and a namespace a constant in
 * an author's code; both are KEY columns here, and the guest chooses them, so an
 * unbounded one is unbounded index bytes. Far above anything real.
 */
export const MAX_PROGRESS_KEY_LENGTH = 200;

const METHODS = ["write", "read", "tail"] as const;

type Method = (typeof METHODS)[number];

function isMethod(value: unknown): value is Method {
  return isOneOf(METHODS, value);
}

/**
 * A read's signed cursor: `null`/absent for "everything", or any integer — see
 * `StreamRead.startIndex` in the runtime for both readings.
 */
function startIndexOf(body: Record<string, unknown>): number | undefined {
  const value = body.startIndex;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new HTTPException(400, { message: "startIndex must be an integer or null" });
  }
  return value;
}

/** A required key field, refused past {@link MAX_PROGRESS_KEY_LENGTH}. */
function boundedKey(body: Record<string, unknown>, key: string): string {
  const value = requiredString(body, key);
  if (value.length > MAX_PROGRESS_KEY_LENGTH) {
    throw new HTTPException(400, {
      message: `${key} must be at most ${MAX_PROGRESS_KEY_LENGTH} characters`,
    });
  }
  return value;
}

/** A chunk's encoded value — the codec's text, never interpreted here. */
function chunkValue(body: Record<string, unknown>): string {
  const value = body.value;
  if (typeof value !== "string") {
    throw new HTTPException(400, { message: "value must be a string" });
  }
  return value;
}

export type WorkflowProgressHandlerOptions = { adminDb?: AdminDb | undefined };

/**
 * Build the workflow-progress handler.
 *
 * @internal
 */
export function createWorkflowProgressHandler(
  opts: WorkflowProgressHandlerOptions,
): (c: AppContext) => Promise<Response> {
  return async (c) => {
    const slug = await guestSlug(c);
    const adminDb = opts.adminDb;
    // 501, like the journal and keys routes: no platform database on this
    // deployment, and a retry will not make one.
    if (!adminDb) throw notConfigured("platform workflow progress");
    const { method, fields } = await readMethodBody(c, isMethod, "workflow-progress");
    // Read BEFORE the reservation — see `PlatformCall`.
    const call = plan(method, slug, fields);
    return await withReserved(
      adminDb,
      {
        log,
        failure: "workflow-progress call failed",
        detail: { slug, method },
        trace: guestTrace(c),
        // No `statusFor`: no method has a domain refusal, so every remaining
        // failure is the store being unavailable — the generic 503.
      },
      async (sql) => c.json({ result: await call(sql) }, 200),
    );
  };
}

function plan(method: Method, slug: string, body: Record<string, unknown>): PlatformCall {
  const runId = boundedKey(body, "runId");
  // Required, never defaulted here: the client normalizes a blank namespace to
  // the default channel (`streamNamespace`), so one owner decides that rule.
  const namespace = boundedKey(body, "namespace");
  switch (method) {
    case "write": {
      const value = chunkValue(body);
      return (sql) => progress.writeProgress(sql, slug, runId, namespace, value);
    }
    case "read": {
      const startIndex = startIndexOf(body);
      return (sql) => progress.readProgress(sql, slug, runId, namespace, startIndex);
    }
    case "tail":
      return (sql) => progress.progressTail(sql, slug, runId, namespace);
    default: {
      // Unreachable: the arms exhaust `Method`, and this assignment keeps that
      // true when a method is added.
      const unreachable: never = method;
      throw new HTTPException(400, { message: `unknown method ${String(unreachable)}` });
    }
  }
}

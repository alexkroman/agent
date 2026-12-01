// Copyright 2026 the AAI authors. MIT license.
/**
 * The third {@link StreamStore}: a run's progress channel over HTTP.
 *
 * A deployed run's journal has been durable since `journal/backends/platform.ts`,
 * and its narration was not: `stepReport()` wrote into `createMemoryStreams` inside
 * a sandbox that self-exits after `AGENT_IDLE_EXIT_MS`. A run resumed in a fresh
 * sandbox then reported into an empty log, a page polling it saw the history
 * vanish, and `WorkflowClient.lastLine` answered `undefined` for a run that had
 * been reporting fine. This is the journal's gap one table over, the same one
 * `keys-platform.ts` closed for the correlation index.
 *
 * ## A third implementation, not a new design
 *
 * Every method is one `POST` to `/:slug/workflow-progress`, and the platform runs
 * the statements the self-hosted store does (`aai-server/platform/
 * workflow-progress.ts` mirrors `streams-postgres.ts`, with the slug added to every
 * key). `workflow/streams-conformance.ts` holds all three to one case list.
 *
 * ## The codec runs HERE
 *
 * A chunk is an author value — `stepEmit` may send a structured segment holding a
 * `Uint8Array` — so it crosses as `workflow/typed-json.ts` TEXT, the journal's
 * rule, and the platform stores the text without interpreting it.
 *
 * ## What a failure does
 *
 * Every method propagates. A failed WRITE is swallowed one layer up, by
 * `stepReport`/`stepEmit` ("a run must not fail because its narration could not be
 * written"), so nothing here may retry or soften it; a failed READ is the stream
 * route's 5xx.
 *
 * @internal
 */

import { isRecord } from "@alexkroman1/aai/utils";
import { PLATFORM_ROUTES, type PlatformEndpoint, platformResult } from "../platform/index.ts";
import {
  boundedStartIndex,
  encodeChunk,
  type StreamChunk,
  type StreamRead,
  type StreamStore,
  streamNamespace,
  toStreamChunk,
} from "./streams.ts";

/**
 * How long one progress call may take.
 *
 * Shorter than the journal's 15 s: a write is AWAITED by the step that narrates —
 * `stepReport` is held like a journal call — so a hung socket here delays real work
 * for a line a reader may never look at. One indexed upsert or range read on the
 * platform's own network finishes far inside this.
 */
const PROGRESS_TIMEOUT_MS = 5000;

async function call(
  opts: PlatformEndpoint,
  method: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  return await platformResult(opts, {
    route: PLATFORM_ROUTES.workflowProgress,
    label: `workflow-progress ${method}`,
    timeoutMs: PROGRESS_TIMEOUT_MS,
    body: JSON.stringify({ method, ...body }),
    // No `errorFor`: no method has a typed refusal. Every non-2xx is the store
    // being unreachable, which `platformPost` already reports with its status.
  });
}

/** An integer off the wire, or a throw naming the method that sent something else. */
function index(value: unknown, method: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new Error(`workflow-progress ${method} answered a non-integer`);
  }
  return value;
}

/**
 * A chunk off the wire, or `undefined` for a row that is not one.
 *
 * Dropped rather than thrown on, which is the lax half of the same judgement
 * `keys-platform.ts`'s `lookup` makes: a reader asking for progress is better
 * served by the chunks that parse than by a 5xx over one that does not.
 */
function chunkOf(row: unknown): StreamChunk | undefined {
  if (!isRecord(row)) return undefined;
  const { idx, value } = row;
  if (typeof idx !== "number" || typeof value !== "string") return undefined;
  return toStreamChunk({ idx, value });
}

/**
 * A {@link StreamStore} over the platform's own database.
 *
 * @internal
 */
export function createPlatformStreams(opts: PlatformEndpoint): StreamStore {
  // `write`/`tail` take the canonical namespace, as every store does; see
  // `createPostgresStreams`.
  return {
    async write(runId: string, namespace: string, value: unknown): Promise<number> {
      const answer = index(
        await call(opts, "write", { runId, namespace, value: encodeChunk(value) }),
        "write",
      );
      // `-1` is the platform REFUSING the write — a run id it holds no run for,
      // or a run past its channel cap. Thrown rather than returned so it is
      // visible: `stepReport` swallows it (and logs it) as a lost line.
      if (answer < 0) throw new Error("workflow-progress write refused by the platform");
      return answer;
    },

    async read(runId: string, options: StreamRead): Promise<StreamChunk[]> {
      const rows = await call(opts, "read", {
        runId,
        namespace: streamNamespace(options.namespace),
        // `null` rather than absent, so the far side reads one spelling for
        // "every chunk still held" — the same answer as `0`.
        startIndex: boundedStartIndex(options.startIndex) ?? null,
      });
      if (!Array.isArray(rows)) return [];
      return rows.flatMap((row) => {
        const chunk = chunkOf(row);
        return chunk ? [chunk] : [];
      });
    },

    async tail(runId: string, namespace: string): Promise<number> {
      return index(await call(opts, "tail", { runId, namespace }), "tail");
    },
  };
}

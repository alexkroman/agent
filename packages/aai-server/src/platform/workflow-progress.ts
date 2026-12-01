// Copyright 2026 the AAI authors. MIT license.
/**
 * A deployed run's PROGRESS channel — the statements behind
 * `POST /:slug/workflow-progress`.
 *
 * The self-hosted store (`aai-runtime`'s `workflow/streams-postgres.ts`) with the
 * slug added to every key, exactly as `workflow-journal.ts` mirrors the journal.
 * `journal-ddl-parity.test.ts` holds the two tables to the runtime's DDL, and the
 * statements here are the runtime's with `slug = $1` in front, so read the
 * runtime module for the argument behind each:
 *
 * - **write** is one statement. The index comes from an upsert on the channel's
 *   tail row, which serializes concurrent writers onto distinct indices; the
 *   cap's drop rides the same statement and keeps the memory store's exact
 *   window, `STREAM_CAP` and `STREAM_SLACK` being the runtime's own constants.
 * - **read** is signed: a non-negative `startIndex` is an inclusive floor, a
 *   negative one the newest `|startIndex|` chunks, oldest first.
 * - **tail** is the tail row, or -1.
 *
 * Values are the codec's TEXT, stored and returned uninterpreted — the platform
 * never decodes an author value (`workflow-journal.ts` gives the reason).
 *
 * Retention rides the run's: `sweep_terminal_workflow_runs` deletes both tables'
 * rows with the run (`20261201000000_workflow_progress.sql`).
 *
 * @internal
 */

import { boundedStartIndex, STREAM_CAP, STREAM_SLACK } from "@alexkroman1/aai-runtime/internal";
import type { SqlExec } from "../sql-exec.ts";

const PROGRESS = "aai_platform.workflow_progress";
const TAILS = "aai_platform.workflow_progress_tails";

/**
 * How many channels one run may open.
 *
 * The per-channel cap bounds ONE `(run, namespace)`, and the guest — untrusted
 * agent code — names both, so without this a loop over fresh namespaces is
 * unbounded rows in the platform's database. A template uses one or two (the
 * narration, a transcript beside it); sixteen is room for that many times over.
 */
export const MAX_PROGRESS_NAMESPACES_PER_RUN = 16;

/** One chunk as the route answers it: the index and the codec's text. */
export type ProgressChunkRow = { idx: number; value: string };

/**
 * Append one chunk and answer its index, or `-1` when the write is REFUSED.
 *
 * Refused — nothing stored — when `(slug, runId)` is not a run in
 * `workflow_runs`, or when the run already has
 * {@link MAX_PROGRESS_NAMESPACES_PER_RUN} channels and this is a new one. The
 * first is what keeps every row reachable by the retention sweep, which deletes
 * progress WITH its run: a row under a run id that never existed would be kept
 * until the agent is deleted. `-1` is the engine's own "not written" (the write
 * site answers it when there is no store at all), and `stepReport` treats any
 * failure as a lost line, so a refusal never fails a run.
 *
 * **The cap is a counter on the RUN ROW** (`workflow_runs.progress_channels`). A
 * new channel takes a slot with a conditional `UPDATE … where progress_channels <
 * cap`; an UPDATE that waited on a concurrent one re-checks that `where` against
 * the row's newest version, so concurrent first writes to different namespaces
 * serialize there and exactly `cap` get through. A `count(*)` over the tail rows
 * could not do this — each statement reads its own snapshot, so N concurrent
 * first writes all saw the old count. An unknown run id matches no row and is
 * refused by the same statement. An EXISTING channel (the hot path) takes no slot
 * and no run-row lock. Two first writes to the SAME new namespace may both take a
 * slot, which errs toward the cap.
 */
export async function writeProgress(
  sql: SqlExec,
  slug: string,
  runId: string,
  namespace: string,
  value: string,
): Promise<number> {
  const [row] = await sql(
    `with fresh as (
       select not exists (
         select 1 from ${TAILS} t
          where t.slug = $1 and t.run_id = $2 and t.namespace = $3
       ) as is_new
     ),
     granted as (
       update aai_platform.workflow_runs r
          set progress_channels = r.progress_channels + 1
         from fresh
        where fresh.is_new
          and r.slug = $1
          and r.run_id = $2
          and r.progress_channels < $7
       returning 1
     ),
     head as (
       insert into ${TAILS} (slug, run_id, namespace, tail)
       select $1, $2, $3, 0 from fresh
        where not fresh.is_new or exists (select 1 from granted)
       on conflict (slug, run_id, namespace)
       do update set tail = ${TAILS}.tail + 1
       returning tail
     ),
     chunk as (
       insert into ${PROGRESS} (slug, run_id, namespace, idx, value)
       select $1, $2, $3, head.tail, $4 from head
       returning idx
     ),
     gate as (
       select head.tail - $5::bigint as floor from head
        where exists (
          select 1 from ${PROGRESS} e
           where e.slug = $1
             and e.run_id = $2
             and e.namespace = $3
             and e.idx = head.tail - $5::bigint - $6::bigint
        )
     ),
     dropped as (
       delete from ${PROGRESS} p
        using gate
        where p.slug = $1
          and p.run_id = $2
          and p.namespace = $3
          and p.idx <= gate.floor
     )
     select idx from chunk`,
    [slug, runId, namespace, value, STREAM_CAP, STREAM_SLACK, MAX_PROGRESS_NAMESPACES_PER_RUN],
  );
  return row ? Number(row.idx) : -1;
}

export async function readProgress(
  sql: SqlExec,
  slug: string,
  runId: string,
  namespace: string,
  cursor: number | undefined,
): Promise<ProgressChunkRow[]> {
  // The guest is untrusted, so the clamp its client applies is applied again.
  const startIndex = boundedStartIndex(cursor);
  const rows =
    startIndex !== undefined && startIndex < 0
      ? await sql(
          `select idx, value from (
             select idx, value from ${PROGRESS}
              where slug = $1 and run_id = $2 and namespace = $3
              order by idx desc
              limit $4
           ) newest order by idx`,
          [slug, runId, namespace, -startIndex],
        )
      : await sql(
          `select idx, value from ${PROGRESS}
            where slug = $1 and run_id = $2 and namespace = $3 and idx >= $4
            order by idx`,
          [slug, runId, namespace, Math.max(0, startIndex ?? 0)],
        );
  // `bigint` arrives as a STRING from the driver; the client checks for an
  // integer, so the conversion is owed here rather than left to it.
  return rows.map((row) => ({ idx: Number(row.idx), value: String(row.value) }));
}

export async function progressTail(
  sql: SqlExec,
  slug: string,
  runId: string,
  namespace: string,
): Promise<number> {
  const [row] = await sql(
    `select tail from ${TAILS} where slug = $1 and run_id = $2 and namespace = $3`,
    [slug, runId, namespace],
  );
  return row ? Number(row.tail) : -1;
}

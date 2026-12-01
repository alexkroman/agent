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

import { STREAM_CAP, STREAM_SLACK } from "@alexkroman1/aai-runtime/internal";
import type { SqlExec } from "../sql-exec.ts";

const PROGRESS = "aai_platform.workflow_progress";
const TAILS = "aai_platform.workflow_progress_tails";

/** One chunk as the route answers it: the index and the codec's text. */
export type ProgressChunkRow = { idx: number; value: string };

export async function writeProgress(
  sql: SqlExec,
  slug: string,
  runId: string,
  namespace: string,
  value: string,
): Promise<number> {
  const [row] = await sql(
    `with head as (
       insert into ${TAILS} (slug, run_id, namespace, tail)
       values ($1, $2, $3, 0)
       on conflict (slug, run_id, namespace)
       do update set tail = ${TAILS}.tail + 1
       returning tail
     ),
     chunk as (
       insert into ${PROGRESS} (slug, run_id, namespace, idx, value)
       select $1, $2, $3, head.tail, $4 from head
       returning idx
     ),
     dropped as (
       delete from ${PROGRESS} p
        using head
        where p.slug = $1
          and p.run_id = $2
          and p.namespace = $3
          and p.idx <= head.tail - $5::bigint
          and exists (
            select 1 from ${PROGRESS} e
             where e.slug = $1
               and e.run_id = $2
               and e.namespace = $3
               and e.idx = head.tail - $5::bigint - $6::bigint
          )
     )
     select idx from chunk`,
    [slug, runId, namespace, value, STREAM_CAP, STREAM_SLACK],
  );
  if (!row) throw new Error("workflow progress write returned no index");
  return Number(row.idx);
}

export async function readProgress(
  sql: SqlExec,
  slug: string,
  runId: string,
  namespace: string,
  startIndex: number | undefined,
): Promise<ProgressChunkRow[]> {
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
  return rows.flatMap((row) =>
    typeof row.value === "string" ? [{ idx: Number(row.idx), value: row.value }] : [],
  );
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

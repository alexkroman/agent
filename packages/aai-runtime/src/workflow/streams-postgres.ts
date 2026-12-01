// Copyright 2026 the AAI authors. MIT license.
/**
 * The {@link StreamStore} on a Postgres this deployment was GIVEN — the progress
 * channel's twin of `workflow/journal/backends/postgres.ts`.
 *
 * `createMemoryStreams` was the only progress store, so a run that outlived its
 * process kept its journal and lost its narration: a resumed run reported into
 * an empty log and `WorkflowClient.lastLine` answered `undefined` for a run that
 * had been reporting fine. Whatever deployment has a durable journal is now
 * handed the durable store beside it (`selectStreams` in `workflow/runtime.ts`).
 *
 * ## The contract is the memory store's, including its LOSSINESS
 *
 * `workflow/streams.ts` is the reference and its module doc is the argument:
 * indices are contiguous per `(run, namespace)`, `startIndex` is signed and its
 * non-negative reading INCLUSIVE, and a namespace keeps at most
 * `STREAM_CAP + STREAM_SLACK` chunks, dropping the oldest. The drop rule is the
 * memory store's exactly — when more than `CAP + SLACK` are held, keep the last
 * `CAP` — so the two backends retain the same window and
 * `workflow/streams-conformance.ts` can hold them to one case list.
 *
 * ## A write is ONE statement, and the tail row is why it is atomic
 *
 * See `CREATE_PROGRESS_TAILS` in `workflow/journal/schema.ts`: the index comes
 * from an upsert on the channel's tail row, which serializes concurrent writers.
 * The cap's drop rides the same statement. Its `exists` probe reads the
 * statement's snapshot, so under a concurrent writer it can see the drop one
 * write late — harmless for a store whose chunks are a courtesy.
 *
 * ## The tables come with the journal's
 *
 * They are in `workflowJournalDdl`, so `ensureWorkflowJournalSchema` — which
 * `aai dev` and a scaffolded `server.mjs` already call — creates them, and the
 * platform's migration is held to the same shape by `journal-ddl-parity.test.ts`.
 *
 * @internal
 */

import type { Db } from "@alexkroman1/aai/internal";
import { WORKFLOW_PROGRESS_TABLE, WORKFLOW_PROGRESS_TAIL_TABLE } from "./journal/schema.ts";
import {
  STREAM_CAP,
  STREAM_SLACK,
  type StreamChunk,
  type StreamRead,
  type StreamStore,
  streamNamespace,
} from "./streams.ts";
import { decodeStorageJson, encodeStorageJson } from "./typed-json.ts";

/**
 * A chunk's value as stored TEXT.
 *
 * `undefined` becomes `null`: `JSON.stringify(undefined)` is `undefined`, which
 * the `not null` column refuses, and a chunk an author wrote as "nothing" reading
 * back as `null` is the JSON wire's own answer anyway — the HTTP stream route
 * already serializes it that way.
 *
 * @internal
 */
export function encodeChunk(value: unknown): string {
  return encodeStorageJson(value) ?? "null";
}

/** A chunk row off either database, as the store's shape. */
export function toStreamChunk(row: { idx: string | number; value: string }): StreamChunk {
  return { index: Number(row.idx), value: decodeStorageJson(row.value) };
}

/**
 * The SQL for one write, parameterized by the two table names so the platform's
 * copy (`aai-server/platform/workflow-progress.ts`) can be read against it.
 *
 * `$1` run, `$2` namespace, `$3` encoded value, `$4` cap, `$5` slack.
 */
const WRITE = `with head as (
  insert into ${WORKFLOW_PROGRESS_TAIL_TABLE} (run_id, namespace, tail)
  values ($1, $2, 0)
  on conflict (run_id, namespace)
  do update set tail = ${WORKFLOW_PROGRESS_TAIL_TABLE}.tail + 1
  returning tail
),
chunk as (
  insert into ${WORKFLOW_PROGRESS_TABLE} (run_id, namespace, idx, value)
  select $1, $2, head.tail, $3 from head
  returning idx
),
dropped as (
  delete from ${WORKFLOW_PROGRESS_TABLE} p
   using head
   where p.run_id = $1
     and p.namespace = $2
     and p.idx <= head.tail - $4::bigint
     and exists (
       select 1 from ${WORKFLOW_PROGRESS_TABLE} e
        where e.run_id = $1
          and e.namespace = $2
          and e.idx = head.tail - $4::bigint - $5::bigint
     )
)
select idx from chunk`;

/**
 * A {@link StreamStore} over a database this deployment owns.
 *
 * @internal
 */
export function createPostgresStreams(options: { db: Db }): StreamStore {
  const { db } = options;
  return {
    async write(runId: string, namespace: string, value: unknown): Promise<number> {
      const [row] = await db.query<{ idx: string | number }>(WRITE, [
        runId,
        streamNamespace(namespace),
        encodeChunk(value),
        STREAM_CAP,
        STREAM_SLACK,
      ]);
      if (!row) throw new Error("workflow progress write returned no index");
      return Number(row.idx);
    },

    async read(runId: string, options: StreamRead): Promise<StreamChunk[]> {
      const namespace = streamNamespace(options.namespace);
      const from = options.startIndex;
      // From the END: the newest `|from|` chunks, returned oldest first like
      // every other read.
      const rows =
        from !== undefined && from < 0
          ? await db.query<{ idx: string; value: string }>(
              `select idx, value from (
                 select idx, value from ${WORKFLOW_PROGRESS_TABLE}
                  where run_id = $1 and namespace = $2
                  order by idx desc
                  limit $3
               ) newest order by idx`,
              [runId, namespace, -from],
            )
          : // An INCLUSIVE floor; `undefined` means the same as `0`.
            await db.query<{ idx: string; value: string }>(
              `select idx, value from ${WORKFLOW_PROGRESS_TABLE}
                where run_id = $1 and namespace = $2 and idx >= $3
                order by idx`,
              [runId, namespace, Math.max(0, from ?? 0)],
            );
      return rows.map(toStreamChunk);
    },

    async tail(runId: string, namespace: string): Promise<number> {
      const [row] = await db.query<{ tail: string | number }>(
        `select tail from ${WORKFLOW_PROGRESS_TAIL_TABLE} where run_id = $1 and namespace = $2`,
        [runId, streamNamespace(namespace)],
      );
      return row ? Number(row.tail) : -1;
    },
  };
}

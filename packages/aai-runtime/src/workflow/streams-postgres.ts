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
import { errorMessage } from "@alexkroman1/aai/utils";
import type { Logger } from "../logger.ts";
import { WORKFLOW_PROGRESS_TABLE, WORKFLOW_PROGRESS_TAIL_TABLE } from "./journal/schema.ts";
import {
  boundedStartIndex,
  createMemoryStreams,
  encodeChunk,
  STREAM_CAP,
  STREAM_SLACK,
  type StreamChunk,
  type StreamRead,
  type StreamStore,
  streamNamespace,
  toStreamChunk,
} from "./streams.ts";

/**
 * The SQL for one write — the reference the platform's hand-written copy
 * (`aai-server/platform/workflow-progress.ts`) is read against.
 *
 * The cap's drop is GATED: `gate` answers one row only when the channel holds
 * more than `CAP + SLACK` (its chunk at `tail - CAP - SLACK` still exists), so the
 * probe runs once per write and the range delete only on the write that is due.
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
gate as (
  select head.tail - $4::bigint as floor from head
   where exists (
     select 1 from ${WORKFLOW_PROGRESS_TABLE} e
      where e.run_id = $1
        and e.namespace = $2
        and e.idx = head.tail - $4::bigint - $5::bigint
   )
),
dropped as (
  delete from ${WORKFLOW_PROGRESS_TABLE} p
   using gate
   where p.run_id = $1
     and p.namespace = $2
     and p.idx <= gate.floor
)
select idx from chunk`;

/**
 * A {@link StreamStore} over a database this deployment owns.
 *
 * @internal
 */
export function createPostgresStreams(options: { db: Db }): StreamStore {
  // `write` and `tail` take the CANONICAL namespace — their callers normalize
  // (`replay.ts`, `engine.ts`); only `read`'s optional one is normalized here,
  // exactly as the memory store does.
  const { db } = options;
  return {
    async write(runId: string, namespace: string, value: unknown): Promise<number> {
      const [row] = await db.query<{ idx: string | number }>(WRITE, [
        runId,
        namespace,
        encodeChunk(value),
        STREAM_CAP,
        STREAM_SLACK,
      ]);
      if (!row) throw new Error("workflow progress write returned no index");
      return Number(row.idx);
    },

    async read(runId: string, options: StreamRead): Promise<StreamChunk[]> {
      const namespace = streamNamespace(options.namespace);
      const from = boundedStartIndex(options.startIndex);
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
        [runId, namespace],
      );
      return row ? Number(row.tail) : -1;
    },
  };
}

/** Postgres's `undefined_table`. */
const UNDEFINED_TABLE = "42P01";

function isUndefinedTable(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === UNDEFINED_TABLE;
}

/**
 * A durable store that falls back to MEMORY, loudly and once, when its tables are
 * missing.
 *
 * The tables come from the best-effort boot DDL (`ensureWorkflowJournalSchema`),
 * which a role without CREATE cannot apply. Before this store existed such a
 * deployment narrated from memory; without this it would lose every line instead
 * — each `stepReport` failure is swallowed at debug, and the stream route and
 * `lastLine` would throw. So the first `42P01` warns, naming the tables owed, and
 * this process keeps progress in memory from then on: the old behaviour, now said
 * out loud. Any other error propagates.
 *
 * @internal
 */
export function withMissingTableFallback(durable: StreamStore, logger: Logger): StreamStore {
  let active = durable;
  async function run<T>(op: (store: StreamStore) => Promise<T>): Promise<T> {
    const store = active;
    try {
      return await op(store);
    } catch (err: unknown) {
      if (store !== durable || !isUndefinedTable(err)) throw err;
      if (active === durable) {
        active = createMemoryStreams();
        logger.warn?.("Workflow progress tables missing — progress kept in memory", {
          tables: [WORKFLOW_PROGRESS_TABLE, WORKFLOW_PROGRESS_TAIL_TABLE],
          error: errorMessage(err),
          detail:
            "apply workflowJournalDdl() (or run ensureWorkflowJournalSchema with a role " +
            "that may CREATE) to make a run's progress survive a restart",
        });
      }
      return await op(active);
    }
  }
  return {
    write: (runId, namespace, value) => run((s) => s.write(runId, namespace, value)),
    read: (runId, options) => run((s) => s.read(runId, options)),
    tail: (runId, namespace) => run((s) => s.tail(runId, namespace)),
  };
}

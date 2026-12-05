// Copyright 2026 the AAI authors. MIT license.
/**
 * The workflow journal's SCHEMA: the five journal tables and the two progress
 * tables, their DDL, and the best-effort boot call that applies it.
 *
 * Split from `workflow/journal/postgres.ts` at the seam that file already had.
 * The store is a set of statements over these tables and never reasons about
 * their shape, so the two halves share only the names — which is also what
 * makes this the half other packages import: `aai-server` needs the table names
 * to declare them in a real migration, and needs none of the query bodies.
 *
 * {@link workflowJournalDdl} is the shape and whoever OWNS the database applies
 * it; {@link applyWorkflowJournalDdl} is the best-effort boot call for the two
 * operators who own their database and had no other way to act on it —
 * `aai dev` and the scaffold's `server.mjs`.
 *
 * @module
 */

import type { Db } from "@alexkroman1/aai/internal";
import { errorMessage } from "@alexkroman1/aai/utils";
import { withSchemaLock } from "../../_schema-lock.ts";
import {
  createSchemaDdl,
  qualifyTable,
  validateDbSchema,
  withRowLevelSecurity,
} from "../../db-schema.ts";
import type { Logger } from "../../logger.ts";
import { createPostgresDb } from "../../postgres-db.ts";

/**
 * One row per run.
 *
 * `aai_`-first for the reason `SESSION_STATE_TABLE` is: the studio counts every
 * base table in an app's schema and shows it as the AUTHOR's own usage, so a
 * table they did not create has to say whose it is.
 *
 * @internal
 */
export const WORKFLOW_RUN_TABLE = "aai_workflow_runs";

/** One row per settled step, plus the attempt counter and the two wait kinds. */
export const WORKFLOW_STEP_TABLE = "aai_workflow_steps";
/**
 * One row per OUTSTANDING attempt: a charge EXPIRES, so it needs a timestamp per
 * charge — see {@link CREATE_ATTEMPTS}.
 */
export const WORKFLOW_ATTEMPT_TABLE = "aai_workflow_attempt_leases";
export const WORKFLOW_SLEEP_TABLE = "aai_workflow_sleeps";
export const WORKFLOW_HOOK_TABLE = "aai_workflow_hooks";

/**
 * A run's PROGRESS channel — what `stepReport()` writes — one row per chunk.
 *
 * Beside the journal rather than in it: a chunk is a courtesy to a reader, never
 * read on replay, and capped (`workflow/streams.ts` has the argument). It lives
 * in the same DDL because it is owed by the same deployments — any that has a
 * durable journal — and a durable run beside an in-memory narration is the
 * asymmetry this table closes: a resumed run narrated into an empty log.
 */
export const WORKFLOW_PROGRESS_TABLE = "aai_workflow_progress";

/**
 * The last index written per `(run, namespace)`, which is what makes a write's
 * index ATOMIC: see {@link CREATE_PROGRESS_TAILS}.
 */
export const WORKFLOW_PROGRESS_TAIL_TABLE = "aai_workflow_progress_tails";

/**
 * `input` is NULLABLE, matching `aai_platform.workflow_runs`.
 *
 * A run's input is whatever the caller passed and a workflow declaring no schema
 * is handed it untouched, so `undefined` is representable — and the engine's own
 * refusal of a non-record input is what turns that into a legible abandoned run.
 * `not null` here made the same start fail inside the DRIVER instead, on the
 * only one of the three backends that had the constraint, so the three stopped
 * being one contract at exactly the boundary the platform migration's comment
 * claims differs by tenancy alone.
 */
const CREATE_RUNS = (t: string) => `create table if not exists ${t} (
  run_id text primary key,
  workflow text not null,
  status text not null,
  created_at bigint not null,
  input jsonb,
  output jsonb,
  error text,
  code_version text,
  label text,
  meta jsonb
)`;

/**
 * `meta` (`StartOptions.meta`) on a runs table created before the column was.
 *
 * A `create table if not exists` is a NO-OP on an existing table, so a column
 * added to it reaches only a fresh database; this reaches the rest. Nullable for
 * the reason `label` is: most runs carry none.
 *
 * **Looked up before it is altered**: an `alter table … add column if not
 * exists` takes the table's ACCESS EXCLUSIVE lock before it finds the column
 * already there, and this runs on every boot of every worker inside the schema
 * lock's transaction — so a bare one queued every live replica's run reads
 * behind each boot. The catalog read takes no lock on the table.
 */
const ALTER_RUNS_META = (t: string) => `do $$ begin
  if not exists (
    select 1 from pg_attribute
    where attrelid = to_regclass('${t}') and attname = 'meta' and not attisdropped
  ) then
    alter table ${t} add column if not exists meta jsonb;
  end if;
end $$`;

/**
 * `(workflow, created_at desc)` because `listRuns` is the only query that scans,
 * and it always filters by the declared key and orders newest first.
 */
const CREATE_RUNS_INDEX = (t: string) =>
  `create index if not exists ${WORKFLOW_RUN_TABLE}_recent on ${t} (workflow, created_at desc)`;

const CREATE_STEPS = (t: string) => `create table if not exists ${t} (
  run_id text not null,
  key text not null,
  name text not null,
  status text not null,
  output jsonb,
  error text,
  attempts integer not null,
  started_at bigint not null,
  finished_at bigint not null,
  primary key (run_id, key)
)`;

/**
 * Every outstanding attempt for one step key: WHO holds a charge, and since when.
 *
 * `holders` is a map of holder to the instant it claimed, and the primary key
 * stays `(run_id, key)` — ONE row per key, not one per holder. That is the
 * atomicity: two concurrent claims collide on this row, so the second blocks and
 * re-evaluates against the first's committed value. A row per holder conflicts
 * on nothing and both claims answer `1`, which is a step's ceiling bounding
 * nothing; `workflow/journal/_attempts.ts` carries the measurement.
 *
 * Instants are milliseconds since the epoch, as TEXT inside the map, like every
 * other instant in this schema (`finished_at`, `wake_at`) and deliberately not a
 * `timestamptz`: the engine compares them against its OWN clock, so a type that
 * made the database the clock would put the two on different ones. A charge's
 * instant is set by the CLAIM and never refreshed by a live holder — see
 * `ATTEMPT_LEASE_MS`, which argues the window and what a heartbeat would buy.
 */
const CREATE_ATTEMPTS = (t: string) => `create table if not exists ${t} (
  run_id text not null,
  key text not null,
  holders jsonb not null default '{}'::jsonb,
  primary key (run_id, key)
)`;

const CREATE_SLEEPS = (t: string) => `create table if not exists ${t} (
  run_id text not null,
  key text not null,
  wake_at bigint not null,
  woken boolean not null default false,
  correlation_id text,
  kind text not null,
  primary key (run_id, key)
)`;

/**
 * `token` is UNIQUE across every run, not per run.
 *
 * A signaller knows the token and not the run, so the index has to be global —
 * and the uniqueness is what turns two waits sharing a token into a refusal
 * rather than a signal resolving whichever row the planner reached first.
 */
const CREATE_HOOKS = (t: string) => `create table if not exists ${t} (
  run_id text not null,
  key text not null,
  token text not null unique,
  delivered boolean not null default false,
  payload jsonb,
  closed boolean not null default false,
  primary key (run_id, key)
)`;

/**
 * One progress chunk. `value` is the typed-JSON codec's TEXT, stored as `text`
 * rather than `jsonb`: nothing queries inside a chunk, and `jsonb` would reorder
 * an author's object keys on the way through — a narration should come back as
 * it was written.
 */
const CREATE_PROGRESS = (t: string) => `create table if not exists ${t} (
  run_id text not null,
  namespace text not null,
  idx bigint not null,
  value text not null,
  primary key (run_id, namespace, idx)
)`;

/**
 * One row per channel, holding its last index.
 *
 * The counter is a ROW rather than `max(idx) + 1` because a fan-out narrates from
 * many steps at once: two `max + 1` reads race to the same index and one insert
 * loses. An `insert … on conflict do update set tail = tail + 1 returning tail`
 * takes the row lock, so concurrent writers are serialized onto distinct indices
 * in one statement. It also outlives the cap's drops, which is what keeps an
 * index meaning the same chunk to a reader holding a cursor.
 */
const CREATE_PROGRESS_TAILS = (t: string) => `create table if not exists ${t} (
  run_id text not null,
  namespace text not null,
  tail bigint not null,
  primary key (run_id, namespace)
)`;

/**
 * The seven tables, for whoever owns the database.
 *
 * With a `schema`, it is created when missing and the tables go there. Every
 * table is created with row-level security enabled and no policies — a run's
 * input and output are an author's data, and on Supabase `public` is served to
 * the anon key (`../../db-schema.ts` has the argument and the guards).
 * `rowLevelSecurity: false` leaves it off, for a caller granting the tables to
 * a role that does not own them, which RLS with no policy would deny.
 *
 * @internal
 */
export function workflowJournalDdl(
  schema?: string,
  options: { rowLevelSecurity?: boolean } = {},
): string[] {
  const q = (table: string) => qualifyTable(table, schema);
  const statements = [
    ...(schema ? [createSchemaDdl(schema)] : []),
    CREATE_RUNS(q(WORKFLOW_RUN_TABLE)),
    ALTER_RUNS_META(q(WORKFLOW_RUN_TABLE)),
    CREATE_RUNS_INDEX(q(WORKFLOW_RUN_TABLE)),
    CREATE_STEPS(q(WORKFLOW_STEP_TABLE)),
    CREATE_ATTEMPTS(q(WORKFLOW_ATTEMPT_TABLE)),
    CREATE_SLEEPS(q(WORKFLOW_SLEEP_TABLE)),
    CREATE_HOOKS(q(WORKFLOW_HOOK_TABLE)),
    CREATE_PROGRESS(q(WORKFLOW_PROGRESS_TABLE)),
    CREATE_PROGRESS_TAILS(q(WORKFLOW_PROGRESS_TAIL_TABLE)),
  ];
  return options.rowLevelSecurity === false ? statements : withRowLevelSecurity(statements);
}

/**
 * Create the journal's tables on a database this deployment owns.
 *
 * **The half that was missing, and its absence broke every self-hosted durable
 * workflow.** `applyWorkflowJournalDdl` below existed from the start and had NO
 * production caller — so `aai dev` or a scaffolded `server.mjs` with a
 * `DATABASE_URL` printed `runStore: "postgres"` at boot and then died on the
 * first run with `42P01 relation "aai_workflow_runs" does not exist`. The boot
 * line said durable and nothing was.
 *
 * **PUBLIC, for the reason `ensureSessionStateSchema` is** — the operator who
 * needs it is not ours. `aai dev` could reach the applier through
 * `@alexkroman1/aai-runtime/internal`; `server.mjs` is a file that SHIPS to a
 * user and may import only the published surface, so a self-hosted deployment
 * could not apply the DDL it is contractually responsible for. That module
 * records the same rule one table over, and this is the second time it has been
 * the missing half rather than a convenience.
 *
 * It opens its OWN single-connection pool and closes it, again mirroring that
 * function: the caller has no `Db` yet, the runtime builds one from the same URL
 * afterwards, and a pool held open for six statements would sit against the
 * connection budget for the life of the process.
 *
 * `schema` is `AAI_DB_SCHEMA`, exactly as for `ensureSessionStateSchema`: the
 * schema is created when missing and the tables go there; unset (or `public`)
 * keeps them where they always were. Every table gets row-level security with
 * no policies either way.
 *
 * @public
 */
export async function ensureWorkflowJournalSchema(options: {
  url: string;
  logger: Logger;
  /** The schema to create the tables in, as `AAI_DB_SCHEMA` names it. Defaults to `public`. */
  schema?: string | undefined;
}): Promise<boolean> {
  // `max: 1` for the advisory lock's transaction — see `_schema-lock.ts`.
  const db = createPostgresDb({ url: options.url, max: 1 });
  try {
    const schema = validateDbSchema(options.schema);
    return await withSchemaLock(db, () =>
      applyWorkflowJournalDdl({ db, logger: options.logger, schema }),
    );
  } catch (err: unknown) {
    // `begin` or the lock failed — best-effort, as the statements are.
    options.logger.warn?.("Workflow journal schema not applied", { error: errorMessage(err) });
    return false;
  } finally {
    await db.close().catch(() => undefined);
  }
}

/**
 * Apply the DDL to a database this process OWNS, at boot, best-effort.
 *
 * Never fatal, for the reason `applySessionStateDdl` gives in full: a
 * self-hosted role that may not CREATE — because a real migration already made
 * these tables — must keep booting, and if they genuinely are absent the
 * backend's own error says exactly that, which is the better diagnostic.
 *
 * @internal
 */
export async function applyWorkflowJournalDdl(options: {
  db: Db;
  logger: Logger;
  schema?: string | undefined;
}): Promise<boolean> {
  try {
    for (const statement of workflowJournalDdl(options.schema)) await options.db.query(statement);
    return true;
  } catch (err: unknown) {
    options.logger.warn?.("Workflow journal schema not applied", { error: errorMessage(err) });
    return false;
  }
}

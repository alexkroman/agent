-- `aai_platform.workflow_runs.meta` — a run's READABLE metadata.
--
-- `ctx.workflows.start(def, input, { meta })` keeps a small, flat record the
-- author chose to make readable (`{ text, dueAt }` for a reminder) WITH the run,
-- so a tool listing or cancelling runs reads structured data back instead of
-- encoding it into `label` and parsing it out again. Written by the same
-- `createRun` that creates the run, read by every snapshot, reaped with the run.
--
-- ── Why NULLABLE ──
--
-- Optional on every run, as `label` is: a run started with none has none.
--
-- ── Why no CHECK on the size ──
--
-- The bound (`MAX_WORKFLOW_RUN_META_KEYS`, `MAX_WORKFLOW_RUN_META_BYTES`) is
-- enforced twice before this column sees a value — the client refuses it, and
-- the platform's guest handler (`guest-handlers/workflow-journal.ts`) refuses
-- what an untrusted guest sends with the same check — and
-- `journal-ddl-parity.test.ts` holds this column to the runtime's `meta jsonb`
-- by its whole definition.
--
-- RLS and grants are per-TABLE and unchanged, as for `label`.
--
-- Mirrors `aai-runtime`'s `workflow/journal/schema.ts` (`ALTER_RUNS_META`), so
-- the two stores stay one contract.

alter table aai_platform.workflow_runs
  add column if not exists meta jsonb;

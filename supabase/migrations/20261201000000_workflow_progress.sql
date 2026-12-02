-- A deployed run's PROGRESS channel, owned by the platform.
--
-- What `stepReport()` writes, what `WorkflowClient.lastLine` reads, and what a
-- page polling `GET /workflows/runs/:id/stream` is answered from. The journal has
-- been durable since `20260901000000_platform_workflow_journal.sql`; the
-- narration beside it lived in a `Map` inside a sandbox that self-exits after
-- `AGENT_IDLE_EXIT_MS`. A run resumed in a fresh sandbox therefore reported into
-- an empty log: the page lost its history, and `lastLine` answered `undefined`
-- for a run that had been narrating fine. This is the journal's gap one table
-- over, the one `20260903030000_workflow_run_keys.sql` closed for the key index.
--
-- Reached over `POST /:slug/workflow-progress` with the per-sandbox bearer
-- (`aai-server/guest-handlers/workflow-progress.ts`). The statements are the
-- self-hosted store's (`aai-runtime/workflow/streams-postgres.ts`) with the slug
-- in front, and `journal-ddl-parity.test.ts` holds these tables to the runtime's
-- `aai_workflow_progress` / `aai_workflow_progress_tails`.
--
-- ## Two tables, and the second is what makes a write atomic
--
-- A fan-out narrates from many steps at once, so `max(idx) + 1` races two writers
-- onto one index. The TAIL row is the counter: `insert … on conflict do update set
-- tail = tail + 1 returning tail` takes its row lock, so concurrent writers get
-- distinct indices in one statement. It also outlives the cap's drops, which is
-- what keeps an index naming the same chunk for a reader holding a cursor.
--
-- ## `value` is TEXT, not jsonb
--
-- It is the typed-JSON codec's text, stored and returned uninterpreted — nothing
-- queries inside a chunk, and `jsonb` would reorder an author's object keys.
--
-- ## Bounded per channel, swept with the run
--
-- A write drops the oldest chunks past `STREAM_CAP + STREAM_SLACK` in the same
-- statement, so a channel holds at most 1,100 rows. Rows go with their RUN: the
-- retention sweep is redefined below with two more arms, for the reason it names
-- every other child table — there is no cascade from `workflow_runs` to lean on.
-- A deleted agent's rows go by the `slug` cascade.
--
-- The guest names the run id and the namespace, so the write statement
-- (`aai-server/platform/workflow-progress.ts`) also REFUSES a run id that is not
-- a row of `workflow_runs` — every stored row is therefore one the sweep reaches
-- — and a seventeenth channel per run. A per-channel cap alone bounds nothing
-- when the channel name is the caller's.
--
-- The channel cap is counted on the RUN ROW (`progress_channels`, below): a new
-- channel takes a slot with a conditional `update … where progress_channels <
-- cap`, which a concurrent writer waits on and then re-checks against the row's
-- newest version. A `count(*)` over the tail rows cannot enforce it — each
-- statement reads its own snapshot, so concurrent first writes all see the old
-- count and all get through.
create table if not exists aai_platform.workflow_progress (
  slug text not null references aai_platform.agents (slug) on delete cascade,
  run_id text not null,
  namespace text not null,
  idx bigint not null,
  value text not null,
  primary key (slug, run_id, namespace, idx)
);

create table if not exists aai_platform.workflow_progress_tails (
  slug text not null references aai_platform.agents (slug) on delete cascade,
  run_id text not null,
  namespace text not null,
  tail bigint not null,
  primary key (slug, run_id, namespace)
);

-- The per-run channel counter — see above. Platform-only: a self-hosted
-- database belongs to its author, so the runtime's store has no channel cap.
alter table aai_platform.workflow_runs
  add column if not exists progress_channels integer not null default 0;

-- Same posture as every other `aai_platform` table: RLS on, no policies.
alter table aai_platform.workflow_progress enable row level security;
alter table aai_platform.workflow_progress_tails enable row level security;

-- `20261001010000_workflow_journal_contract.sql` is the version this replaces and
-- carries the argument for every line of it; a diff between the two should show
-- the two `gone_progress*` arms and nothing else.
create or replace function aai_platform.sweep_terminal_workflow_runs(
  retain_ms bigint default 30::bigint * 24 * 60 * 60 * 1000,
  batch integer default 5000
) returns integer
language plpgsql
set search_path = ''
as $fn$
declare
  cutoff bigint := (extract(epoch from now()) * 1000)::bigint - retain_ms;
  -- Ten batches at the default. A call that hits this leaves the rest for the
  -- next one rather than growing its own transaction.
  max_total integer := 10 * batch;
  removed integer := 0;
  removed_batch integer;
begin
  loop
    with doomed as (
      select r.slug, r.run_id
        from aai_platform.workflow_runs r
       where r.status in ('completed', 'failed', 'cancelled')
         and r.created_at < cutoff
       order by r.created_at
       limit batch
       for update skip locked
    ),
    gone_steps as (
      delete from aai_platform.workflow_steps s
       using doomed d where s.slug = d.slug and s.run_id = d.run_id
    ),
    gone_leases as (
      delete from aai_platform.workflow_attempt_leases l
       using doomed d where l.slug = d.slug and l.run_id = d.run_id
    ),
    gone_sleeps as (
      delete from aai_platform.workflow_sleeps sl
       using doomed d where sl.slug = d.slug and sl.run_id = d.run_id
    ),
    gone_hooks as (
      delete from aai_platform.workflow_hooks h
       using doomed d where h.slug = d.slug and h.run_id = d.run_id
    ),
    gone_progress as (
      delete from aai_platform.workflow_progress p
       using doomed d where p.slug = d.slug and p.run_id = d.run_id
    ),
    gone_progress_tails as (
      delete from aai_platform.workflow_progress_tails t
       using doomed d where t.slug = d.slug and t.run_id = d.run_id
    ),
    gone_runs as (
      delete from aai_platform.workflow_runs r
       using doomed d where r.slug = d.slug and r.run_id = d.run_id
       returning 1
    )
    select count(*)::integer into removed_batch from gone_runs;

    removed := removed + removed_batch;
    -- A short batch means the predicate is exhausted. `skip locked` can also
    -- shorten one, and stopping there is right: the rows somebody else holds are
    -- the next call's, not this transaction's to wait for.
    exit when removed_batch < batch;
    exit when removed >= max_total;
  end loop;
  raise notice 'aai-sweep-workflow-runs: removed % terminal run(s)', removed;
  return removed;
end
$fn$;

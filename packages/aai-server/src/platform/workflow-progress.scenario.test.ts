// Copyright 2026 the AAI authors. MIT license.
/**
 * The platform's progress statements over a real Postgres with the real
 * migrations applied.
 *
 * The `StreamStore` contract is aai-runtime's `streams-conformance.ts`, run over
 * memory, the self-hosted Postgres store and the platform CLIENT; this suite is
 * the platform's own SQL, which none of those arms reach. So it re-asserts the
 * contract's load-bearing cases here — the signed read, concurrent writers, the
 * cap's exact window — plus what only this side has: tenancy, and the cascade
 * from a deleted agent. The run-retention sweep is a FUNCTION, which this tier's
 * throwaway database does not build; `workflow-progress.test.ts` pins its body.
 */

import { STREAM_CAP, STREAM_SLACK } from "@alexkroman1/aai-runtime/internal";
import { beforeEach, expect, test } from "vitest";
import { describeWithPg } from "../_pg-test-utils.ts";
import { useThrowawayPlatformDb } from "../_workflow-queue-test-utils.ts";
import type { SqlExec } from "../sql-exec.ts";
import * as progress from "./workflow-progress.ts";

const SLUG = "wfp-tenant";
const OTHER = "wfp-neighbour";
const NS = "default";

describeWithPg("the platform's progress channel over a real Postgres", () => {
  const own = useThrowawayPlatformDb("wfprogress");
  const sql = (): SqlExec => own.sql();

  const seedAgent = (slug: string) =>
    sql()(
      `insert into aai_platform.agents
         (slug, credential_hashes, worker_hash, client_files, version)
       values ($1, '{}'::jsonb, '', '{}'::jsonb, 1) on conflict do nothing`,
      [slug],
    );

  beforeEach(async () => {
    await sql()("delete from aai_platform.agents");
    await seedAgent(SLUG);
    await seedAgent(OTHER);
    for (const slug of [SLUG, OTHER]) {
      for (const runId of RUNS) {
        await sql()(
          `insert into aai_platform.workflow_runs (slug, run_id, workflow, status, created_at)
           values ($1, $2, 'digest', 'running', $3)`,
          [slug, runId, Date.now()],
        );
      }
    }
  });

  /** Every run id a case writes to, registered as a real run on both slugs. */
  const RUNS = ["wrun_1", "wrun_s", "wrun_c", "wrun_cap", "wrun_shared", "wrun_gone", "wrun_ns"];

  const write = (runId: string, value: string, slug = SLUG, namespace = NS) =>
    progress.writeProgress(sql(), slug, runId, namespace, value);

  test("writes answer contiguous indices and read back in order, text uninterpreted", async () => {
    expect(await write("wrun_1", '"a"')).toBe(0);
    expect(await write("wrun_1", '{"zeta":1,"alpha":2}')).toBe(1);
    expect(await progress.progressTail(sql(), SLUG, "wrun_1", NS)).toBe(1);
    expect(await progress.readProgress(sql(), SLUG, "wrun_1", NS, undefined)).toEqual([
      { idx: 0, value: '"a"' },
      // Byte-for-byte: a `jsonb` column would have sorted these keys.
      { idx: 1, value: '{"zeta":1,"alpha":2}' },
    ]);
  });

  test("an unwritten channel has tail -1 and reads empty", async () => {
    expect(await progress.progressTail(sql(), SLUG, "wrun_none", NS)).toBe(-1);
    expect(await progress.readProgress(sql(), SLUG, "wrun_none", NS, -1)).toEqual([]);
  });

  test("the read is SIGNED: an inclusive floor, or the newest from the end", async () => {
    for (const v of ['"a"', '"b"', '"c"']) await write("wrun_s", v);
    const at = (start: number | undefined) =>
      progress
        .readProgress(sql(), SLUG, "wrun_s", NS, start)
        .then((rows) => rows.map((r) => r.idx));
    expect(await at(0)).toEqual([0, 1, 2]);
    expect(await at(1)).toEqual([1, 2]);
    expect(await at(3)).toEqual([]);
    expect(await at(-1)).toEqual([2]);
    expect(await at(-2)).toEqual([1, 2]);
  });

  test("concurrent writers get DISTINCT indices", async () => {
    const n = 20;
    const indices = await Promise.all(
      Array.from({ length: n }, (_, i) => write("wrun_c", JSON.stringify(i))),
    );
    expect([...indices].sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i));
  });

  test("the cap keeps the memory store's exact window", { timeout: 60_000 }, async () => {
    const written = STREAM_CAP + STREAM_SLACK + 1;
    for (let i = 0; i < written; i++) await write("wrun_cap", JSON.stringify(i));
    const held = await progress.readProgress(sql(), SLUG, "wrun_cap", NS, undefined);
    expect(held).toHaveLength(STREAM_CAP);
    expect(held[0]?.idx).toBe(written - STREAM_CAP);
    expect(held.at(-1)?.idx).toBe(written - 1);
  });

  test("a slug reaches only its own channel, even under the same run id", async () => {
    await write("wrun_shared", '"mine"');
    expect(await progress.readProgress(sql(), OTHER, "wrun_shared", NS, undefined)).toEqual([]);
    expect(await progress.progressTail(sql(), OTHER, "wrun_shared", NS)).toBe(-1);
    // And the neighbour's own sequence starts at 0, not after ours.
    expect(await write("wrun_shared", '"theirs"', OTHER)).toBe(0);
  });

  test("a write to a run id that is not a run is REFUSED, and stores nothing", async () => {
    // The guest names the run id. Rows under one that never existed would
    // escape the retention sweep, which deletes progress with its run.
    expect(await write("wrun_never_started", '"x"')).toBe(-1);
    const rows = await sql()(
      `select 1 from aai_platform.workflow_progress where run_id = 'wrun_never_started'
       union all
       select 1 from aai_platform.workflow_progress_tails where run_id = 'wrun_never_started'`,
    );
    expect(rows).toEqual([]);
  });

  test("a run may open at most MAX_PROGRESS_NAMESPACES_PER_RUN channels", async () => {
    const max = progress.MAX_PROGRESS_NAMESPACES_PER_RUN;
    for (let i = 0; i < max; i++) expect(await write("wrun_ns", '"x"', SLUG, `ns-${i}`)).toBe(0);
    // One more NEW channel is refused…
    expect(await write("wrun_ns", '"x"', SLUG, "one-too-many")).toBe(-1);
    // …while an existing one keeps taking writes.
    expect(await write("wrun_ns", '"y"', SLUG, "ns-0")).toBe(1);
  });

  test("CONCURRENT first writes to new namespaces still open exactly the cap", async () => {
    // The race a `count(*)` check lost: every statement saw the old count. The
    // slot counter on the run row serializes them (pool of 4, so they overlap).
    const max = progress.MAX_PROGRESS_NAMESPACES_PER_RUN;
    const attempts = max * 3;
    const answers = await Promise.all(
      Array.from({ length: attempts }, (_, i) => write("wrun_ns", '"x"', SLUG, `race-${i}`)),
    );
    expect(answers.filter((a) => a === 0)).toHaveLength(max);
    expect(answers.filter((a) => a === -1)).toHaveLength(attempts - max);
    const [channels] = await sql()(
      `select count(*)::int as n from aai_platform.workflow_progress_tails
        where slug = $1 and run_id = 'wrun_ns'`,
      [SLUG],
    );
    expect(channels?.n).toBe(max);
  });

  test("an extreme cursor is clamped, never a database error", async () => {
    for (const v of ['"a"', '"b"']) await write("wrun_s", v);
    const at = (start: number) =>
      progress
        .readProgress(sql(), SLUG, "wrun_s", NS, start)
        .then((rows) => rows.map((r) => r.idx));
    expect(await at(-1e20)).toEqual([0, 1]);
    expect(await at(1e20)).toEqual([]);
  });

  test("deleting an agent cascades to its progress", async () => {
    await write("wrun_gone", '"x"');
    await sql()("delete from aai_platform.agents where slug = $1", [SLUG]);
    const left = await sql()(
      "select count(*)::int as n from aai_platform.workflow_progress where slug = $1",
      [SLUG],
    );
    expect(left[0]?.n).toBe(0);
  });
});

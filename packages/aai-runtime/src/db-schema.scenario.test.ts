// Copyright 2026 the AAI authors. MIT license.
/**
 * `AAI_DB_SCHEMA` and the row-level security on every runtime table, over a
 * real Postgres.
 *
 * `db-schema.test.ts` holds the statement lists; what only a catalog can say
 * is here:
 *
 * - the self-hosted door, handed `AAI_DB_SCHEMA` for a schema that does not
 *   exist yet, CREATES it and puts every table it owes there, each with RLS on;
 * - the runtime's own pool (`openAppDb` with the schema) reads and writes
 *   those tables through unqualified SQL — the pinned `search_path` — and the
 *   tables a store creates LAZILY (the key index) land there secured too;
 * - the OWNER is unaffected by RLS with no policies, while another role
 *   granted the table sees no rows and may insert none — the anon key's
 *   position on Supabase.
 *
 * ```sh
 * pnpm test:pg pnpm --filter @alexkroman1/aai-runtime test:scenario
 * ```
 */

import { agent } from "@alexkroman1/aai";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { silentLogger } from "./_logger-test-utils.ts";
import { describeWithPg, pgUrl } from "./_pg-test-utils.ts";
import { openAppDb } from "./app-db.ts";
import { DB_SCHEMA_ENV } from "./db-schema.ts";
import { createPostgresDb } from "./postgres-db.ts";
import type { AgentServer } from "./server/index.ts";
import { createAgentServer } from "./server/index.ts";
import {
  createPostgresStateBackend,
  SESSION_CLIENT_TABLE,
  SESSION_EVENT_TABLE,
  SESSION_STATE_TABLE,
} from "./session-state/backends/postgres.ts";
import {
  WORKFLOW_ATTEMPT_TABLE,
  WORKFLOW_HOOK_TABLE,
  WORKFLOW_PROGRESS_TABLE,
  WORKFLOW_PROGRESS_TAIL_TABLE,
  WORKFLOW_RUN_TABLE,
  WORKFLOW_SLEEP_TABLE,
  WORKFLOW_STEP_TABLE,
} from "./workflow/journal/schema.ts";
import { createPostgresKeyStore, WORKFLOW_KEYS_TABLE } from "./workflow/keys.ts";

/** Distinct from every other pg suite's schema, and NOT app-shaped (`app_<hex>`). */
const SCHEMA = "aai_db_schema_spec";
/**
 * The schema the creation case names — its own, because the door memoizes its
 * DDL per (URL, schema) for the life of the process and vitest may run that
 * case after another one has already booted on {@link SCHEMA}.
 */
const FRESH_SCHEMA = "aai_db_schema_spec_fresh";
/** The schema the default-path case pins through the URL, as the older suites do. */
const PLAIN_SCHEMA = "aai_db_schema_spec_plain";
/** A role standing in for Supabase's `anon`: granted the tables, owning none. */
const OUTSIDER = "aai_db_schema_spec_outsider";

const OWED_TABLES = [
  SESSION_STATE_TABLE,
  SESSION_EVENT_TABLE,
  SESSION_CLIENT_TABLE,
  WORKFLOW_RUN_TABLE,
  WORKFLOW_STEP_TABLE,
  WORKFLOW_ATTEMPT_TABLE,
  WORKFLOW_SLEEP_TABLE,
  WORKFLOW_HOOK_TABLE,
  WORKFLOW_PROGRESS_TABLE,
  WORKFLOW_PROGRESS_TAIL_TABLE,
] as const;

describeWithPg("AAI_DB_SCHEMA and row-level security on the runtime's tables", () => {
  let admin: ReturnType<typeof createPostgresDb>;
  const running: AgentServer[] = [];

  async function reset(): Promise<void> {
    await admin.query(`drop schema if exists ${SCHEMA} cascade`);
    await admin.query(`drop schema if exists ${FRESH_SCHEMA} cascade`);
    await admin.query(`drop schema if exists ${PLAIN_SCHEMA} cascade`);
    await admin.query(`drop role if exists ${OUTSIDER}`);
  }

  beforeAll(async () => {
    // `pgUrl()` inside the hook, never at the top of the describe body — a
    // skipped describe's callback still runs during collection.
    admin = createPostgresDb({ url: pgUrl() });
    await reset();
  });

  afterEach(async () => {
    for (const server of running.splice(0)) await server.close();
  });

  afterAll(async () => {
    await reset();
    await admin.close();
  });

  /** Each owed table's RLS flag in `schema` — `undefined` when it is absent. */
  async function security(
    schema: string,
    tables: readonly string[],
  ): Promise<Record<string, boolean | undefined>> {
    const out: Record<string, boolean | undefined> = {};
    for (const table of tables) {
      const rows = await admin.query<{ rls: boolean }>(
        "select relrowsecurity as rls from pg_class where oid = to_regclass($1)",
        [`${schema}.${table}`],
      );
      out[table] = rows[0]?.rls;
    }
    return out;
  }

  async function boot(env: Record<string, string>): Promise<AgentServer> {
    const server = createAgentServer({
      agent: agent({ name: "Schema probe" }),
      env: { ASSEMBLYAI_API_KEY: "not-dialled", ...env },
      logger: silentLogger,
    });
    running.push(server);
    await server.listen(0);
    return server;
  }

  test("the door creates the schema, every owed table in it, and RLS on each", async () => {
    const before = await admin.query("select 1 from pg_namespace where nspname = $1", [
      FRESH_SCHEMA,
    ]);
    expect(before).toEqual([]);

    await boot({ DATABASE_URL: pgUrl(), [DB_SCHEMA_ENV]: FRESH_SCHEMA });

    expect(await security(FRESH_SCHEMA, OWED_TABLES)).toEqual(
      Object.fromEntries(OWED_TABLES.map((table) => [table, true])),
    );
  });

  test("without AAI_DB_SCHEMA the tables stay where search_path puts them, secured", async () => {
    await admin.query(`create schema ${PLAIN_SCHEMA}`);
    await boot({ DATABASE_URL: `${pgUrl()}?options=-c%20search_path%3D${PLAIN_SCHEMA}` });

    expect(await security(PLAIN_SCHEMA, OWED_TABLES)).toEqual(
      Object.fromEntries(OWED_TABLES.map((table) => [table, true])),
    );
  });

  describe("the runtime's pool, pinned to the schema", () => {
    test("reads and writes through unqualified SQL, and a lazy table lands there secured", async () => {
      await boot({ DATABASE_URL: pgUrl(), [DB_SCHEMA_ENV]: SCHEMA });
      // The lease `createRuntime` takes: no schema in the URL, only the pin.
      const db = openAppDb(pgUrl(), { schema: SCHEMA });
      try {
        const backend = createPostgresStateBackend({ db });
        await backend.commit("schema-spec", new Map([["cart", "[1]"]]));
        expect(await backend.load("schema-spec")).toEqual(new Map([["cart", "[1]"]]));
        // In THIS schema, as the owner wrote it.
        const rows = await admin.query<{ n: number }>(
          `select count(*)::int as n from ${SCHEMA}.${SESSION_STATE_TABLE} where session_id = $1`,
          ["schema-spec"],
        );
        expect(rows[0]?.n).toBe(1);

        // The key index creates its table on first use, on this same pool.
        const keys = createPostgresKeyStore(db);
        await keys.record("wf", "k", "01J00000000000000000000000");
        expect(await keys.lookup("wf", "k", 5)).toEqual(["01J00000000000000000000000"]);
        expect(await security(SCHEMA, [WORKFLOW_KEYS_TABLE])).toEqual({
          [WORKFLOW_KEYS_TABLE]: true,
        });
      } finally {
        await db.close();
      }
    });

    test("a role that is granted a table but does not own it sees nothing and writes nothing", async () => {
      await boot({ DATABASE_URL: pgUrl(), [DB_SCHEMA_ENV]: SCHEMA });
      await admin.query(
        `insert into ${SCHEMA}.${SESSION_STATE_TABLE} (session_id, slot, value)
         values ('outsider-spec', 's', '1') on conflict do nothing`,
      );
      // What `public`'s default privileges hand Supabase's `anon`: usage and
      // table grants. RLS with no policy is what stands between it and the rows.
      await admin.query(`create role ${OUTSIDER} nologin`);
      await admin.query(`grant ${OUTSIDER} to current_user`);
      await admin.query(`grant usage on schema ${SCHEMA} to ${OUTSIDER}`);
      await admin.query(`grant select, insert on ${SCHEMA}.${SESSION_STATE_TABLE} to ${OUTSIDER}`);

      const held = await admin.reserve();
      try {
        await held.query(`set role ${OUTSIDER}`);
        const seen = await held.query<{ n: number }>(
          `select count(*)::int as n from ${SCHEMA}.${SESSION_STATE_TABLE}`,
        );
        expect(seen[0]?.n).toBe(0);
        await expect(
          held.query(
            `insert into ${SCHEMA}.${SESSION_STATE_TABLE} (session_id, slot, value)
             values ('forged', 's', '1')`,
          ),
        ).rejects.toThrow(/row-level security/);
      } finally {
        await held.query("reset role").catch(() => undefined);
        held.release();
      }

      // And the owner — the role the runtime connects as — still sees its row.
      const owner = await admin.query<{ n: number }>(
        `select count(*)::int as n from ${SCHEMA}.${SESSION_STATE_TABLE} where session_id = $1`,
        ["outsider-spec"],
      );
      expect(owner[0]?.n).toBe(1);
    });
  });
});

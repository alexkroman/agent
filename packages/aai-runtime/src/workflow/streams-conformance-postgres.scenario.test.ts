// Copyright 2026 the AAI authors. MIT license.

import { afterAll, beforeAll } from "vitest";
import { describeWithPg, pgUrl } from "../_pg-test-utils.ts";
import { createPostgresDb } from "../postgres-db.ts";
import { workflowJournalDdl } from "./journal/schema.ts";
import type { StreamStore } from "./streams.ts";
import { streamConformance, streamRunIds } from "./streams-conformance.ts";
import { createPostgresStreams } from "./streams-postgres.ts";

/** Not app-shaped, so the platform's TTL sweep leaves it alone. */
const SCHEMA = "wf_progress_conformance";

describeWithPg("the progress-store contract over a real Postgres", () => {
  let admin: ReturnType<typeof createPostgresDb>;
  /** A handle whose `search_path` is the test schema, as a self-hosted role's is. */
  let appDb: ReturnType<typeof createPostgresDb>;
  let store: StreamStore;

  beforeAll(async () => {
    // `pgUrl()` inside the hook, never at the top of this body: vitest EXECUTES a
    // skipped describe's callback to enumerate it.
    admin = createPostgresDb({ url: pgUrl() });
    await admin.query(`drop schema if exists ${SCHEMA} cascade`);
    await admin.query(`create schema ${SCHEMA}`);
    // The journal's OWN DDL, which is what `ensureWorkflowJournalSchema` applies
    // at a self-hosted boot — so this arm also proves the tables it owes exist.
    for (const statement of workflowJournalDdl(SCHEMA)) await admin.query(statement);
    appDb = createPostgresDb({ url: `${pgUrl()}?options=-c%20search_path%3D${SCHEMA}` });
    store = createPostgresStreams({ db: appDb });
  });

  afterAll(async () => {
    await appDb?.close();
    await admin.query(`drop schema if exists ${SCHEMA} cascade`);
    await admin.close();
  });

  streamConformance({ label: "postgres", streams: () => store, uid: streamRunIds("pg") });
});

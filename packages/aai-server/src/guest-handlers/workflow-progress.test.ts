// Copyright 2026 the AAI authors. MIT license.
/**
 * `POST /:slug/workflow-progress` — the route a deployed run's progress channel
 * calls.
 *
 * The statements are covered against a real Postgres, through the real runtime
 * client, in `platform/workflow-progress.scenario.test.ts`; the `StreamStore`
 * contract over the client in `aai-runtime`'s `streams-conformance.test.ts`. What
 * these assert is the ROUTE: the bearer gates it, the slug in every statement is
 * the bearer's, and a malformed call is refused before the database is touched.
 */

import { omitUndefined } from "@alexkroman1/aai/utils";
import { describe, expect, test } from "vitest";
import { createTestOrchestrator, type TestFetch } from "../_orchestrator-test-utils.ts";
import { bearerFor, deployAgent } from "../_request-test-utils.ts";
import { fakeAdminDbOver } from "../_sql-test-utils.ts";
import { MAX_PROGRESS_KEY_LENGTH, MAX_WORKFLOW_PROGRESS_BODY_BYTES } from "./workflow-progress.ts";

const MINE = "mine-agent";
const THEIRS = "theirs-agent";

async function platform() {
  const seen: { sql: string; params: unknown[] }[] = [];
  const adminDb = fakeAdminDbOver((sql, params) => {
    seen.push({ sql, params: params ?? [] });
    if (sql.includes("select idx from chunk")) return [{ idx: "0" }];
    if (sql.includes("select tail")) return [{ tail: "4" }];
    if (sql.includes("select idx, value")) return [{ idx: "3", value: '"line"' }];
    return [];
  });
  const harness = await createTestOrchestrator({ adminDb });
  for (const slug of [MINE, THEIRS]) await deployAgent(harness.fetch, slug);
  return { ...harness, seen };
}

function callRoute(
  fetch: TestFetch,
  slug: string,
  body: unknown,
  bearer?: string,
): Promise<Response> {
  const authorization = bearer === undefined ? undefined : `Bearer ${bearer}`;
  return fetch(`/${slug}/workflow-progress`, {
    method: "POST",
    headers: { "content-type": "application/json", ...omitUndefined({ authorization }) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const WRITE = { method: "write", runId: "wrun_1", namespace: "default", value: '"hello"' };
const READ = { method: "read", runId: "wrun_1", namespace: "default", startIndex: null };
const TAIL = { method: "tail", runId: "wrun_1", namespace: "default" };

describe("POST /:slug/workflow-progress", () => {
  describe("authorization", () => {
    test.each([
      ["no bearer", undefined],
      ["a guessed token", "0".repeat(64)],
    ])("refuses %s, and touches no statement", async (_label, bearer) => {
      const p = await platform();
      const res = await callRoute(p.fetch, MINE, WRITE, bearer);
      expect(res.status).toBe(401);
      expect(p.seen).toEqual([]);
    });

    test("refuses another agent's guest holding a valid token of its own", async () => {
      const p = await platform();
      const res = await callRoute(p.fetch, MINE, READ, await bearerFor(p.store, THEIRS));
      expect(res.status).toBe(401);
      expect(p.seen).toEqual([]);
    });
  });

  describe("the three methods", () => {
    test("write answers the index, with the BEARER's slug first in the statement", async () => {
      const p = await platform();
      const res = await callRoute(
        p.fetch,
        MINE,
        { ...WRITE, slug: THEIRS },
        await bearerFor(p.store, MINE),
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ result: 0 });
      // A `slug` in the body is ignored: tenancy comes from the bearer.
      expect(p.seen.at(-1)?.params.slice(0, 4)).toEqual([MINE, "wrun_1", "default", '"hello"']);
    });

    test("read answers integer indices and the stored text, uninterpreted", async () => {
      const p = await platform();
      const res = await callRoute(p.fetch, MINE, READ, await bearerFor(p.store, MINE));
      expect(await res.json()).toEqual({ result: [{ idx: 3, value: '"line"' }] });
    });

    test("a negative startIndex reads the newest chunks", async () => {
      const p = await platform();
      await callRoute(p.fetch, MINE, { ...READ, startIndex: -1 }, await bearerFor(p.store, MINE));
      const last = p.seen.at(-1);
      expect(last?.sql).toContain("order by idx desc");
      expect(last?.params).toEqual([MINE, "wrun_1", "default", 1]);
    });

    test("tail answers an integer", async () => {
      const p = await platform();
      const res = await callRoute(p.fetch, MINE, TAIL, await bearerFor(p.store, MINE));
      expect(await res.json()).toEqual({ result: 4 });
    });
  });

  describe("refusals happen before the database is touched", () => {
    test.each([
      ["an unknown method", { ...TAIL, method: "drop" }],
      ["a missing run id", { ...TAIL, runId: undefined }],
      ["a missing namespace", { ...TAIL, namespace: undefined }],
      ["a non-string value", { ...WRITE, value: { decoded: true } }],
      ["a fractional startIndex", { ...READ, startIndex: 1.5 }],
      ["a string startIndex", { ...READ, startIndex: "-1" }],
      ["a body that is not an object", "[]"],
      ["an over-long run id", { ...TAIL, runId: "r".repeat(MAX_PROGRESS_KEY_LENGTH + 1) }],
      ["an over-long namespace", { ...TAIL, namespace: "n".repeat(MAX_PROGRESS_KEY_LENGTH + 1) }],
    ])("400 on %s", async (_label, body) => {
      const p = await platform();
      const res = await callRoute(p.fetch, MINE, body, await bearerFor(p.store, MINE));
      expect(res.status).toBe(400);
      expect(p.seen.filter((s) => s.sql.includes("workflow_progress"))).toEqual([]);
    });

    test("413 on a chunk past the body cap", async () => {
      const p = await platform();
      const value = "x".repeat(MAX_WORKFLOW_PROGRESS_BODY_BYTES);
      const res = await callRoute(
        p.fetch,
        MINE,
        { ...WRITE, value },
        await bearerFor(p.store, MINE),
      );
      expect(res.status).toBe(413);
      expect(p.seen.filter((s) => s.sql.includes("workflow_progress"))).toEqual([]);
    });
  });

  test("501 when the deployment has no platform database", async () => {
    const harness = await createTestOrchestrator({});
    await deployAgent(harness.fetch, MINE);
    const res = await callRoute(harness.fetch, MINE, TAIL, await bearerFor(harness.store, MINE));
    expect(res.status).toBe(501);
  });
});

// Copyright 2026 the AAI authors. MIT license.
/**
 * Specs for `StartOptions.meta` and `FindOptions.statuses` through the client:
 * meta is checked before a run exists and rides every snapshot back, and
 * `find`/`recent` filter by status the way `findByKey` does.
 *
 * The adapter is a small in-memory one that keeps what `start` is told, which is
 * the contract `WdkAdapter.start` states for a storing adapter.
 */

import { workflow } from "@alexkroman1/aai";
import { omitUndefined } from "@alexkroman1/aai/utils";
import type { WorkflowBody, WorkflowRunStatus } from "@alexkroman1/aai/workflow-api";
import { describe, expect, test } from "vitest";
import { silentLogger } from "../_logger-test-utils.ts";
import { createWorkflowClient, type WdkAdapter, type WdkRunRecord } from "./client.ts";
import { createMemoryKeyStore } from "./keys.ts";
import type { WdkStartOptions } from "./wdk-types.ts";

const remind = workflow({ run: (() => Promise.resolve()) as WorkflowBody<unknown, void> });

/** A storing adapter: every `start` becomes a `pending` record, newest last. */
function storingAdapter() {
  const runs: WdkRunRecord[] = [];
  const reject = () => Promise.reject(new Error("not used here"));
  const wdk: WdkAdapter = {
    async start(name: string, _args: unknown[], options?: WdkStartOptions) {
      const runId = `wrun_${runs.length + 1}`;
      runs.push({
        runId,
        workflowName: name,
        status: "pending",
        createdAt: runs.length + 1,
        ...omitUndefined({ label: options?.label, meta: options?.meta }),
      });
      await options?.index?.(runId);
      return runId;
    },
    getRun: async (runId) => runs.find((r) => r.runId === runId),
    listRuns: async (_name, limit) => [...runs].reverse().slice(0, limit),
    cancel: async () => true,
    wakeUp: async () => 0,
    signal: async () => false,
    readStream: () => ReadableStream.from<unknown>([]),
    streamTail: async () => -1,
    readOutput: reject,
  };
  const setStatus = (runId: string, status: WorkflowRunStatus) => {
    const at = runs.findIndex((r) => r.runId === runId);
    const run = runs[at];
    if (run) runs[at] = { ...run, status };
  };
  return { wdk, setStatus };
}

function makeClient() {
  const { wdk, setStatus } = storingAdapter();
  const client = createWorkflowClient({
    workflows: { remind },
    keys: createMemoryKeyStore(),
    wdk,
    logger: silentLogger,
  });
  return { client, setStatus };
}

describe("StartOptions.meta", () => {
  test("rides every snapshot back: get, find and recent", async () => {
    const { client } = makeClient();
    const meta = { text: "call the plumber", dueAt: 1_767_283_200_000, daily: false, tz: null };
    const runId = await client.start(remind, {}, { key: "kitchen", meta });
    expect((await client.get(runId))?.meta).toEqual(meta);
    expect((await client.find(remind, "kitchen"))[0]?.meta).toEqual(meta);
    expect((await client.recent(remind))[0]?.meta).toEqual(meta);
  });

  test("is a COPY: mutating the object after start changes nothing recorded", async () => {
    const { client } = makeClient();
    const meta: Record<string, string> = { text: "plumber" };
    const runId = await client.start(remind, {}, { meta });
    meta.text = "changed";
    expect((await client.get(runId))?.meta).toEqual({ text: "plumber" });
  });

  test("absent, or an empty record, means no meta on the snapshot", async () => {
    const { client } = makeClient();
    const none = await client.start(remind, {});
    const empty = await client.start(remind, {}, { meta: {} });
    expect(await client.get(none)).not.toHaveProperty("meta");
    expect(await client.get(empty)).not.toHaveProperty("meta");
  });

  test.each([
    [
      "more than 16 keys",
      Object.fromEntries([...new Array(17)].map((_, i) => [`k${i}`, i])),
      /17 keys/,
    ],
    ["over 2 KB as JSON", { text: "x".repeat(2100) }, /bytes as JSON/],
    // An untyped caller's values, as a script or a JSON body would hand them over.
    ["a nested value", JSON.parse('{"when":{"at":5}}'), /"when" must be/],
    ["a non-finite number", { dueAt: Number.NaN }, /"dueAt" must be/],
    ["an array", JSON.parse('["a"]'), /plain object/],
  ])("REJECTS %s, naming it, and starts nothing", async (_label, meta, message) => {
    const { client } = makeClient();
    await expect(client.start(remind, {}, { meta })).rejects.toThrow(message);
    expect(await client.recent(remind)).toEqual([]);
  });

  test("exactly at the caps is accepted", async () => {
    const { client } = makeClient();
    const sixteen = Object.fromEntries([...new Array(16)].map((_, i) => [`k${i}`, i]));
    await expect(client.start(remind, {}, { meta: sixteen })).resolves.toMatch(/^wrun_/);
    // `{"t":"…"}` is 8 bytes of framing.
    const full = { t: "x".repeat(2048 - 8) };
    await expect(client.start(remind, {}, { meta: full })).resolves.toMatch(/^wrun_/);
  });
});

describe("FindOptions.statuses", () => {
  async function threeRuns() {
    const made = makeClient();
    const ids = [
      await made.client.start(remind, {}, { key: "kitchen" }),
      await made.client.start(remind, {}, { key: "kitchen" }),
      await made.client.start(remind, {}, { key: "kitchen" }),
    ];
    made.setStatus(ids[0] ?? "", "completed");
    made.setStatus(ids[1] ?? "", "running");
    return { ...made, ids };
  }

  test("find keeps only the named statuses, newest first", async () => {
    const { client, ids } = await threeRuns();
    const live = await client.find(remind, "kitchen", { statuses: ["pending", "running"] });
    expect(live.map((r) => r.runId)).toEqual([ids[2], ids[1]]);
    const done = await client.find(remind, "kitchen", { statuses: ["completed"] });
    expect(done.map((r) => r.runId)).toEqual([ids[0]]);
  });

  test("omitted, every status; empty, none", async () => {
    const { client } = await threeRuns();
    expect(await client.find(remind, "kitchen")).toHaveLength(3);
    expect(await client.find(remind, "kitchen", { statuses: [] })).toEqual([]);
  });

  test("filters the `limit` newest, as findByKey does", async () => {
    const { client } = await threeRuns();
    // The newest one is pending, so a limit of one leaves nothing completed.
    expect(await client.find(remind, "kitchen", { limit: 1, statuses: ["completed"] })).toEqual([]);
  });

  test("recent applies it too", async () => {
    const { client, ids } = await threeRuns();
    const live = await client.recent(remind, { statuses: ["running"] });
    expect(live.map((r) => r.runId)).toEqual([ids[1]]);
  });
});

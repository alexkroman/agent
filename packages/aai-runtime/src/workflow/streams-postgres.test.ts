// Copyright 2026 the AAI authors. MIT license.
/**
 * The Postgres progress store's statements and row mapping, over a recording
 * `Db`. The behaviour — atomicity, the cap's window, the signed read — is the
 * real database's to answer, in `streams-conformance-postgres.scenario.test.ts`;
 * this pins what the store SENDS and how it reads what comes back.
 */

import { describe, expect, test, vi } from "vitest";
import { recordingDb } from "../_db-test-utils.ts";
import { encodeChunk, STREAM_CAP, STREAM_SLACK } from "./streams.ts";
import { createPostgresStreams, withMissingTableFallback } from "./streams-postgres.ts";

describe("createPostgresStreams", () => {
  test("write binds the run, the namespace, the encoded value and the cap", async () => {
    const db = recordingDb([[{ idx: "7" }]]);
    const index = await createPostgresStreams({ db }).write("wrun_1", "transcript", { at: 1 });
    // `bigint` arrives as a string from the driver; the store answers a number.
    expect(index).toBe(7);
    expect(db.issued[0]?.params).toEqual([
      "wrun_1",
      "transcript",
      '{"at":1}',
      STREAM_CAP,
      STREAM_SLACK,
    ]);
    expect(db.issued[0]?.sql).toContain("on conflict (run_id, namespace)");
    // The drop is gated, so the range delete is not attempted on every write.
    expect(db.issued[0]?.sql).toContain("using gate");
  });

  test("a write that returns no row is a throw, never index -1 or NaN", async () => {
    await expect(createPostgresStreams({ db: recordingDb() }).write("r", "n", 1)).rejects.toThrow(
      /no index/,
    );
  });

  test("a non-negative read is an inclusive floor, clamped at 0, and decodes its rows", async () => {
    const db = recordingDb([[{ idx: "2", value: '"two"' }], []]);
    const streams = createPostgresStreams({ db });
    expect(await streams.read("wrun_1", { startIndex: 2 })).toEqual([{ index: 2, value: "two" }]);
    await streams.read("wrun_1", {});
    expect(db.issued.map((s) => s.params)).toEqual([
      ["wrun_1", "default", 2],
      // Absent is the same read as 0.
      ["wrun_1", "default", 0],
    ]);
    expect(db.issued[0]?.sql).toContain("idx >= $3");
  });

  test("a negative read asks for the newest |startIndex|, oldest first", async () => {
    const db = recordingDb();
    await createPostgresStreams({ db }).read("wrun_1", { namespace: "t", startIndex: -3 });
    expect(db.issued[0]?.params).toEqual(["wrun_1", "t", 3]);
    expect(db.issued[0]?.sql).toContain("order by idx desc");
  });

  test("tail is the tail row as a number, or -1 when the channel was never written", async () => {
    const db = recordingDb([[{ tail: "41" }], []]);
    const streams = createPostgresStreams({ db });
    expect(await streams.tail("wrun_1", "default")).toBe(41);
    expect(await streams.tail("wrun_2", "default")).toBe(-1);
  });

  test("an undefined chunk is stored as null, which the column can hold", () => {
    expect(encodeChunk(undefined)).toBe("null");
    expect(encodeChunk("line")).toBe('"line"');
  });
});

describe("withMissingTableFallback", () => {
  const missing = Object.assign(new Error('relation "aai_workflow_progress" does not exist'), {
    code: "42P01",
  });

  function quietLogger() {
    return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  }

  test("a missing table WARNS once and keeps progress in memory from then on", async () => {
    const db = { query: vi.fn(async () => Promise.reject(missing)) };
    const logger = quietLogger();
    const streams = withMissingTableFallback(createPostgresStreams({ db }), logger);
    expect(await streams.write("wrun_1", "default", "first")).toBe(0);
    expect(await streams.write("wrun_1", "default", "second")).toBe(1);
    expect(await streams.read("wrun_1", { startIndex: -1 })).toEqual([
      { index: 1, value: "second" },
    ]);
    expect(await streams.tail("wrun_1", "default")).toBe(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    // The database is asked once; after the switch it is never asked again.
    expect(db.query).toHaveBeenCalledTimes(1);
  });

  test("any OTHER error propagates, and the store stays durable", async () => {
    const db = { query: vi.fn(async () => Promise.reject(new Error("connection reset"))) };
    const logger = quietLogger();
    const streams = withMissingTableFallback(createPostgresStreams({ db }), logger);
    await expect(streams.tail("wrun_1", "default")).rejects.toThrow("connection reset");
    await expect(streams.tail("wrun_1", "default")).rejects.toThrow("connection reset");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test("a negative cursor is bound to what a channel can hold", async () => {
    const db = recordingDb();
    await createPostgresStreams({ db }).read("wrun_1", { startIndex: -1e20 });
    expect(db.issued[0]?.params).toEqual(["wrun_1", "default", STREAM_CAP + STREAM_SLACK]);
  });
});

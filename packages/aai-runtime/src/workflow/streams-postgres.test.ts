// Copyright 2026 the AAI authors. MIT license.
/**
 * The Postgres progress store's statements and row mapping, over a recording
 * `Db`. The behaviour — atomicity, the cap's window, the signed read — is the
 * real database's to answer, in `streams-conformance-postgres.scenario.test.ts`;
 * this pins what the store SENDS and how it reads what comes back.
 */

import { describe, expect, test } from "vitest";
import { recordingDb } from "../_db-test-utils.ts";
import { STREAM_CAP, STREAM_SLACK } from "./streams.ts";
import { createPostgresStreams, encodeChunk } from "./streams-postgres.ts";

describe("createPostgresStreams", () => {
  test("write binds the run, the normalized namespace, the encoded value and the cap", async () => {
    const db = recordingDb([[{ idx: "7" }]]);
    const index = await createPostgresStreams({ db }).write("wrun_1", "  ", { at: 1 });
    // `bigint` arrives as a string from the driver; the store answers a number.
    expect(index).toBe(7);
    expect(db.issued[0]?.params).toEqual([
      "wrun_1",
      "default",
      '{"at":1}',
      STREAM_CAP,
      STREAM_SLACK,
    ]);
    expect(db.issued[0]?.sql).toContain("on conflict (run_id, namespace)");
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

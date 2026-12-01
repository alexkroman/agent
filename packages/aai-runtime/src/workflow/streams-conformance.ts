// Copyright 2026 the AAI authors. MIT license.
/**
 * The progress channel's CONTRACT, as one case list every {@link StreamStore}
 * answers: memory (the reference), Postgres, and the platform client.
 *
 * `workflow/streams.ts` states the contract and carries the two bugs that shaped
 * it — a negative `startIndex` read as a floor, and an EXCLUSIVE floor that hid
 * chunk 0 from every reader. Both were invisible to a fake implementing
 * `written.slice(startIndex ?? 0)`, so each is a case here rather than a
 * paragraph: a durable backend that re-introduced either would fail by name.
 *
 * Arms:
 *
 * - `streams-conformance.test.ts` — memory, and the platform client over a
 *   handler-shaped transport that delegates every semantic to memory (so it
 *   sees THIS side of the wire: the request shape and the codec).
 * - `streams-conformance-postgres.scenario.test.ts` — Postgres, which is where
 *   the tail row's atomicity and the cap's `exists` probe are the database's
 *   answers rather than a model's.
 *
 * The platform's own SQL is exercised by `aai-server`'s
 * `platform/workflow-progress.scenario.test.ts`.
 *
 * ONE store per arm across every case — a scenario arm cannot afford a database
 * per test — so every case mints its run id from {@link StreamArm.uid}.
 */

import { describe, expect, test } from "vitest";
import { DEFAULT_STREAM_NAMESPACE, STREAM_CAP, STREAM_SLACK, type StreamStore } from "./streams.ts";

/** One backend under the shared cases. */
export type StreamArm = {
  label: string;
  streams: () => StreamStore;
  /** A run id no other case in this process has used. */
  uid: () => string;
};

/** A run-id minter, unique per arm and process. */
export function streamRunIds(label: string): () => string {
  let n = 0;
  return () => `wrun_progress_${label}_${process.pid}_${Date.now().toString(36)}_${n++}`;
}

/** Write each value in order, SERIALLY — order is the contract under test. */
async function writeAll(
  store: StreamStore,
  runId: string,
  values: readonly unknown[],
  namespace = DEFAULT_STREAM_NAMESPACE,
): Promise<number[]> {
  const indices: number[] = [];
  for (const value of values) indices.push(await store.write(runId, namespace, value));
  return indices;
}

const indicesOf = (chunks: readonly { index: number }[]) => chunks.map((c) => c.index);

/**
 * The shared cases.
 *
 * @internal
 */
export function streamConformance(arm: StreamArm): void {
  describe(`the progress-store contract — ${arm.label}`, () => {
    test("an unwritten channel has tail -1 and reads empty, however it is asked", async () => {
      const store = arm.streams();
      const runId = arm.uid();
      expect(await store.tail(runId, DEFAULT_STREAM_NAMESPACE)).toBe(-1);
      expect(await store.read(runId, {})).toEqual([]);
      expect(await store.read(runId, { startIndex: 0 })).toEqual([]);
      expect(await store.read(runId, { startIndex: -1 })).toEqual([]);
    });

    test("writes answer contiguous indices from 0, and the tail is the last", async () => {
      const store = arm.streams();
      const runId = arm.uid();
      expect(await writeAll(store, runId, ["a", "b", "c"])).toEqual([0, 1, 2]);
      expect(await store.tail(runId, DEFAULT_STREAM_NAMESPACE)).toBe(2);
    });

    test("an absent startIndex and 0 are the SAME read: everything, chunk 0 included", async () => {
      // The exclusive-floor bug: `read({ startIndex: 0 })` answered everything
      // EXCEPT chunk 0, so a default follower never saw a run's first line.
      const store = arm.streams();
      const runId = arm.uid();
      await writeAll(store, runId, ["first", "second"]);
      const all = [
        { index: 0, value: "first" },
        { index: 1, value: "second" },
      ];
      expect(await store.read(runId, {})).toEqual(all);
      expect(await store.read(runId, { startIndex: 0 })).toEqual(all);
    });

    test("a non-negative startIndex is an INCLUSIVE floor", async () => {
      const store = arm.streams();
      const runId = arm.uid();
      await writeAll(store, runId, ["a", "b", "c"]);
      expect(indicesOf(await store.read(runId, { startIndex: 1 }))).toEqual([1, 2]);
      expect(indicesOf(await store.read(runId, { startIndex: 2 }))).toEqual([2]);
      // A poller that is caught up asks for the first index it has NOT seen.
      expect(await store.read(runId, { startIndex: 3 })).toEqual([]);
    });

    test("a negative startIndex counts back from the END, oldest first", async () => {
      // The floor-only bug: `-1` meant "from index -1", so `lastLine` returned
      // the FIRST line of the log as the newest.
      const store = arm.streams();
      const runId = arm.uid();
      await writeAll(store, runId, ["a", "b", "c"]);
      expect(await store.read(runId, { startIndex: -1 })).toEqual([{ index: 2, value: "c" }]);
      expect(indicesOf(await store.read(runId, { startIndex: -2 }))).toEqual([1, 2]);
      expect(indicesOf(await store.read(runId, { startIndex: -10 }))).toEqual([0, 1, 2]);
    });

    test("an EXTREME cursor answers like any other, never an error", async () => {
      // `?startIndex=` is public input; unclamped, `-1e20` reached Postgres as
      // `limit 1e20` and broke the stream where memory answered every chunk.
      const store = arm.streams();
      const runId = arm.uid();
      await writeAll(store, runId, ["a", "b"]);
      expect(indicesOf(await store.read(runId, { startIndex: -1e20 }))).toEqual([0, 1]);
      expect(await store.read(runId, { startIndex: 1e20 })).toEqual([]);
    });

    test("namespaces are separate sequences, and an empty one IS the default", async () => {
      const store = arm.streams();
      const runId = arm.uid();
      await writeAll(store, runId, ["narration"]);
      expect(await writeAll(store, runId, ["seg-0", "seg-1"], "transcript")).toEqual([0, 1]);
      expect(await store.tail(runId, "transcript")).toBe(1);
      expect(await store.tail(runId, DEFAULT_STREAM_NAMESPACE)).toBe(0);
      expect(await store.read(runId, { namespace: "transcript", startIndex: -1 })).toEqual([
        { index: 1, value: "seg-1" },
      ]);
      // `?namespace=` parses to "" — and must reach the channel a writer that
      // named none wrote to.
      expect(await store.read(runId, { namespace: "" })).toEqual([
        { index: 0, value: "narration" },
      ]);
    });

    test("runs are separate: one run's chunks are invisible to another", async () => {
      const store = arm.streams();
      const one = arm.uid();
      const other = arm.uid();
      await writeAll(store, one, ["mine"]);
      expect(await store.read(other, {})).toEqual([]);
      expect(await store.tail(other, DEFAULT_STREAM_NAMESPACE)).toBe(-1);
    });

    test("a structured chunk round-trips, binary and dates included", async () => {
      // `stepEmit` sends structured chunks, and `JSON.stringify` would turn the
      // bytes into an index map with no error — the journal's codec rule.
      const store = arm.streams();
      const runId = arm.uid();
      const chunk = {
        text: "hello",
        words: [{ w: "hello", start: 0.1 }],
        audio: new Uint8Array([1, 2, 255]),
        at: new Date("2026-12-01T00:00:00.000Z"),
        // Key order is what the author wrote, not what a `jsonb` column sorts.
        zeta: 1,
        alpha: 2,
      };
      await store.write(runId, "segments", chunk);
      const [read] = await store.read(runId, { namespace: "segments" });
      expect(read?.value).toEqual(chunk);
      expect(Object.keys(read?.value as object)).toEqual(Object.keys(chunk));
    });

    test("concurrent writers to one channel get DISTINCT, contiguous indices", async () => {
      // A fan-out narrates from many steps at once; two writers racing to the
      // same index would lose a line.
      const store = arm.streams();
      const runId = arm.uid();
      const n = 20;
      const indices = await Promise.all(
        Array.from({ length: n }, (_, i) =>
          store.write(runId, DEFAULT_STREAM_NAMESPACE, `line ${i}`),
        ),
      );
      expect([...indices].sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i));
      const read = await store.read(runId, {});
      expect(indicesOf(read)).toEqual(Array.from({ length: n }, (_, i) => i));
      // Each index holds the value its writer was told it got.
      for (const [i, index] of indices.entries()) {
        expect(read[index]?.value).toBe(`line ${i}`);
      }
    });

    test("the cap drops the OLDEST, keeping the memory store's exact window and honest indices", {
      timeout: 60_000,
    }, async () => {
      const store = arm.streams();
      const runId = arm.uid();
      // One past the slack: the first write that drops.
      const written = STREAM_CAP + STREAM_SLACK + 1;
      for (let i = 0; i < written; i++) await store.write(runId, DEFAULT_STREAM_NAMESPACE, i);
      const tail = written - 1;
      expect(await store.tail(runId, DEFAULT_STREAM_NAMESPACE)).toBe(tail);
      const held = await store.read(runId, {});
      // The memory store keeps the newest CAP once it holds more than
      // CAP + SLACK; a durable backend that kept a different window would
      // answer the same cursor differently depending on where the run lived.
      expect(held).toHaveLength(STREAM_CAP);
      expect(held[0]).toEqual({ index: tail - STREAM_CAP + 1, value: tail - STREAM_CAP + 1 });
      expect(held.at(-1)).toEqual({ index: tail, value: tail });
      // A cursor from before the drop reads what is left, not an error.
      expect(indicesOf(await store.read(runId, { startIndex: 0 }))[0]).toBe(tail - STREAM_CAP + 1);
      expect(await store.read(runId, { startIndex: -1 })).toEqual([{ index: tail, value: tail }]);
      // Indices keep counting after a drop.
      expect(await store.write(runId, DEFAULT_STREAM_NAMESPACE, "after")).toBe(tail + 1);
    });
  });
}

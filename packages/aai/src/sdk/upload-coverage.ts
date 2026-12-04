// Copyright 2026 the AAI authors. MIT license.
/**
 * What an upload's `size` and `ranges` say about a window: is it stored, how much
 * has landed, how far is it from being stored.
 *
 * ONE definition, because every reader of those two fields asks the same three
 * questions and the answers must agree with the clamp `stepReadUpload`
 * applies. A readiness test that says "stored" where the clamp says "stop at the
 * hole" sends a short window downstream and nothing reports a failure — so the
 * clamp ({@link readableEnd}), the parts uploader's resume, and a body waiting on a
 * streamed upload all read this module rather than a copy of its rule.
 *
 * Pure, with type-only imports: it is on `@alexkroman1/aai/step` for a body or
 * step, and the browser upload client reads it too.
 *
 * @packageDocumentation
 */

import type { UploadRange, UploadRecord } from "./step-uploads.ts";

/**
 * How far a read starting at `start` may go: the end of the stored run it falls in.
 *
 * {@link UploadRecord.size} is the CONTIGUOUS PREFIX, and clamping to it alone is
 * why a window that is fully stored can still read as empty. That is the ordinary
 * case for a parts upload rather than an edge one: the browser sends
 * `UPLOAD_PART_CONCURRENCY` windows of `UPLOAD_PART_BYTES` at once, so they share
 * the uplink and land together — the prefix is 0 until the FIRST part completes,
 * which is within a second of the last one. Measured on a deployed agent, a 27 MB
 * recording at 0.9 MB/s: `size` was 0 for 45 of 45 seconds, then the whole file.
 * A run watching that upload sees nothing to work on until it is over, which is
 * exactly the wait streaming exists to remove.
 *
 * So the ceiling is the end of the run CONTAINING `start`, never `end`'s own run:
 * a window that begins inside stored bytes and runs into a hole must still stop at
 * the hole. `Math.max` with `size` keeps every prefix read byte-identical to what
 * it was — the prefix IS a run, and a `start` in no run at all clamps to the
 * prefix and reads nothing, as before.
 *
 * `ranges` is absent for every upload that is not an unfinished parts upload
 * (a whole-file write has no windows; a finished one is covered end to end), so
 * this is a no-op everywhere else.
 *
 * The clamp `stepReadUpload` applies, here so {@link uploadCovers} is the same test
 * by construction.
 *
 * @internal
 */
export function readableEnd(
  info: Pick<UploadRecord, "size" | "complete" | "ranges">,
  start: number,
): number {
  const run = info.ranges?.find((range) => range.start <= start && start < range.end);
  return Math.max(info.size, run?.end ?? 0);
}

/**
 * Whether every byte of `range` is stored, so a `stepReadUpload` of it comes back
 * whole.
 *
 * Covered by the contiguous prefix, or by ONE landed run: a window straddling a
 * hole is not covered even when both of its halves are stored, because a read
 * stops at the hole. An empty range is always covered.
 *
 * Takes only `size`, `complete` and `ranges`, so a caller holding its own
 * journaled view of an upload can ask the same question.
 *
 * Once the upload is `complete`, a range that STARTS inside the file is covered
 * even if it ends past it: `size` is then the true total, the read clamps to it,
 * and there are no more bytes to wait for. That is the case of a recording that
 * came up shorter than its header declared.
 *
 * @example
 * Read a window of a streamed upload only once all of it is stored.
 * ```ts
 * import { stepReadUpload, stepUploadInfo, uploadCovers } from "@alexkroman1/aai/step";
 *
 * export async function readHeader(id: string): Promise<Uint8Array | undefined> {
 *   const window = { start: 0, end: 64 * 1024 };
 *   if (!uploadCovers(await stepUploadInfo(id), window)) return undefined;
 *   return (await stepReadUpload(id, window)).bytes;
 * }
 * ```
 *
 * @public
 */
export function uploadCovers(
  info: Pick<UploadRecord, "size" | "complete" | "ranges">,
  range: UploadRange,
): boolean {
  if (range.end <= range.start) return true;
  if (info.complete && range.start < info.size) return true;
  return range.end <= readableEnd(info, range.start);
}

/**
 * How many bytes have landed in total, the prefix and every window ahead of it.
 *
 * Not `size` (a fan-out lands windows out of order, so the prefix can sit at zero
 * through an upload moving at full speed) and not `size + sum(ranges)`: `ranges`
 * includes the prefix's run whenever it is present, so adding the two
 * double-counts it and a stalled upload reads as one still growing. The larger of
 * the two is the count.
 *
 * @public
 */
export function uploadStoredBytes(
  info: Pick<UploadRecord, "size" | "complete" | "ranges">,
): number {
  if (!info.ranges) return info.size;
  return Math.max(
    info.size,
    info.ranges.reduce((total, range) => total + (range.end - range.start), 0),
  );
}

/**
 * How many more bytes must land before {@link uploadCovers} answers `true` for
 * `range`, assuming the upload keeps growing from where it is.
 *
 * `0` exactly when `uploadCovers` is `true`. Otherwise the smaller of two
 * distances: the PREFIX growing to `range.end`, or a run that starts at or before
 * `range.start` growing to the same place. A run starting after `range.start` can
 * never cover the window on its own, so it is not a candidate.
 *
 * An estimate of distance, not a promise of arrival order: it is what a poll
 * should size its sleep on, and `uploadCovers` is what decides.
 *
 * @public
 */
export function uploadMissingBytes(
  info: Pick<UploadRecord, "size" | "complete" | "ranges">,
  range: UploadRange,
): number {
  if (uploadCovers(info, range)) return 0;
  let missing = range.end - info.size;
  for (const run of info.ranges ?? []) {
    if (run.start > range.start) continue;
    missing = Math.min(missing, range.end - run.end);
  }
  return missing;
}

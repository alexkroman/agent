// Copyright 2026 the AAI authors. MIT license.
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { omitUndefined } from "./omit-undefined.ts";
import type { UploadRange } from "./step-uploads.ts";
import {
  readableEnd,
  uploadCovers,
  uploadMissingBytes,
  uploadStoredBytes,
} from "./upload-coverage.ts";

const partial = (size: number, ranges?: UploadRange[]) => ({
  size,
  complete: false,
  ...omitUndefined({ ranges }),
});

describe("uploadCovers", () => {
  test("a window inside the prefix is covered", () => {
    expect(uploadCovers(partial(8000), { start: 0, end: 8000 })).toBe(true);
    expect(uploadCovers(partial(8000), { start: 0, end: 8001 })).toBe(false);
  });

  test("a landed window the PREFIX cannot see is covered", () => {
    const at = partial(0, [{ start: 8000, end: 16_000 }]);
    expect(uploadCovers(at, { start: 8000, end: 16_000 })).toBe(true);
    expect(uploadCovers(at, { start: 0, end: 4000 })).toBe(false);
  });

  test("a window STRADDLING a hole is not covered, though both halves are stored", () => {
    const at = partial(8000, [
      { start: 0, end: 8000 },
      { start: 16_000, end: 24_000 },
    ]);
    expect(uploadCovers(at, { start: 4000, end: 20_000 })).toBe(false);
    expect(uploadCovers(at, { start: 16_000, end: 24_000 })).toBe(true);
  });

  test("a COMPLETE upload covers a range starting inside it, even one ending past it", () => {
    const done = { size: 10_000, complete: true };
    expect(uploadCovers(done, { start: 8000, end: 16_000 })).toBe(true);
    expect(uploadCovers(done, { start: 10_000, end: 16_000 })).toBe(false);
  });

  test("an empty range is covered", () => {
    expect(uploadCovers(partial(0), { start: 50, end: 50 })).toBe(true);
  });

  test("agrees with the read clamp for every non-empty window", () => {
    // Sorted, non-overlapping, non-adjacent runs — the shape a store publishes.
    const runs = fc
      .uniqueArray(fc.integer({ min: 0, max: 200 }), { minLength: 0, maxLength: 8 })
      .map((points) => {
        const sorted = [...points].sort((a, b) => a - b);
        const out: UploadRange[] = [];
        for (let i = 0; i + 1 < sorted.length; i += 2) {
          const start = sorted[i] as number;
          const end = sorted[i + 1] as number;
          if (out.length > 0 && (out.at(-1) as UploadRange).end >= start) continue;
          out.push({ start, end });
        }
        return out;
      });
    fc.assert(
      fc.property(
        runs,
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 1, max: 50 }),
        (ranges, start, length) => {
          const first = ranges[0];
          const size = first && first.start === 0 ? first.end : 0;
          const info = partial(size, ranges);
          const range = { start, end: start + length };
          expect(uploadCovers(info, range)).toBe(range.end <= readableEnd(info, start));
          expect(uploadMissingBytes(info, range) === 0).toBe(uploadCovers(info, range));
          expect(uploadMissingBytes(info, range)).toBeGreaterThanOrEqual(0);
        },
      ),
    );
  });
});

describe("uploadStoredBytes", () => {
  test("counts the WINDOWS, so a moving upload never reads as stalled", () => {
    expect(
      uploadStoredBytes(
        partial(0, [
          { start: 8000, end: 16_000 },
          { start: 24_000, end: 32_000 },
        ]),
      ),
    ).toBe(16_000);
  });

  test("does not double-count the prefix", () => {
    expect(uploadStoredBytes(partial(8000, [{ start: 0, end: 8000 }]))).toBe(8000);
    expect(uploadStoredBytes(partial(8000))).toBe(8000);
  });
});

describe("uploadMissingBytes", () => {
  test("is the nearer of the prefix and the run holding the start", () => {
    const at = partial(2000, [
      { start: 0, end: 2000 },
      { start: 8000, end: 14_000 },
    ]);
    // The run at 8000 needs 2000 more; the prefix would need 14_000.
    expect(uploadMissingBytes(at, { start: 8000, end: 16_000 })).toBe(2000);
    // A run starting after the window cannot cover it: the prefix is the answer.
    expect(uploadMissingBytes(at, { start: 4000, end: 9000 })).toBe(7000);
  });

  test("is 0 for a covered window", () => {
    expect(uploadMissingBytes(partial(8000), { start: 0, end: 8000 })).toBe(0);
  });
});

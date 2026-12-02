// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { resamplerSource } from "./resampler.ts";

type Resampler = {
  need(n: number): number;
  push(src: Float32Array): void;
  pad(count: number): void;
  render(out: Float32Array, off: number, n: number): void;
  remainingBefore(end: number): number;
};
type ResamplerCtor = new (inRate: number, outRate: number) => Resampler;

/** Evaluate the worklet source exactly as the playback module splices it in. */
const Resampler = new Function(`${resamplerSource}; return Resampler;`)() as ResamplerCtor;

/**
 * Stream `input` through a fresh converter, pushing it `chunk` samples at a
 * time and rendering `block` outputs per call, as the worklet does. Past the
 * end of the input the converter is padded with zeros.
 */
function convert(
  input: Float32Array,
  inRate: number,
  outRate: number,
  opts: { chunk?: number; block?: number } = {},
): Float32Array {
  const rs = new Resampler(inRate, outRate);
  const chunk = opts.chunk ?? 1_000_000;
  const block = opts.block ?? 128;
  const total = rs.remainingBefore(input.length);
  const out = new Float32Array(total);
  let fed = 0;
  for (let at = 0; at < total; at += block) {
    const n = Math.min(block, total - at);
    let need = rs.need(n);
    while (need > 0 && fed < input.length) {
      const take = Math.min(need, chunk, input.length - fed);
      rs.push(input.subarray(fed, fed + take));
      fed += take;
      need -= take;
    }
    rs.pad(need);
    rs.render(out, at, n);
  }
  return out;
}

const sine = (freq: number, rate: number, length: number, amp = 0.5): Float32Array =>
  Float32Array.from({ length }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / rate));

const db = (ratio: number): number => 20 * Math.log10(ratio);
const rms = (xs: ArrayLike<number>, from = 0, to = xs.length): number => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += (xs[i] as number) ** 2;
  return Math.sqrt(sum / (to - from));
};

/** Skip the filter's run-in and run-out (zeros either side of the stream). */
const EDGE = 64;

describe("resampler", () => {
  test.each([48_000, 44_100])(
    "a 1 kHz tone at 24 kHz → %d keeps its frequency, error below -60 dB",
    (outRate) => {
      const input = sine(1000, 24_000, 24_000);
      const out = convert(input, 24_000, outRate);
      expect(out.length).toBe(outRate);

      // The ideal output is the same tone sampled at the output rate: anything
      // else — harmonics, images of the 24 kHz grid, a frequency or phase error
      // — shows up in the difference.
      const ideal = sine(1000, outRate, out.length);
      const err = out.map((v, i) => v - (ideal[i] as number));
      expect(
        db(rms(err, EDGE, out.length - EDGE) / rms(ideal, EDGE, out.length - EDGE)),
      ).toBeLessThan(-60);
    },
  );

  test("a 10 kHz tone going 24 kHz → 16 kHz is filtered away, not aliased to 6 kHz", () => {
    const out = convert(sine(10_000, 24_000, 24_000), 24_000, 16_000);
    // Above the 8 kHz output Nyquist it cannot be represented; unfiltered it
    // would fold down to an audible 6 kHz tone at full level.
    expect(db(rms(out, EDGE, out.length - EDGE) / rms(sine(10_000, 24_000, 24_000)))).toBeLessThan(
      -60,
    );
  });

  test("at equal rates the output is the input, bit for bit", () => {
    const input = Float32Array.from({ length: 5000 }, (_, i) =>
      Math.fround(Math.sin(i * 0.37) * 0.9),
    );
    const out = convert(input, 24_000, 24_000, { chunk: 37, block: 128 });
    expect(Array.from(out)).toEqual(Array.from(input));
  });

  test.each([
    [24_000, 48_000],
    [24_000, 44_100],
    [24_000, 16_000],
    [24_000, 47_999],
  ])(
    "%d → %d: how the input is chunked and rendered never changes the output",
    (inRate, outRate) => {
      // Seams at block boundaries would show up as differences between these:
      // the position and the filter's history must carry across every call.
      const input = Float32Array.from(
        { length: 6000 },
        (_, i) => Math.sin(i * 0.11) * Math.cos(i * 0.013),
      );
      const reference = convert(input, inRate, outRate, { chunk: 6000, block: 128 });
      for (const [chunk, block] of [
        [1, 128],
        [7, 1],
        [480, 37],
        [113, 128],
      ] as const) {
        expect(Array.from(convert(input, inRate, outRate, { chunk, block }))).toEqual(
          Array.from(reference),
        );
      }
    },
  );

  test("an awkward rate pair uses the interpolated table and stays clean", () => {
    // 24000:47999 has 47999 phases — past the exact table — so this is the
    // interpolated path, which a real device rate could reach.
    const outRate = 47_999;
    const out = convert(sine(1000, 24_000, 24_000), 24_000, outRate);
    const ideal = sine(1000, outRate, out.length);
    const err = out.map((v, i) => v - (ideal[i] as number));
    expect(
      db(rms(err, EDGE, out.length - EDGE) / rms(ideal, EDGE, out.length - EDGE)),
    ).toBeLessThan(-60);
  });

  test("needs the quantum's input plus the filter's lookahead, and no more", () => {
    const rs = new Resampler(24_000, 48_000);
    // 128 outputs at 2x cover 64 inputs; the last output also reads 16 ahead.
    expect(rs.need(128)).toBe(64 + 16);
    rs.push(new Float32Array(80));
    expect(rs.need(128)).toBe(0);
    rs.render(new Float32Array(128), 0, 128);
    expect(rs.need(128)).toBe(64);
  });
});

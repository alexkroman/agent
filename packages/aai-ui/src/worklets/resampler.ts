// Copyright 2026 the AAI authors. MIT license.
/**
 * The playback worklet's sample-rate converter, as worklet source.
 *
 * TTS arrives at a fixed rate (24 kHz) and the playback AudioContext runs at
 * whatever rate the DEVICE runs at: 48 kHz on an iPhone speaker, 44.1 kHz on
 * some Macs, 16 or 24 kHz on Bluetooth headsets while the mic is open. Asking
 * the browser for a 24 kHz context instead makes it convert at the output, and
 * that is where Safari's clicks came from — so the worklet converts itself and
 * the context runs at the hardware rate.
 *
 * A 32-tap windowed sinc (Kaiser window), stepped by an exact rational ratio
 * (`in/g : out/g`), so any pair of rates works — not just 2x. The cutoff sits
 * at 0.9 of the LOWER rate's Nyquist, so converting down (24 kHz into a 16 kHz
 * headset) removes what would otherwise alias. Phases are precomputed: one row
 * per distinct fractional offset when the ratio has at most
 * {@link MAX_EXACT_PHASES} of them (every real device pair), otherwise a
 * 1024-row table read with linear interpolation between rows. Each row is
 * normalized to unit DC gain so the ratio's phases cannot impose a ripple.
 *
 * It is STREAMING: the fractional read position and the last 31 input samples
 * persist between calls, so render quanta leave no seams and how the input is
 * chunked cannot change the output. `reset()` is the only discontinuity, and
 * the worklet calls it only at a turn boundary.
 *
 * At equal rates it is a straight copy — bit-exact, no filter, no delay — so a
 * device that already runs at the TTS rate plays exactly what it did before
 * the converter existed.
 *
 * Shipped as SOURCE because worklets are: `playback-processor.ts` splices it
 * into its own module, and `resampler.test.ts` evaluates it the same way.
 */

/** Rows beyond this use the interpolated table instead of one row per phase. */
const MAX_EXACT_PHASES = 1024;

/** The converter class, as AudioWorkletGlobalScope source. Declares `Resampler`. */
export const resamplerSource: string = `
class Resampler {
  constructor(inRate, outRate) {
    this.inRate = inRate;
    this.outRate = outRate;
    this.bypass = inRate === outRate;
    const a = Math.round(inRate);
    const b = Math.round(outRate);
    let x = a;
    let y = b;
    while (y) { const t = x % y; x = y; y = t; }
    // Each output advances the input by M/L samples; p counts the fraction in
    // units of 1/L so the position never accumulates float error.
    this.L = b / x;
    this.M = a / x;
    this.taps = 32;
    this.half = 16;
    const rows = this.L <= ${MAX_EXACT_PHASES} ? this.L : ${MAX_EXACT_PHASES};
    this.rows = rows;
    this.exact = rows === this.L;
    if (!this.bypass) this.table = Resampler.design(inRate, outRate, rows, this.taps);
    // Input window: the history the filter still needs plus what has been
    // pushed ahead of the read position. Grown on demand (never on the hot
    // path once a turn's first quantum has sized it).
    this.buf = new Float32Array(1024);
    this.reset();
  }

  // Kaiser-windowed sinc rows, one per fractional phase (plus a closing row so
  // the interpolated table can read row r+1 at the last phase).
  static design(inRate, outRate, rows, taps) {
    const beta = 8.6;
    const half = taps / 2;
    // Cutoff in cycles per INPUT sample.
    const fc = (0.9 * Math.min(inRate, outRate)) / 2 / inRate;
    const i0 = (v) => {
      let sum = 1;
      let term = 1;
      const q = (v * v) / 4;
      for (let k = 1; k < 40; k++) {
        term *= q / (k * k);
        sum += term;
        if (term < 1e-12 * sum) break;
      }
      return sum;
    };
    const norm = i0(beta);
    const table = new Float32Array((rows + 1) * taps);
    for (let r = 0; r <= rows; r++) {
      const frac = r / rows;
      let sum = 0;
      const row = new Float64Array(taps);
      for (let k = 0; k < taps; k++) {
        // Distance from the output position to input sample k of the window.
        const d = k - (half - 1) - frac;
        const arg = 2 * fc * d;
        const sinc = arg === 0 ? 1 : Math.sin(Math.PI * arg) / (Math.PI * arg);
        const w = d / half;
        const win = Math.abs(w) >= 1 ? 0 : i0(beta * Math.sqrt(1 - w * w)) / norm;
        row[k] = sinc * win;
        sum += row[k];
      }
      for (let k = 0; k < taps; k++) table[r * taps + k] = row[k] / sum;
    }
    return table;
  }

  // Back to silence-before-the-stream: the filter's history is zeros and the
  // next output sits exactly on the next input sample.
  reset() {
    const hist = this.bypass ? 0 : this.half - 1;
    this.buf.fill(0, 0, hist);
    this.len = hist;
    this.pos = hist;
    this.p = 0;
    // Real (non-padding) input samples pushed since the reset, and the input
    // index of buf[0] relative to the stream's first sample.
    this.pushed = 0;
    this.base = -hist;
  }

  // Input samples that must still be pushed before \`n\` outputs can render.
  need(n) {
    if (n <= 0) return 0;
    if (this.bypass) return Math.max(0, this.pos + n - this.len);
    const last = this.pos + Math.floor((this.p + (n - 1) * this.M) / this.L);
    return Math.max(0, last + this.half + 1 - this.len);
  }

  // Outputs whose position lies before input index \`end\` (stream-relative):
  // how much of a stream that ends there is still to play.
  remainingBefore(end) {
    const at = this.base + this.pos;
    const ahead = (end - at) * this.L - this.p;
    return ahead <= 0 ? 0 : Math.ceil(ahead / this.M);
  }

  // Make room for \`count\` more input samples, dropping history the filter no
  // longer reads.
  reserve(count) {
    const keep = this.bypass ? this.pos : this.pos - (this.half - 1);
    if (keep > 0) {
      this.buf.copyWithin(0, keep, this.len);
      this.len -= keep;
      this.pos -= keep;
      this.base += keep;
    }
    if (this.len + count > this.buf.length) {
      const grown = new Float32Array(Math.max(this.buf.length * 2, this.len + count));
      grown.set(this.buf.subarray(0, this.len));
      this.buf = grown;
    }
  }

  // Append real input (a Float32Array view).
  push(src) {
    this.reserve(src.length);
    this.buf.set(src, this.len);
    this.len += src.length;
    this.pushed += src.length;
  }

  // Append \`count\` zeros past the end of the stream, so its last samples can
  // be filtered without waiting for input that is never coming.
  pad(count) {
    if (count <= 0) return;
    this.reserve(count);
    this.buf.fill(0, this.len, this.len + count);
    this.len += count;
  }

  // Render \`n\` outputs into out[off..off+n). The caller has pushed need(n).
  render(out, off, n) {
    const buf = this.buf;
    if (this.bypass) {
      out.set(buf.subarray(this.pos, this.pos + n), off);
      this.pos += n;
      return;
    }
    const taps = this.taps;
    const table = this.table;
    const L = this.L;
    const M = this.M;
    const rows = this.rows;
    let pos = this.pos;
    let p = this.p;
    for (let i = 0; i < n; i++) {
      const start = pos - (this.half - 1);
      let acc = 0;
      if (this.exact) {
        const row = p * taps;
        for (let k = 0; k < taps; k++) acc += buf[start + k] * table[row + k];
      } else {
        const f = (p * rows) / L;
        const r = Math.floor(f);
        const t = f - r;
        const r0 = r * taps;
        const r1 = r0 + taps;
        for (let k = 0; k < taps; k++) {
          const h = table[r0 + k] + (table[r1 + k] - table[r0 + k]) * t;
          acc += buf[start + k] * h;
        }
      }
      out[off + i] = acc;
      p += M;
      if (p >= L) {
        const step = Math.floor(p / L);
        pos += step;
        p -= step * L;
      }
    }
    this.pos = pos;
    this.p = p;
  }
}
`;

// Copyright 2025 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { instantiateWorklet, type WorkletHarness } from "./_worklet-test-utils.ts";

const { default: src, playbackProcessorSource } = await import("./playback-processor.ts");

function makeProcessor(sampleRate = 24_000): WorkletHarness {
  // Ramps off: these check ingest and ordering sample for sample. The ramps
  // have their own describe block below.
  return instantiateWorklet(playbackProcessorSource, { sampleRate, declick: false });
}

function writePcm(w: WorkletHarness, samples: number[], byteOffset = 0): void {
  // Optionally embed the PCM at an offset inside a larger buffer to exercise
  // the aligned/unaligned ingest paths.
  const backing = new Uint8Array(byteOffset + samples.length * 2);
  const view = new DataView(backing.buffer);
  for (const [i, s] of samples.entries()) {
    view.setInt16(byteOffset + i * 2, s, true);
  }
  w.sendMessage({ event: "write", buffer: backing.subarray(byteOffset) });
}

function render(w: WorkletHarness, length: number): Float32Array {
  const out = new Float32Array(length);
  w.instance.process([], [[out]]);
  return out;
}

describe("playback-processor worklet", () => {
  test("exports a Blob URL string and the raw source", () => {
    expect(typeof src).toBe("string");
    expect(playbackProcessorSource).toContain("registerProcessor('playback-processor'");
    expect(playbackProcessorSource).toContain(
      "class PlaybackProcessor extends AudioWorkletProcessor",
    );
    expect(playbackProcessorSource).toContain("fillSamples");
  });

  test("converts even-aligned PCM16 to float and plays it back in order", () => {
    const w = makeProcessor();
    writePcm(w, [0x40_00, -0x80_00, 0x20_00, 0]);
    w.sendMessage({ event: "done" }); // start immediately (skip jitter wait)

    const out = render(w, 4);
    expect(Array.from(out)).toEqual([0.5, -1, 0.25, 0]);
    // Turn ends on the next render once the buffer has drained.
    render(w, 4);
    expect(w.posted).toContainEqual(expect.objectContaining({ event: "stop", reason: "done" }));
  });

  test("odd byte offset (DataView path) produces identical output", () => {
    const even = makeProcessor();
    const odd = makeProcessor();
    const samples = [1000, -2000, 3000, -32_768, 32_767];
    writePcm(even, samples, 0);
    writePcm(odd, samples, 1);
    even.sendMessage({ event: "done" });
    odd.sendMessage({ event: "done" });

    expect(Array.from(render(odd, 5))).toEqual(Array.from(render(even, 5)));
  });

  test("carries a split sample across chunk boundaries", () => {
    const w = makeProcessor();
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setInt16(0, 0x40_00, true);
    new DataView(bytes.buffer).setInt16(2, -0x40_00, true);
    // Send 3 bytes, then the remaining 1: the split sample must reassemble.
    w.sendMessage({ event: "write", buffer: bytes.subarray(0, 3) });
    w.sendMessage({ event: "write", buffer: bytes.subarray(3) });
    w.sendMessage({ event: "done" });

    const out = render(w, 2);
    expect(Array.from(out)).toEqual([0.5, -0.5]);
  });

  test("ring buffer wraps and drops the oldest overflow", () => {
    // sampleRate 1 -> capacity 60 samples, jitter 0 samples.
    const w = makeProcessor(1);
    const samples = Array.from({ length: 100 }, (_, i) => i + 1);
    writePcm(w, samples);
    w.sendMessage({ event: "done" });

    // 100 written into a 60-slot ring: the 40 oldest were overwritten, so
    // playback starts at sample 41.
    const out = render(w, 4);
    expect(Array.from(out)).toEqual([41 / 0x80_00, 42 / 0x80_00, 43 / 0x80_00, 44 / 0x80_00]);
  });

  test("a single render's copy splits cleanly across the ring wrap boundary", () => {
    // sampleRate 1 -> capacity 60, jitter 0: the wrap is reachable in-test.
    const w = makeProcessor(1);
    // Advance readPos to 59: write and fully render 59 samples.
    const first = Array.from({ length: 59 }, (_, i) => i + 1);
    writePcm(w, first);
    expect(Array.from(render(w, 59))).toEqual(first.map((v) => v / 0x80_00));

    // This run occupies ring index 59 and wraps to 0..28; a single render
    // must stitch the two segments back together with no gap or reorder.
    const second = Array.from({ length: 30 }, (_, i) => 100 + i);
    writePcm(w, second);
    const out = render(w, 30);
    expect(Array.from(out)).toEqual(second.map((v) => v / 0x80_00));
  });

  test("waits for the jitter buffer before playing", () => {
    // 24k rate -> jitter = 9600 samples; a small write must not start playback.
    const w = makeProcessor();
    writePcm(w, [1000, 2000]);
    const out = render(w, 4);
    expect(Array.from(out)).toEqual([0, 0, 0, 0]);
    expect(w.posted).toHaveLength(0); // turn not ended: still buffering
  });

  test("reports the backlog in the CONTEXT's rate, not the worklet global's", () => {
    // Everything else derived in the constructor reads the resolved `rate`;
    // `bufferedMs` read the global instead. Production never notices (the
    // option is unset, so the two are equal) and the node-less harness is the
    // only place that can assert on this number at all — which is what the
    // divergence made impossible. 1 kHz: the progress cadence is 500 samples
    // and the fill target 400, so one 600-sample render both starts playback
    // and crosses the report interval.
    const w = instantiateWorklet(playbackProcessorSource, { sampleRate: 1000 });
    writePcm(w, seq(1, 1200));
    render(w, 600);

    const progress = w.posted.find(
      (message) => (message as { event?: string }).event === "progress",
    ) as { bufferedMs: number } | undefined;
    // `avail` is read before the quantum is copied out, so the backlog is the
    // whole 1200 samples — 1200ms at 1 kHz. Read against the harness's 48 kHz
    // global it was 25ms: the same buffer, off by the ratio of the two rates.
    expect(progress?.bufferedMs).toBeCloseTo(1200, 5);
  });

  test("interrupt discards buffered audio and ends the turn", () => {
    const w = makeProcessor();
    writePcm(w, [1000, 2000, 3000]);
    w.sendMessage({ event: "done" });
    w.sendMessage({ event: "interrupt" });

    const out = render(w, 4);
    expect(Array.from(out)).toEqual([0, 0, 0, 0]);
    // The reason tag is what lets the host drop interrupt-stops instead of
    // letting them settle a later turn's done().
    expect(w.posted).toContainEqual(
      expect.objectContaining({ event: "stop", reason: "interrupt" }),
    );
  });
});

/** PCM16 integer -> the float the processor renders. */
const f = (v: number): number => v / 0x80_00;

/** `count` distinct ascending PCM values starting at `from`. */
const seq = (from: number, count: number): number[] =>
  Array.from({ length: count }, (_, i) => from + i);

type StopMessage = {
  event: string;
  reason: string;
  stats: {
    concealedSamples: number;
    silentConcealedSamples: number;
    concealmentEvents: number;
    silentConcealmentEvents: number;
  };
};

/** The turn-ending message, which carries that turn's concealment counters. */
const lastStop = (w: WorkletHarness): StopMessage => w.posted.at(-1) as StopMessage;

describe("playback-processor underrun handling", () => {
  // A 1 kHz context makes the fill target 20 samples instead of the 4800 a
  // realistic 24 kHz/200ms pairing needs, so a starve is reachable in-test.
  const tuned = (): WorkletHarness =>
    instantiateWorklet(playbackProcessorSource, {
      sampleRate: 1000,
      fillMs: 20,
      declick: false,
    });

  test("re-enters buffering after an underrun instead of playing fragments", () => {
    const w = tuned();
    writePcm(w, seq(1, 20));
    expect(Array.from(render(w, 20))).toEqual(seq(1, 20).map(f));

    // The buffer is empty and the turn is not done: this quantum starves.
    render(w, 4);

    // A write below the refill target must not resume playback...
    writePcm(w, seq(21, 5));
    const early = Array.from(render(w, 5));
    const pending = new Set(seq(21, 5).map(f));
    expect(early.some((v) => pending.has(v))).toBe(false);

    // ...and when the target is finally met, playback resumes where it left
    // off: an underrun must never consume or reorder buffered audio.
    writePcm(w, seq(26, 15));
    expect(Array.from(render(w, 20))).toEqual(seq(21, 20).map(f));
  });

  test("conceals an underrun with the tail of played audio instead of hard silence", () => {
    const w = tuned();
    writePcm(w, new Array(20).fill(0x40_00));
    render(w, 20);

    const starved = Array.from(render(w, 4));
    expect(starved.every((v) => v !== 0)).toBe(true);
    // Concealment extrapolates from what played; it never gets louder.
    expect(Math.max(...starved.map(Math.abs))).toBeLessThanOrEqual(f(0x40_00));
  });

  test("reports concealment counters with the turn's stop message", () => {
    const w = tuned();
    writePcm(w, seq(1, 20));
    render(w, 20);
    render(w, 4); // one starve episode, 4 samples covered

    w.sendMessage({ event: "done" });
    render(w, 4); // drained + done -> turn ends

    const stop = lastStop(w);
    expect(stop.event).toBe("stop");
    const { stats } = stop;
    expect(stats.concealmentEvents).toBe(1);
    expect(stats.concealedSamples).toBe(4);
  });

  test("a long underrun fades to silence and counts it as silent concealment", () => {
    const w = tuned();
    writePcm(w, new Array(20).fill(0x40_00));
    render(w, 20);

    // Starve well past the fade window.
    for (let i = 0; i < 60; i++) render(w, 20);
    expect(Array.from(render(w, 20))).toEqual(new Array(20).fill(0));

    w.sendMessage({ event: "done" });
    render(w, 4);

    const stop = lastStop(w);
    expect(stop.event).toBe("stop");
    const { stats } = stop;
    expect(stats.silentConcealmentEvents).toBe(1);
    expect(stats.silentConcealedSamples).toBeGreaterThan(0);
    // Silent samples are a subset of concealed samples (WebRTC's semantics).
    expect(stats.silentConcealedSamples).toBeLessThan(stats.concealedSamples);
  });
});

const QUANTUM = 128;
const TTS_RATE = 24_000;
/** The device rates the converter exists for: none, 44.1 kHz Macs, iPhone. */
const OUTPUT_RATES = [24_000, 44_100, 48_000] as const;

/** A playback worklet on a context at `outRate`, fed 24 kHz TTS. */
const atDeviceRate = (outRate: number, extra: Record<string, unknown> = {}): WorkletHarness =>
  instantiateWorklet(playbackProcessorSource, { inputRate: TTS_RATE, ...extra }, outRate);

/** PCM16 values for a tone at the TTS rate, starting at sample `from`. */
const tone = (freq: number, from: number, count: number, amp = 0.8): number[] =>
  Array.from({ length: count }, (_, i) =>
    Math.round(amp * 0x7f_ff * Math.sin((2 * Math.PI * freq * (from + i)) / TTS_RATE)),
  );

/** Render `quanta` quanta and return them joined. */
function renderQuanta(w: WorkletHarness, quanta: number): number[] {
  const out: number[] = [];
  for (let q = 0; q < quanta; q++) out.push(...render(w, QUANTUM));
  return out;
}

/** Render until the turn's stop posts; bounded so a hang is a failure. */
function renderToStop(w: WorkletHarness, maxQuanta = 2000): number[] {
  const out: number[] = [];
  const before = w.posted.filter((m) => (m as { event?: string }).event === "stop").length;
  for (let q = 0; q < maxQuanta; q++) {
    out.push(...render(w, QUANTUM));
    if (w.posted.filter((m) => (m as { event?: string }).event === "stop").length > before) {
      return out;
    }
  }
  throw new Error("turn never ended");
}

/** The largest sample-to-sample step: a click is a step the signal never takes. */
function maxJump(xs: readonly number[]): number {
  let max = 0;
  for (let i = 1; i < xs.length; i++) {
    max = Math.max(max, Math.abs((xs[i] as number) - (xs[i - 1] as number)));
  }
  return max;
}

describe("playback-processor at the device's rate", () => {
  /**
   * One turn's life at a given output rate, timed in ms so rates compare: wait
   * for the fill, play, run dry mid-turn for a while, recover, drain.
   */
  function lifecycle(outRate: number) {
    const w = atDeviceRate(outRate);
    const msPerQuantum = (QUANTUM / outRate) * 1000;
    // 150 ms buffered is under the 200 ms fill target: nothing plays.
    writePcm(w, tone(200, 0, 3600));
    const waiting = renderQuanta(w, Math.ceil(50 / msPerQuantum));
    // Reaching the target starts playback on the next quantum.
    writePcm(w, tone(200, 3600, 1200));
    let quanta = 0;
    while (render(w, QUANTUM).every((v) => v === 0)) quanta++;
    // Play the 200 ms out, then 100 ms more with nothing arriving: that is
    // the running-dry episode.
    renderQuanta(w, Math.ceil(300 / msPerQuantum));
    writePcm(w, tone(200, 4800, 4800));
    w.sendMessage({ event: "done", turn: 1 });
    renderToStop(w);
    const stop = lastStop(w);
    return {
      silentWhileFilling: waiting.every((v) => v === 0),
      startQuanta: quanta,
      concealedMs: (stop.stats.concealedSamples / outRate) * 1000,
      silentMs: (stop.stats.silentConcealedSamples / outRate) * 1000,
      events: stop.stats.concealmentEvents,
      silentEvents: stop.stats.silentConcealmentEvents,
      msPerQuantum,
    };
  }

  test("fill, running dry and concealment behave the same at 24, 44.1 and 48 kHz", () => {
    const [base, ...others] = OUTPUT_RATES.map(lifecycle);
    if (!base) throw new Error("no baseline");
    expect(base.silentWhileFilling).toBe(true);
    expect(base.startQuanta).toBe(0);
    expect(base.events).toBe(1);
    // ~100 ms of gap was covered, ~60 ms of it after the 40 ms fade.
    expect(base.concealedMs).toBeGreaterThan(95);
    expect(base.concealedMs).toBeLessThan(130);
    for (const r of others) {
      expect(r.silentWhileFilling).toBe(true);
      expect(r.startQuanta).toBe(0);
      expect(r.events).toBe(base.events);
      expect(r.silentEvents).toBe(base.silentEvents);
      // Counted in OUTPUT samples, so compared in ms, within a quantum of each.
      expect(Math.abs(r.concealedMs - base.concealedMs)).toBeLessThan(
        r.msPerQuantum + base.msPerQuantum,
      );
      expect(Math.abs(r.silentMs - base.silentMs)).toBeLessThan(r.msPerQuantum + base.msPerQuantum);
    }
  });

  test.each(OUTPUT_RATES)("reports the backlog in TTS-rate time at %d Hz", (outRate) => {
    const w = atDeviceRate(outRate);
    writePcm(w, tone(200, 0, 72_000)); // 3 s
    const reported: number[] = [];
    for (let q = 0; q < 200 && reported.length === 0; q++) {
      render(w, QUANTUM);
      for (const m of w.posted) {
        const p = m as { event?: string; bufferedMs?: number };
        if (p.event === "progress") reported.push(p.bufferedMs ?? 0);
      }
    }
    // The first report lands ~one progress interval in; whatever has played
    // by then, the backlog is in ms of reply, not of device samples.
    expect(reported[0]).toBeGreaterThan(2000);
    expect(reported[0]).toBeLessThanOrEqual(3000);
  });

  test.each(OUTPUT_RATES)("plays a turn at %d Hz for as long as it lasts at 24 kHz", (outRate) => {
    const w = atDeviceRate(outRate);
    writePcm(w, tone(200, 0, 2400)); // 100 ms
    w.sendMessage({ event: "done", turn: 1 });
    const out = renderToStop(w);
    let last = out.length - 1;
    while (last >= 0 && out[last] === 0) last--;
    // The filter's last few ms are played out, not cut: every sample of the
    // input's span is there, give or take the converter's 1-sample rounding.
    expect(Math.abs(last + 1 - (2400 * outRate) / TTS_RATE)).toBeLessThanOrEqual(2);
  });
});

describe("playback-processor removes hard cuts", () => {
  /**
   * The largest step a 200 Hz, 0.8-amplitude tone takes at `outRate`, with
   * headroom. A cut or a level jump on this tone is several times larger.
   */
  const clickLimit = (outRate: number): number => 1.6 * 0.8 * ((2 * Math.PI * 200) / outRate);

  test.each(OUTPUT_RATES)("no click at a turn's start or end at %d Hz", (outRate) => {
    const w = atDeviceRate(outRate);
    // Starts mid-cycle near the peak and ends mid-cycle: both edges are steps
    // to and from ~0.8 unless something ramps them.
    const pcm = tone(200, 30, 4800 + 13);
    writePcm(w, pcm);
    w.sendMessage({ event: "done", turn: 1 });
    const out = [0, ...renderToStop(w)];
    expect(Math.max(...out.map(Math.abs))).toBeGreaterThan(0.75);
    expect(maxJump(out)).toBeLessThan(clickLimit(outRate));
  });

  test.each(OUTPUT_RATES)("no click recovering from running dry at %d Hz", (outRate) => {
    const w = atDeviceRate(outRate);
    writePcm(w, tone(200, 0, 4800));
    const out = renderQuanta(w, Math.ceil((4800 * outRate) / TTS_RATE / QUANTUM) - 1);
    // A short gap — the concealment is still loud when audio returns, which
    // is where a jump between the two would be widest...
    out.push(...renderQuanta(w, 4));
    // ...and the reply resumes where it stopped, so its phase no longer
    // matches the concealment that kept time running across the gap.
    writePcm(w, tone(200, 4800, 4800));
    out.push(...renderQuanta(w, 12));
    expect(lastStopOrNull(w)).toBeNull();
    expect(maxJump(out)).toBeLessThan(clickLimit(outRate));
  });

  test.each(OUTPUT_RATES)("no click across an interrupt at %d Hz", (outRate) => {
    const w = atDeviceRate(outRate);
    writePcm(w, tone(200, 0, 9600));
    const out = renderQuanta(w, Math.ceil((2400 * outRate) / TTS_RATE / QUANTUM) + 3);
    expect(Math.max(...out.slice(-QUANTUM).map(Math.abs))).toBeGreaterThan(0.5);
    w.sendMessage({ event: "interrupt" });
    // The next turn's audio coalesces right behind the interrupt.
    writePcm(w, tone(200, 1234, 2400));
    w.sendMessage({ event: "done", turn: 2 });
    out.push(...renderToStop(w));
    expect(maxJump(out)).toBeLessThan(clickLimit(outRate));
  });

  test.each(OUTPUT_RATES)(
    "an interrupt fades out steadily, and the next turn plays in full after it, at %d Hz",
    (outRate) => {
      const w = atDeviceRate(outRate);
      // A constant level makes the fade's envelope the signal itself.
      writePcm(w, new Array(9600).fill(0x40_00));
      renderQuanta(w, Math.ceil((2400 * outRate) / TTS_RATE / QUANTUM) + 3);
      w.sendMessage({ event: "interrupt" });
      // Interrupts still end the turn on the spot.
      expect(lastStop(w).reason).toBe("interrupt");
      const next = new Array(2400).fill(-0x40_00); // opposite sign: easy to tell apart
      writePcm(w, next);
      w.sendMessage({ event: "done", turn: 2 });
      const out = renderToStop(w);

      const tail = out.slice(
        0,
        out.findIndex((v) => v <= 0),
      );
      // ~5 ms of the cancelled turn, falling the whole way from its level.
      expect(tail.length).toBeGreaterThan((4 * outRate) / 1000);
      expect(tail[0]).toBeGreaterThan(0.45);
      for (let i = 1; i < tail.length; i++) expect(tail[i]).toBeLessThan(tail[i - 1] as number);
      expect(tail.at(-1)).toBeLessThan(0.01);

      // Nothing of the next turn was eaten by the tail: all of it follows.
      const played = out.slice(tail.length).filter((v) => v < 0).length;
      expect(Math.abs(played - (2400 * outRate) / TTS_RATE)).toBeLessThanOrEqual(2);
      expect(Math.min(...out)).toBeCloseTo(-0.5, 2);
    },
  );
});

/** The last stop message, or null when the turn has not ended. */
function lastStopOrNull(w: WorkletHarness): StopMessage | null {
  const stopsSeen = w.posted.filter((m) => (m as { event?: string }).event === "stop");
  return (stopsSeen.at(-1) as StopMessage | undefined) ?? null;
}

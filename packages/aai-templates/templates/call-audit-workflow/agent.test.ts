// Copyright 2026 the AAI authors. MIT license.
/**
 * Specs for the audit desk's declaration, its ffmpeg argv, the two analyses it
 * reads back, and where it decides to cut.
 *
 * **No ffmpeg runs here, and that is the tier rather than a gap.** A unit test
 * may not spawn a subprocess, so the binary is the one thing these specs never
 * reach. What this file spends most of its lines on is everything the steps
 * DECIDE, because `media.ts` exists precisely to hold it: the argv is a pure
 * function, so it is a value to assert on rather than a string buried in a step;
 * and both analyses are parsed by pure functions, so ffmpeg's real output can be
 * a fixture. The ingest step is then driven end to end over `installStubFfmpeg`
 * (`@alexkroman1/aai-runtime/testing/vitest`), a scripted child in place of the
 * binary that answers with those same fixtures.
 *
 * The fixtures below are **captured from ffmpeg 6.1.1**, verbatim, by running the
 * argv these functions build. That matters more than it usually would: every field
 * here is a string ffmpeg chose (`"input_i" : "-16.19"`, tabs and spaces included),
 * so a fixture somebody typed from the documentation would be a spec that passes
 * against a parser no real recording can satisfy.
 *
 * The other ffmpeg step, `narrate`, gets the two things a spec reaches without a
 * child: the argv it will run, and the classification of a failure — which is
 * where a mistake is silent, since a `timeout` called fatal is a run that gives
 * up on work that would have finished.
 *
 * The last block runs the whole desk on the replay engine: `runWorkflow` starts
 * this desk's declared workflow in process, so the same scripted ffmpeg carries a
 * run to `completed`, through a failed segment and a resume. Its second half is
 * the ENGINE's half of the classification: with no ffmpeg the first step fails
 * fatally, and `FatalError` exists to stop the engine spending the six attempts
 * this call site asks for on a file that will never convert.
 */

import { readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { FatalError, RetryableError } from "@alexkroman1/aai/step-errors";
import {
  createWorkflowContext,
  runWorkflow,
  WORKFLOW_CONTEXT_NOW,
} from "@alexkroman1/aai-runtime/testing";
import {
  installStubFfmpeg,
  installStubWorld,
  type StubFfmpegReply,
} from "@alexkroman1/aai-runtime/testing/vitest";
import { beforeEach, describe, expect, test, vi } from "vitest";
import agentDef, { audit } from "./agent.ts";
import {
  auditFlow,
  joinSegments,
  SEGMENT_CONCURRENCY,
  transcribeSegment,
} from "./workflows/audit.ts";
import { ingestRecording } from "./workflows/ingest.ts";
import {
  ANALYSIS_FORMAT,
  BYTES_PER_SECOND,
  durationSeconds,
  type Loudness,
  MAX_SEGMENT_SECONDS,
  MediaAnalysisError,
  MIN_SILENCE_SECONDS,
  measureLoudnessArgs,
  normalizeArgs,
  parseLoudness,
  parseSilences,
  planSegments,
  type Silence,
  speechFraction,
} from "./workflows/media.ts";
import { narrate, summarize } from "./workflows/summarize.ts";

/** The id every spec below uploads under. */
const UPLOAD_ID = "upl_test";

/**
 * `loudnorm`'s first pass, exactly as ffmpeg 6.1.1 printed it to stderr.
 *
 * Kept verbatim — the leading log line, the blank line, the tab indentation, and
 * every value as a STRING. Two of those are load-bearing: the parser has to FIND
 * the block rather than assume the text starts with it, and it has to coerce
 * strings rather than read numbers.
 */
const LOUDNORM_STDERR = `[Parsed_loudnorm_0 @ 0x558882c84140]
{
\t"input_i" : "-16.19",
\t"input_tp" : "-7.42",
\t"input_lra" : "4.80",
\t"input_thresh" : "-26.34",
\t"output_i" : "-16.13",
\t"output_tp" : "-7.48",
\t"output_lra" : "4.80",
\t"output_thresh" : "-26.26",
\t"normalization_type" : "dynamic",
\t"target_offset" : "0.13"
}
`;

/**
 * What `ametadata=mode=print:file=…` wrote for a 20-second recording, verbatim.
 *
 * Two things about it are the whole reason `parseSilences` is not a two-line
 * regex, and both were verified rather than assumed:
 *
 * - The event times are NOT the frame's `pts_time`. `silence_start=3` sits on a
 *   frame at 3.599, because the filter needed 0.6s of silence to be sure.
 * - The LAST event has no `silence_end`. The recording ended during a pause, so
 *   the filter never saw the sound come back.
 */
const SILENCE_LOG = `frame:155  pts:158720  pts_time:3.59909
lavfi.silence_start=3
frame:215  pts:220160  pts_time:4.99229
lavfi.silence_end=5.00005
lavfi.silence_duration=2.00005
frame:370  pts:378880  pts_time:8.59138
lavfi.silence_start=7.99998
frame:430  pts:440320  pts_time:9.98458
lavfi.silence_end=10
lavfi.silence_duration=2.00007
frame:585  pts:599040  pts_time:13.5837
lavfi.silence_start=13
frame:645  pts:660480  pts_time:14.9769
lavfi.silence_end=15
lavfi.silence_duration=2.00007
frame:801  pts:820224  pts_time:18.5992
lavfi.silence_start=18
`;

/**
 * Bytes the real normalize pass wrote for the recording {@link SILENCE_LOG} came
 * from, and the exact seconds that is.
 *
 * Not 20 seconds: AAC carries encoder priming samples, so decoding a nominally
 * 20-second file yields 20.015625. The difference is small and it is the whole
 * reason `planSegments` takes a byte count — see `durationSeconds`.
 */
const REAL_PCM_BYTES = 640_500;
const EXACT_SECONDS = durationSeconds(REAL_PCM_BYTES);

/** The measurement above, parsed — the input the second pass's argv is built from. */
const MEASURED: Loudness = {
  inputLufs: -16.19,
  inputTruePeak: -7.42,
  inputRange: 4.8,
  inputThreshold: -26.34,
  targetOffset: 0.13,
};

/**
 * The bytes one stubbed request carried, ASSERTED rather than cast.
 *
 * A `throw` returns `never`, so this narrows without an `as Uint8Array` — and the
 * cast is what a first draft reaches for, which Biome then rejects as unsafe
 * optional chaining, because a missing call would throw on `.byteLength` rather
 * than fail with a message. A typed seam is the repo's remedy for a concentration
 * of identical casts, and two is where it starts paying.
 *
 * A bare `throw` rather than `expect.fail`, which is the shape the repo prefers in
 * a test BODY and which Biome's `noMisplacedAssertion` forbids in a helper — an
 * assertion outside a `test()` is a real hazard, and here the throw is doing type
 * narrowing rather than making a claim.
 */
function sentBytes(body: unknown): Uint8Array {
  if (!(body instanceof Uint8Array)) {
    throw new TypeError("the stub records a Uint8Array request body");
  }
  return body;
}

/** A pause at each of `starts`, each exactly long enough to be a candidate. */
function pauses(...starts: number[]): Silence[] {
  return starts.map((startSec) => ({ startSec, endSec: startSec + MIN_SILENCE_SECONDS }));
}

describe("the declaration", () => {
  test("takes the recording as an UPLOAD, which is what makes the form a file picker", () => {
    expect(audit.uploads).toEqual(["recording"]);
  });

  test("offers real voice ids, so the synthesis cannot fail silently in band", async () => {
    // A wrong voice is accepted by the socket and refused in band, so the schema
    // is the only thing that can catch one. The list is read from the SDK catalog.
    expect(
      (await audit.input?.["~standard"].validate({ recording: UPLOAD_ID, voice: "not-a-voice" }))
        ?.issues,
    ).toBeTruthy();
    expect(
      (await audit.input?.["~standard"].validate({ recording: UPLOAD_ID, voice: "aai-kyla" }))
        ?.issues,
    ).toBeUndefined();
  });

  test("accepts a recording with no voice chosen, so the SDK default applies", async () => {
    expect(
      (await audit.input?.["~standard"].validate({ recording: UPLOAD_ID }))?.issues,
    ).toBeUndefined();
  });
});

describe("the ffmpeg argv", () => {
  test("every invocation is quiet, non-interactive, and overwrites", () => {
    // `-nostdin` is the one that matters in a guest: an ffmpeg that decides to
    // read stdin is a process that never exits.
    for (const argv of [
      measureLoudnessArgs("in.m4a"),
      normalizeArgs("in.m4a", MEASURED, "out.pcm", "silence.txt"),
    ]) {
      expect(argv).toEqual(expect.arrayContaining(["-hide_banner", "-nostats", "-nostdin", "-y"]));
    }
  });

  test("the measure pass writes no audio and asks for JSON", () => {
    const argv = measureLoudnessArgs("in.m4a");
    // `-f null -` is what makes this cost a decode and produce five numbers.
    expect(argv.slice(-3)).toEqual(["-f", "null", "-"]);
    expect(argv.join(" ")).toContain("print_format=json");
  });

  test("the measure pass runs at `info`, because that is where the JSON is printed", () => {
    // The failure this pins is silent: at `-loglevel error` the pass still runs
    // and still succeeds, and prints nothing at all — which reads as a parser bug.
    const argv = measureLoudnessArgs("in.m4a");
    expect(argv[argv.indexOf("-loglevel") + 1]).toBe("info");
  });

  test("the normalize pass stays quiet, because its analysis goes to a FILE", () => {
    const argv = normalizeArgs("in.m4a", MEASURED, "out.pcm", "silence.txt");
    expect(argv[argv.indexOf("-loglevel") + 1]).toBe("error");
    // `ametadata` writes the path directly rather than through the log, which is
    // the property that lets this pass be both silent and complete.
    expect(argv.join(" ")).toContain("ametadata=mode=print:file=silence.txt");
  });

  test("the normalize pass feeds back every measured value", () => {
    // A missing `measured_*` makes loudnorm silently run a ONE-pass normalization
    // instead — no error, just a different result — so all five are pinned.
    const filter = normalizeArgs("in.m4a", MEASURED, "out.pcm", "silence.txt").join(" ");
    expect(filter).toContain("measured_I=-16.19");
    expect(filter).toContain("measured_TP=-7.42");
    expect(filter).toContain("measured_LRA=4.8");
    expect(filter).toContain("measured_thresh=-26.34");
    expect(filter).toContain("offset=0.13");
    // One constant gain rather than a moving one, so speech does not pump.
    expect(filter).toContain("linear=true");
  });

  test("the normalize pass writes HEADERLESS PCM in the analysis format", () => {
    // The decision the whole template rests on: `-f s16le`, not `-f wav`, so byte
    // zero is second zero and nothing has to parse a RIFF chunk list.
    const argv = normalizeArgs("in.m4a", MEASURED, "out.pcm", "silence.txt");
    expect(argv.slice(-3)).toEqual(["-f", "s16le", "out.pcm"]);
    expect(argv[argv.indexOf("-ar") + 1]).toBe(String(ANALYSIS_FORMAT.sampleRate));
    expect(argv[argv.indexOf("-ac") + 1]).toBe(String(ANALYSIS_FORMAT.channels));
    expect(argv[argv.indexOf("-c:a") + 1]).toBe("pcm_s16le");
  });

  test("the filter chain is ONE argv element, so its commas never meet a shell", () => {
    // `runFfmpeg` spawns without a shell, which is what makes an unquoted filter
    // graph safe — and what would break if this were ever assembled into a string.
    const argv = normalizeArgs("in.m4a", MEASURED, "out.pcm", "silence.txt");
    const filter = argv[argv.indexOf("-af") + 1] ?? "";
    expect(filter).toContain(",silencedetect=");
    expect(filter.startsWith("loudnorm=")).toBe(true);
  });
});

describe("reading the loudness measurement", () => {
  test("parses ffmpeg's own block, strings and all", () => {
    expect(parseLoudness(LOUDNORM_STDERR)).toEqual(MEASURED);
  });

  test("finds the block after whatever info-level chatter preceded it", () => {
    // The pass runs at `-loglevel info`, so the captured stderr tail holds stream
    // descriptions and a muxing-overhead line before the JSON.
    const noisy = `  Stream #0:0(und): Audio: pcm_s16le, 192000 Hz, mono\nsize=N/A time=00:00:17.20\n${LOUDNORM_STDERR}`;
    expect(parseLoudness(noisy)).toEqual(MEASURED);
  });

  test("takes the LAST block, so a retried pass reads its own numbers", () => {
    const twice = LOUDNORM_STDERR + LOUDNORM_STDERR.replace('"-16.19"', '"-20.50"');
    expect(parseLoudness(twice).inputLufs).toBe(-20.5);
  });

  test("names the missing `-loglevel info` when nothing was printed", () => {
    // The most likely way this breaks, so the message says how to fix it rather
    // than reporting a parse failure.
    expect(() => parseLoudness("size=N/A time=00:00:17.20\n")).toThrow(MediaAnalysisError);
    expect(() => parseLoudness("")).toThrow(/-loglevel info/);
  });

  test("names the KEY when a value is missing or unparseable", () => {
    // A silent `NaN` would flow into the second pass's argv as the literal text
    // `NaN` and come back as an ffmpeg option-parsing error about a filter.
    const missing = LOUDNORM_STDERR.replace('"input_tp" : "-7.42",', "");
    expect(() => parseLoudness(missing)).toThrow(/input_tp/);
  });

  test("names the KEY when the value is unreadable, and QUOTES what came", () => {
    // The other half of the case above: the key is there and holds something no
    // number can be read out of — `"n/a"`, which is ffmpeg's own spelling for a
    // value it could not measure, or a type that was never a number. Terminal
    // either way, and the message has to carry the value, which is why the
    // object gate and the value schema are two parses rather than one.
    expect(() => parseLoudness(LOUDNORM_STDERR.replace('"-7.42"', '"n/a"'))).toThrow(
      /input_tp.*got "n\/a"/,
    );
    expect(() => parseLoudness(LOUDNORM_STDERR.replace('"-7.42"', "[1,2]"))).toThrow(/input_tp/);
  });

  test("coerces exactly as `Number(…)` does, corners included", () => {
    // Every value is a STRING on the wire, so the read has always been a
    // coercion — and `Number(null)` is 0, not `NaN`. Pinned rather than
    // tightened: the schema replaced a hand-written reader, so its corners are
    // the ones that reader had, and narrowing them is a change to make on
    // purpose rather than a side effect of declaring a schema.
    const nulled = LOUDNORM_STDERR.replace('"0.13"', "null");
    expect(parseLoudness(nulled).targetOffset).toBe(0);
  });

  test("refuses a block that is not JSON at all", () => {
    expect(() => parseLoudness("[loudnorm] {not json}")).toThrow(MediaAnalysisError);
    expect(() => parseLoudness("[loudnorm] {not json}")).toThrow(/not JSON/);
  });
});

describe("reading the pauses", () => {
  test("parses every event ffmpeg logged, and closes the unterminated one", () => {
    // The trailing `silence_start=18` has no `silence_end` — the recording ended
    // during the pause. It is closed at the duration, which is why this function
    // takes one.
    expect(parseSilences(SILENCE_LOG, EXACT_SECONDS)).toEqual([
      { startSec: 3, endSec: 5.000_05 },
      { startSec: 7.999_98, endSec: 10 },
      { startSec: 13, endSec: 15 },
      { startSec: 18, endSec: EXACT_SECONDS },
    ]);
  });

  test("reads the EVENT time, not the frame's", () => {
    // `silence_start=3` sits on a frame at `pts_time:3.59909`. Reading the frame
    // would put every cut 0.6s late and lose the word before it.
    const [first] = parseSilences(SILENCE_LOG, EXACT_SECONDS);
    expect(first?.startSec).toBe(3);
  });

  test("an empty log is no pauses, not a failure", () => {
    // Verified against ffmpeg 6.1: `ametadata` creates the file at filter-init, so
    // a recording with no pause in it leaves an empty log rather than none.
    expect(parseSilences("", 30)).toEqual([]);
  });

  test("a pause that never ended before a recording that already did is dropped", () => {
    // `durationSec` is measured from the PCM byte count and the log from the same
    // pass, so they agree — but a zero-length pause would produce a cut candidate
    // at the very end, which `planSegments` would then have to reject.
    expect(parseSilences("lavfi.silence_start=30\n", 30)).toEqual([]);
  });

  test("an end without a start is ignored rather than inventing a pause at zero", () => {
    expect(parseSilences("lavfi.silence_end=4\n", 30)).toEqual([]);
  });

  test("a truncated numeric value is skipped rather than read as NaN", () => {
    // A `NaN` boundary would make every downstream comparison false, so the cut
    // planner would silently fall back to blind cuts for the whole recording.
    expect(parseSilences("lavfi.silence_start=\nlavfi.silence_end=4\n", 30)).toEqual([]);
  });
});

describe("planning where to cut", () => {
  test("a recording inside the cap is one segment, whatever its pauses", () => {
    // Nothing to decide, and the pauses must not tempt the planner into cutting: a
    // request per pause would be dozens of requests for a two-minute call.
    const segments = planSegments(pauses(10, 20, 30), 60 * BYTES_PER_SECOND);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ index: 0, startByte: 0, startMs: 0, endMs: 60_000 });
    expect(segments[0]?.endByte).toBe(60 * BYTES_PER_SECOND);
  });

  test("cuts at the LAST pause that still fits, not the first", () => {
    // Greedy from the front, so segments are as long as the cap allows — the
    // alternative is twice as many requests for the same audio.
    const segments = planSegments(pauses(30, 60, 100), 150 * BYTES_PER_SECOND);
    // The pause at 100 spans 100–100.6, so its midpoint is 100.3.
    expect(segments.map((s) => s.endMs)).toEqual([100_300, 150_000]);
  });

  test("the cut is the pause's MIDPOINT, so neither side is clipped", () => {
    // Cutting at the start clips the decay of the word before; cutting at the end
    // clips the attack of the word after.
    const segments = planSegments([{ startSec: 100, endSec: 101 }], 150 * BYTES_PER_SECOND);
    expect(segments[0]?.endMs).toBe(100_500);
  });

  test("segments are contiguous and non-overlapping, which is what deletes the stitcher", () => {
    const segments = planSegments(pauses(50, 100, 160, 210), 260 * BYTES_PER_SECOND);
    expect(segments.length).toBeGreaterThan(1);
    for (const [i, segment] of segments.entries()) {
      if (i === 0) continue;
      expect(segment.startByte).toBe(segments[i - 1]?.endByte);
      expect(segment.startMs).toBe(segments[i - 1]?.endMs);
    }
    expect(segments[0]?.startByte).toBe(0);
    expect(segments.at(-1)?.endByte).toBe(260 * BYTES_PER_SECOND);
  });

  test("no segment exceeds the endpoint's cap", () => {
    const segments = planSegments(pauses(20, 40, 61, 130, 200), 400 * BYTES_PER_SECOND);
    for (const segment of segments) {
      expect(segment.endMs - segment.startMs).toBeLessThanOrEqual(MAX_SEGMENT_SECONDS * 1000);
    }
  });

  test("an unbroken monologue falls back to a blind cut, and SAYS so", () => {
    // The case the pretty invariant cannot serve. Refusing it would be the worse
    // trade, so it degrades to exactly what `transcription-workflow` does — and
    // reports it, because a mangled word at a seam is otherwise a mystery.
    const segments = planSegments([], 300 * BYTES_PER_SECOND);
    expect(segments).toHaveLength(3);
    expect(segments.map((s) => s.endMs)).toEqual([110_000, 220_000, 300_000]);
    expect(segments.map((s) => s.cutInSpeech)).toEqual([true, true, false]);
  });

  test("a cut that landed in a pause is NOT reported as a blind cut", () => {
    const segments = planSegments(pauses(100), 150 * BYTES_PER_SECOND);
    expect(segments.map((s) => s.cutInSpeech)).toEqual([false, false]);
  });

  test("a tail too short to be worth a request joins its predecessor", () => {
    // The endpoint refuses audio under 80ms, and a 0.4-second tail holds at most one
    // word — but the word is a word, so it is merged rather than dropped. A pause at
    // 150 leaves the predecessor well short of the cap, which is what makes the merge
    // legal; see the cap test below for when it is not.
    const segments = planSegments(pauses(150), 200.5 * BYTES_PER_SECOND);
    expect(segments).toHaveLength(2);
    expect(segments.at(-1)?.endMs).toBe(200_500);
  });

  test("a short tail is NOT absorbed into a segment already at the cap", () => {
    // The greedy loop leaves a final segment of at most `MAX_SEGMENT_SECONDS`, so
    // merging a sub-second tail into a predecessor already at the cap would make one
    // 110.5 seconds long — inside the endpoint's own 120-second limit, and outside
    // the bound this module promises. A short final request is the cheaper mistake,
    // and it is still an order of magnitude above the 80ms the endpoint refuses.
    const segments = planSegments([], 110.5 * BYTES_PER_SECOND);
    expect(segments).toHaveLength(2);
    for (const segment of segments) {
      expect(segment.endMs - segment.startMs).toBeLessThanOrEqual(MAX_SEGMENT_SECONDS * 1000);
    }
    // Still contiguous, still covering the whole recording.
    expect(segments[0]?.endByte).toBe(segments[1]?.startByte);
    expect(segments.at(-1)?.endMs).toBe(110_500);
  });

  test("every byte offset lands on a sample-frame boundary", () => {
    // A byte offset mid-sample shifts every sample after it by one byte, which is
    // not a click — it is white noise the decoder transcribes into confident
    // nonsense.
    const frame = (ANALYSIS_FORMAT.channels * ANALYSIS_FORMAT.bitsPerSample) / 8;
    for (const segment of planSegments(pauses(37.333, 88.777, 150.5), 200 * BYTES_PER_SECOND)) {
      expect(segment.startByte % frame).toBe(0);
      expect(segment.endByte % frame).toBe(0);
    }
  });

  test("an empty recording plans nothing rather than one empty request", () => {
    expect(planSegments([], 0)).toEqual([]);
  });

  test("the real 20-second capture is one segment covering all of it", () => {
    // End to end over the captured fixture, which is the case a reader can check
    // against the numbers in `SILENCE_LOG`.
    const silences = parseSilences(SILENCE_LOG, EXACT_SECONDS);
    const segments = planSegments(silences, REAL_PCM_BYTES);
    expect(segments).toHaveLength(1);
    expect(segments[0]?.cutInSpeech).toBe(false);
  });

  test("the last segment never addresses a byte the file does not have", () => {
    // The twelve-byte bug this API shape exists to prevent: planning from a
    // duration rounded to whole milliseconds put `endByte` at 640,512 for a
    // 640,500-byte file. `stepReadUpload` clamps a window to the stored size, so
    // nothing threw — the plan was simply describing audio that does not exist.
    // Found by running the real argv against a real ffmpeg, which is the only
    // place a twelve-byte error was ever going to surface.
    for (const bytes of [REAL_PCM_BYTES, 32_001, 999_999, 2]) {
      const segments = planSegments(parseSilences(SILENCE_LOG, durationSeconds(bytes)), bytes);
      expect(segments.at(-1)?.endByte ?? 0).toBeLessThanOrEqual(bytes);
    }
  });
});

describe("what the page is told about the recording", () => {
  test("speech is the complement of the pauses", () => {
    // 20 seconds with 8 of pause in it.
    expect(
      Math.round(
        speechFraction(
          [
            { startSec: 3, endSec: 5 },
            { startSec: 8, endSec: 10 },
            { startSec: 13, endSec: 15 },
            { startSec: 18, endSec: 20 },
          ],
          20,
        ) * 100,
      ),
    ).toBe(60);
  });

  test("a recording of pure silence is 0% speech, and one with no pause is 100%", () => {
    expect(speechFraction([{ startSec: 0, endSec: 30 }], 30)).toBe(0);
    expect(speechFraction([], 30)).toBe(1);
  });

  test("a zero-length recording answers 0 rather than dividing by it", () => {
    expect(speechFraction([], 0)).toBe(0);
  });
});

describe("joining the segments", () => {
  /** Two segments whose shared boundary is `cutInSpeech` on the first. */
  function pair(cutInSpeech: boolean) {
    return [
      { index: 0, startByte: 0, endByte: 10, startMs: 0, endMs: 10, cutInSpeech },
      { index: 1, startByte: 10, endByte: 20, startMs: 10, endMs: 20, cutInSpeech: false },
    ];
  }

  test("a cut made in a pause becomes a paragraph break", () => {
    // The plan knows where the turn boundaries are, so the transcript can show
    // them. This is the one place `cutInSpeech` changes an output, not a report.
    expect(
      joinSegments(pair(false), [
        { index: 0, text: "Good morning." },
        { index: 1, text: "Let us begin." },
      ]),
    ).toBe("Good morning.\n\nLet us begin.");
  });

  test("a blind cut is joined with a space, because it landed mid-sentence", () => {
    expect(
      joinSegments(pair(true), [
        { index: 0, text: "the number was" },
        { index: 1, text: "roughly four" },
      ]),
    ).toBe("the number was roughly four");
  });

  test("puts the parts in index order however they arrived", () => {
    // `mapConcurrent` resolves in item order, so this is belt and braces — a merge
    // is where an ordering mistake would be invisible rather than loud.
    expect(
      joinSegments(pair(true), [
        { index: 1, text: "second" },
        { index: 0, text: "first" },
      ]),
    ).toBe("first second");
  });

  test("a segment that transcribed to nothing leaves no stray separator", () => {
    // A stretch that is all room tone comes back empty, and a naive join would
    // leave a leading or doubled break in the transcript.
    expect(
      joinSegments(pair(false), [
        { index: 0, text: "" },
        { index: 1, text: "words" },
      ]),
    ).toBe("words");
  });
});

describe("transcribing one segment", () => {
  /**
   * One second of stored PCM, and a sync endpoint that answers — a refusal
   * staged as a STATUS, so the classification below is a test of the SDK's
   * reading of it rather than of a `TranscribeError` a fake minted.
   */
  function stubProvider(failure?: { status: number; message: string }) {
    return installStubWorld({
      uploads: {
        files: {
          [UPLOAD_ID]: {
            bytes: new Uint8Array(BYTES_PER_SECOND),
            name: "call.pcm",
            type: "application/octet-stream",
          },
        },
      },
      transcribe: {
        text: "hello there",
        failure: failure === undefined ? undefined : { leg: "sync", ...failure },
      },
    }).provider;
  }

  const SEGMENT = {
    index: 0,
    startByte: 0,
    endByte: BYTES_PER_SECOND,
    startMs: 0,
    endMs: 1000,
    cutInSpeech: false,
  };

  test("puts a WAV header back on the headerless span before sending it", async () => {
    // The endpoint decodes each request independently, so a slice of raw PCM is
    // meaningless bytes until a header says what they are. `encodeWav` is the SDK's
    // — this template deliberately carries no copy of it.
    const calls = stubProvider();
    await expect(transcribeSegment(UPLOAD_ID, SEGMENT)).resolves.toEqual({
      index: 0,
      text: "hello there",
    });

    // Inside a multipart body, so the header is not at byte zero — what matters is
    // that it is there at all, and immediately followed by `WAVE`.
    const sent = new TextDecoder("latin1").decode(sentBytes(calls[0]?.body));
    expect(sent).toContain("RIFF");
    expect(sent.indexOf("WAVE")).toBe(sent.indexOf("RIFF") + 8);
  });

  test("sends the whole span, header included, and nothing else", async () => {
    const calls = stubProvider();
    await transcribeSegment(UPLOAD_ID, SEGMENT);
    // 44 bytes of canonical header plus one second of audio, inside a multipart
    // body — so the request is strictly larger than the span and close to it.
    const size = sentBytes(calls[0]?.body).byteLength;
    expect(size).toBeGreaterThan(BYTES_PER_SECOND);
    expect(size).toBeLessThan(BYTES_PER_SECOND + 2000);
  });

  test("a rate limit is RETRYABLE, so one busy minute does not fail the run", async () => {
    // The expected failure of a 32-wide fan-out, and the reason the BODY calls
    // this step with `maxWaits`: a `Retry-After` is waited out, not charged.
    stubProvider({ status: 429, message: "slow down" });
    await expect(transcribeSegment(UPLOAD_ID, SEGMENT)).rejects.toBeInstanceOf(RetryableError);
  });

  test("a rejected request is FATAL, so it is not asked five more times", async () => {
    stubProvider({ status: 400, message: "that is not audio" });
    await expect(transcribeSegment(UPLOAD_ID, SEGMENT)).rejects.toBeInstanceOf(FatalError);
  });

  test("the fan-out width is a constant, because the format is", () => {
    // The payoff of normalizing: a segment is at most 3.5 MB whatever was
    // uploaded, so there is no byte budget to divide — see the constant's doc.
    expect(SEGMENT_CONCURRENCY).toBe(32);
    expect(MAX_SEGMENT_SECONDS * BYTES_PER_SECOND * SEGMENT_CONCURRENCY).toBeLessThan(
      640 * 1024 * 1024,
    );
  });
});

describe("auditing the transcript", () => {
  test("asks for a script as well as lists, and keeps both", async () => {
    // The two-summaries decision: a voice reading a bullet list says "one. two.
    // three." with no connective tissue, so the schema demands sentences too.
    // The stub answers with TEXT, because that is what a gateway returns — and
    // `stepGenerateJson` parsing it is part of what this exercises.
    const { model } = installStubWorld({
      model: JSON.stringify({
        headline: "Renewal call with Northwind",
        risks: ["Nobody owns the migration date"],
        actions: ["Ana to send revised pricing"],
        spoken: "The renewal is close, but the migration date has no owner yet.",
      }),
    });

    const summary = await summarize("… transcript …", "call.m4a", 600_000);
    expect(summary.headline).toBe("Renewal call with Northwind");
    expect(summary.risks).toEqual(["Nobody owns the migration date"]);
    expect(summary.spoken).toContain("migration date");
    // The script is asked for by the schema the SDK appends to the system prompt.
    expect(model[0]?.system).toContain("READ ALOUD");
  });

  test("an empty risk list is an ANSWER, not a retry", async () => {
    // A schema that demanded a risk would get an invented one, which is worse than
    // silence on a call that really had none.
    installStubWorld({
      model: JSON.stringify({
        headline: "Weekly standup",
        risks: [],
        actions: [],
        spoken: "Nothing was decided and nothing is blocked.",
      }),
    });
    await expect(summarize("…", "standup.wav", 60_000)).resolves.toMatchObject({ risks: [] });
  });

  test("caps the risks and actions at what the schema promises the page", async () => {
    installStubWorld({
      model: JSON.stringify({
        headline: "A long call",
        risks: ["a", "b", "c", "d", "e"],
        actions: ["f", "g", "h", "i", "j"],
        spoken: "Many things.",
      }),
    });
    await expect(summarize("…", "call.m4a", 60_000)).resolves.toMatchObject({
      risks: ["a", "b", "c", "d"],
      actions: ["f", "g", "h", "i"],
    });
  });

  test("a reply with no spoken script is a RETRY rather than silence", async () => {
    // `spoken` is required rather than defaulted precisely so this fails: a default
    // would turn a missing field into half a second of audio nobody notices.
    installStubWorld({ model: JSON.stringify({ headline: "A call", risks: [], actions: [] }) });
    await expect(summarize("…", "call.m4a", 60_000)).rejects.toThrow();
  });
});

/**
 * What ffprobe prints for the m4a the fixtures above came from, cut to the
 * fields the step reads: one audio track, its codec, the container's duration.
 */
const PROBE_JSON = JSON.stringify({
  streams: [{ codec_type: "audio", codec_name: "aac", sample_rate: "44100", channels: "2" }],
  format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "20.000000" },
});

/** What the scripted mastering pass writes: the size `narrate` reports as `bytes`. */
const MP3_BYTES = 4096;

/**
 * The ffmpeg invocations, told apart by their argv rather than by their
 * order: the probe asks for streams, the measure pass writes to `-f null`,
 * the normalize pass names its silence log in the filter and its output
 * last, and `narrate`'s mastering pass writes an `.mp3`. Each ingest pass can
 * be overridden to stage one failure.
 */
function stubToolchain(
  overrides: {
    probe?: string;
    measure?: StubFfmpegReply;
    /** `false` leaves no log behind, which is the one file the step will not tolerate missing. */
    silenceLog?: string | false;
    /** How many bytes of PCM the normalize pass writes. Defaults to {@link REAL_PCM_BYTES}. */
    pcmBytes?: number;
  } = {},
) {
  return installStubFfmpeg(async ({ args }) => {
    if (args.includes("-show_streams")) return { stdout: overrides.probe ?? PROBE_JSON };
    if (args.includes("null")) return overrides.measure ?? { stderr: LOUDNORM_STDERR };
    // `narrate`'s mastering pass: it reads no silence log, and the step stores
    // whatever the encoder left at its output path, so a few bytes stand in.
    if (args.at(-1)?.endsWith(".mp3")) {
      await writeFile(args.at(-1) ?? "", new Uint8Array(MP3_BYTES));
      return {};
    }
    await writeFile(args.at(-1) ?? "", new Uint8Array(overrides.pcmBytes ?? REAL_PCM_BYTES));
    if (overrides.silenceLog !== false) {
      await writeFile(silenceLogOf(args), overrides.silenceLog ?? SILENCE_LOG);
    }
    return {};
  });
}

/** The path the normalize pass's `ametadata=…:file=` names. */
function silenceLogOf(args: readonly string[]): string {
  const filter = args[args.indexOf("-af") + 1] ?? "";
  return filter.slice(filter.indexOf("file=") + "file=".length);
}

describe("ingesting a recording, end to end on a scripted ffmpeg", () => {
  /**
   * The whole step with the BINARY faked and nothing else: `installStubFfmpeg`
   * swaps the child the SDK spawns, so the materialize, the two `orFatal` reads,
   * the byte count, the store and the name are the real code. The probe
   * answers JSON on stdout, the measure pass prints `loudnorm`'s block on
   * stderr, and the normalize pass writes the PCM and the silence log ITSELF —
   * which is what a pass that writes to a path looks like from the step's side.
   */

  /** `durationSeconds(REAL_PCM_BYTES)` as whole milliseconds — 20015.625 rounded. */
  const DURATION_MS = Math.round(EXACT_SECONDS * 1000);

  function stubRecording(name: string) {
    return installStubWorld({
      uploads: {
        writable: true,
        files: { [UPLOAD_ID]: { bytes: new Uint8Array(2048), name, type: "audio/mp4" } },
      },
      reporter: true,
    });
  }

  test("levels the recording, maps its pauses, and stores the PCM under the recording's name", async () => {
    const before = await readdir(tmpdir());
    const world = stubRecording("call.m4a");
    const ffmpeg = stubToolchain();

    const result = await ingestRecording(UPLOAD_ID);

    // Pass two's argv is built from pass one's MEASUREMENT, over the one
    // materialized source — the wiring `media.ts`'s pure specs cannot see.
    const [probe, measure, normalize] = ffmpeg.calls.map((call) => call.args);
    const source = probe?.at(-1) ?? "";
    expect(ffmpeg.calls).toHaveLength(3);
    expect(measure).toEqual(measureLoudnessArgs(source));
    expect(normalize).toEqual(
      normalizeArgs(source, MEASURED, normalize?.at(-1) ?? "", silenceLogOf(normalize ?? [])),
    );

    expect(result).toEqual({
      audio: expect.any(String),
      source: "call.m4a",
      codec: "aac",
      // From the BYTE COUNT the normalize pass wrote, not from ffprobe's 20.000000.
      durationMs: DURATION_MS,
      bytes: REAL_PCM_BYTES,
      loudness: MEASURED,
      ffmpegMs: expect.any(Number),
      // The unterminated last pause closes at the measured end, not at 20s.
      silences: [
        { startSec: 3, endSec: 5.000_05 },
        { startSec: 7.999_98, endSec: 10 },
        { startSec: 13, endSec: 15 },
        { startSec: 18, endSec: DURATION_MS / 1000 },
      ],
    });
    expect(DURATION_MS).toBe(20_016);
    // The two passes' wall clock, summed and rounded — a scripted child takes
    // next to none, so what is pinned is the shape rather than a figure.
    expect(Number.isInteger(result.ffmpegMs) && result.ffmpegMs >= 0).toBe(true);

    // Stored once, named after the recording with the extension it actually has,
    // and typed as what it is rather than as a container it lacks.
    expect(world.files?.writes).toHaveLength(1);
    expect(world.files?.writes[0]).toMatchObject({
      id: result.audio,
      name: "call.pcm",
      type: "application/octet-stream",
    });
    expect(world.files?.writes[0]?.bytes.byteLength).toBe(REAL_PCM_BYTES);

    expect(world.reported.lines).toEqual([
      "Reading call.m4a (2 KB).",
      "Levelling 0:20 of aac to 16 kHz mono.",
      "Levelled 0:20 from -16.19 LUFS, 60% speech across 4 pauses.",
    ]);

    // And the temp directory is gone on the path where it held 640 KB.
    const after = await readdir(tmpdir());
    expect(after.filter((name) => name.startsWith("aai-call-audit-"))).toEqual(
      before.filter((name) => name.startsWith("aai-call-audit-")),
    );
  });

  test("a label with no extension keeps its whole name, and a codec ffprobe did not name is `unknown`", async () => {
    const world = stubRecording("recording");
    stubToolchain({
      probe: JSON.stringify({ streams: [{ codec_type: "audio" }], format: {} }),
    });

    const result = await ingestRecording(UPLOAD_ID);

    expect(result.codec).toBe("unknown");
    expect(result.source).toBe("recording");
    expect(world.files?.writes[0]?.name).toBe("recording.pcm");
  });

  test("a measure pass that prints no loudnorm block fails FATALLY, before the normalize pass", async () => {
    stubRecording("call.m4a");
    // What `-loglevel error` would leave: the encode summary and no JSON. Every
    // retry would run the same argv and read the same nothing.
    const ffmpeg = stubToolchain({
      measure: { stderr: "size=N/A time=00:00:20.01 bitrate=N/A speed= 418x" },
    });

    await expect(ingestRecording(UPLOAD_ID)).rejects.toThrow(FatalError);
    await expect(ingestRecording(UPLOAD_ID)).rejects.toThrow(/printed no JSON block/);
    // Two spawns per attempt — the probe and the measure — and never the third.
    expect(ffmpeg.calls.map((call) => call.args.includes("null"))).toEqual([
      false,
      true,
      false,
      true,
    ]);
  });

  test("a measure pass that exits non-zero is fatal by ffmpeg's own classification", async () => {
    stubRecording("call.m4a");
    stubToolchain({ measure: { exitCode: 1, stderr: "Error while decoding stream #0:0" } });

    await expect(ingestRecording(UPLOAD_ID)).rejects.toThrow(FatalError);
    await expect(ingestRecording(UPLOAD_ID)).rejects.toThrow(/exited with code 1/);
  });

  test("a normalize pass that leaves no silence log is a plain failure, not a fatal one", async () => {
    stubRecording("call.m4a");
    stubToolchain({ silenceLog: false });

    // `ametadata` creates the file at filter-init, so a missing log is not a
    // recording with no pauses; it is something going wrong on this attempt,
    // and the step lets Node's own error through unwrapped — not a
    // `MediaAnalysisError`, so not what `orFatal` makes terminal.
    const outcome = await ingestRecording(UPLOAD_ID).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(outcome).toBeInstanceOf(Error);
    expect(outcome).not.toBeInstanceOf(FatalError);
    expect(outcome).not.toBeInstanceOf(MediaAnalysisError);
    expect(String(outcome)).toMatch(/ENOENT/);
  });
});

describe("the ffmpeg steps, up to the spawn", () => {
  /**
   * These reach the point where ffmpeg would run and stop there, DETERMINISTICALLY
   * — which is the trick that makes them unit tests rather than scenario tests.
   *
   * `AAI_FFMPEG_PATH` / `AAI_FFPROBE_PATH` name the binary the SDK resolves, so
   * pointing them at a path that does not exist produces `kind: "missing-binary"`
   * on every machine: one where ffmpeg is installed, one where it is not, and CI's
   * Linux leg alike. A test that instead relied on ffmpeg being ABSENT would pass
   * here and behave differently in CI, which is the green-locally/red-in-CI
   * asymmetry this repo is built to avoid.
   *
   * What they cover is everything before the subprocess — reading the upload,
   * materializing it, building the argv — plus the classification of the failure.
   * They also pin the behaviour a developer actually meets: `aai dev` on a laptop
   * with no ffmpeg is the one place dev/prod parity is partial, and it must fail
   * FATALLY with an installable remedy rather than retry four times.
   */
  beforeEach(() => {
    vi.stubEnv("AAI_FFMPEG_PATH", "/nonexistent/aai-test/ffmpeg");
    vi.stubEnv("AAI_FFPROBE_PATH", "/nonexistent/aai-test/ffprobe");
  });

  test("ingestRecording materializes the upload, then fails fatally with no ffprobe", async () => {
    // The `finally` in `withTempDir`, on the path that matters: a guest's disk is
    // small, and a step that leaked a directory per failed run would fill it.
    const before = await readdir(tmpdir());
    installStubWorld({
      uploads: {
        files: {
          [UPLOAD_ID]: { bytes: new Uint8Array(2048), name: "call.m4a", type: "audio/mp4" },
        },
      },
    });
    // Fatal, not retryable: four more attempts find the same missing binary, and the
    // message already carries the install instructions.
    await expect(ingestRecording(UPLOAD_ID)).rejects.toBeInstanceOf(FatalError);
    const after = await readdir(tmpdir());
    expect(after.filter((name) => name.startsWith("aai-call-audit-"))).toEqual(
      before.filter((name) => name.startsWith("aai-call-audit-")),
    );
  });

  test("narrate speaks first, then fails fatally with no ffmpeg to master with", async () => {
    // `stepSpeak` runs — the synthesis is not what is broken here — so this also
    // pins the ORDER: a step that mastered before speaking would fail without ever
    // calling the voice service.
    const { speech } = installStubWorld({ speech: true, uploads: { writable: true } });

    await expect(narrate("Read this back.", "aai-kyla")).rejects.toBeInstanceOf(FatalError);
    expect(speech.length).toBe(1);
    expect(speech[0]?.text).toBe("Read this back.");
  });
});

describe("the body's step policy", () => {
  /**
   * A `ctx.now` that answers each reach from `samples`, in order.
   *
   * The last value repeats rather than running out: a spec naming two reads
   * should fail on the DURATION if the body grows a third, not on an
   * `undefined` from the fake.
   */
  const clockReads = (...samples: readonly number[]) => {
    let reach = 0;
    return () => samples[Math.min(reach++, samples.length - 1)] ?? 0;
  };

  /**
   * A `ctx` that walks the whole body without running a single step.
   *
   * `runSteps: false` plus one journaled result per step name: no ffmpeg, no
   * provider, no model. Both specs below need the identical skeleton and each
   * only reads `ctx.steps` afterwards, so it is built once.
   */
  const walkedCtx = () =>
    createWorkflowContext({
      runSteps: false,
      // The body reads the clock at both ends with `ctx.now()`, which the engine
      // journals under `now!0` and `now!1`. A PRODUCER here rather than a fixed
      // number, so the two reaches differ and `elapsedMs` is assertable — based
      // on `WORKFLOW_CONTEXT_NOW`, the instant the fake otherwise freezes at, rather
      // than on a second arbitrary epoch nobody can relate to the first.
      now: clockReads(WORKFLOW_CONTEXT_NOW, WORKFLOW_CONTEXT_NOW + 3000),
      results: {
        ingestRecording: {
          audio: "upl_pcm",
          source: "call.wav",
          codec: "pcm_s16le",
          durationMs: 20_000,
          bytes: 60 * BYTES_PER_SECOND,
          silences: pauses(10, 20, 30),
          loudness: MEASURED,
          ffmpegMs: 1200,
        },
        transcribeSegment: { index: 0, text: "hello" },
        summarize: { headline: "H", risks: [], actions: [], spoken: "S." },
        narrate: { audio: "upl_wav", durationMs: 500, bytes: 32, ffmpegMs: 300 },
      },
    });

  test("raises the attempt budget on the one step whose failure is transient I/O", async () => {
    // The retry policy is an argument to `ctx.step`, so the CALL is the only
    // place it is observable. The ingest reads a whole recording out of the
    // store and writes a whole one back; every other step takes the default
    // (the fan-out waits out a rate limit with `maxWaits` instead).
    const ctx = walkedCtx();

    await auditFlow({ recording: UPLOAD_ID }, ctx);

    const budgets = new Map(ctx.steps.map((step) => [step.name, step.maxAttempts]));
    // The EXACT number, not `toBeGreaterThan(3)`: the value is a literal in the
    // body and a typo'd `maxAttempts: 4` is exactly what this should catch.
    expect(budgets.get("ingestRecording")).toBe(6);
    // Asserted as PRESENT-with-no-budget rather than as `get(…) === undefined`,
    // which a step the body never reached at all would also satisfy.
    for (const name of ["transcribeSegment", "narrate", "summarize"]) {
      expect(budgets.has(name)).toBe(true);
      expect(budgets.get(name)).toBeUndefined();
    }
    // The fan-out's rate limit is a WAIT budget, on that step and no other.
    const waits = new Map(ctx.steps.map((step) => [step.name, step.maxWaits]));
    expect(waits.get("transcribeSegment")).toBe(3);
    for (const name of ["ingestRecording", "narrate", "summarize"]) {
      expect(waits.get(name)).toBeUndefined();
    }
  });

  test("reads the clock with `ctx.now()` at each end, and subtracts in the body", async () => {
    // Two reaches of one method, keyed `now!0` and `now!1` and journaled
    // separately by the engine. This used to be two NAMED steps over an exported
    // one-line clock read, and the names existed only so a person reading the
    // run's history could tell the ends apart; the affordance journals the read
    // itself. What is left to assert is that the body subtracts two journaled
    // values rather than re-reading a clock, which is what makes a replay report
    // the same elapsed.
    const ctx = walkedCtx();

    const output = await auditFlow({ recording: UPLOAD_ID }, ctx);

    expect(output.elapsedMs).toBe(3000);
    // And the ffmpeg time is read off the journaled ingest and narrate results
    // rather than measured again — which is what makes a replay report what the
    // passes really cost instead of zero for work it did not redo.
    expect(output.ffmpegMs).toBe(1500);
    // And the clock is no longer a step, which is the other half of the claim: a
    // name here would mean the migration left one behind.
    expect(ctx.steps.map((step) => step.name)).not.toContain("clockStart");
  });
});

/**
 * `auditFlow` on the real replay engine, end to end.
 *
 * `runWorkflow` runs the engine in THIS process, off the agent's own `workflows`
 * declaration, with no bundler in the path — and `installStubFfmpeg` spies on
 * the spawn in that same process. So a whole run is reachable here: the ingest's
 * three passes and `narrate`'s mastering pass answer from {@link stubToolchain},
 * and everything between them — the plan, the fan-out, the summary, the speech,
 * the store — is the real code over `installStubWorld`.
 *
 * Two halves. The first drives a run to `completed`, and then one where a
 * segment fails once and the worker dies before the summary — the property this
 * desk exists to demonstrate: only the failed `transcribeSegment` is asked
 * again, and a resume replays every finished one from the journal. The second points the toolchain at a path that does not exist and
 * asserts the ENGINE's half of the fatal/retryable contract: a step that throws a
 * `FatalError` fails its run on the first attempt rather than spending the six
 * this body asks for. The step specs above assert the class; only a real engine
 * can assert what the class is FOR.
 */
describe("the run is DURABLE", () => {
  describe("a whole run, on a scripted toolchain", () => {
    /** A recording long enough to need three requests, cut at its two pauses. */
    const LONG_SECONDS = 250;
    const LONG_SILENCES = [
      "lavfi.silence_start=100",
      "lavfi.silence_end=102",
      "lavfi.silence_start=200",
      "lavfi.silence_end=202",
      "",
    ].join("\n");
    const SUMMARY = {
      headline: "Renewal call",
      risks: ["Budget not confirmed"],
      actions: ["Send the quote"],
      spoken: "The customer wants a quote by Friday.",
    };

    /** Which segment a sync request carries, read off its multipart filename. */
    function segmentIn(body: unknown): number | undefined {
      const text =
        typeof body === "string" ? body : new TextDecoder("latin1").decode(sentBytes(body));
      const index = text.match(/segment-(\d+)\.wav/)?.[1];
      return index === undefined ? undefined : Number(index);
    }

    /**
     * The world one run reaches: the recording, a writable store, the gateway,
     * the synthesizer — and the sync endpoint answering per SEGMENT, so the
     * transcript's order is the plan's and not the order the fan-out settled in.
     * `failOnce` refuses that segment's first request with a `500`, which the
     * step classifies as retryable.
     */
    function stubRun(failOnce?: number) {
      const asked: number[] = [];
      let failed = false;
      const world = installStubWorld({
        uploads: {
          writable: true,
          files: {
            [UPLOAD_ID]: { bytes: new Uint8Array(2048), name: "call.m4a", type: "audio/mp4" },
          },
        },
        model: JSON.stringify(SUMMARY),
        speech: true,
        pages: (request) => {
          const index = segmentIn(request.body);
          if (index === undefined) return;
          asked.push(index);
          if (index === failOnce && !failed) {
            failed = true;
            return { status: 500, body: { error: "staged refusal" } };
          }
          return { body: { text: `words of segment ${index}` } };
        },
      });
      stubToolchain({ pcmBytes: LONG_SECONDS * BYTES_PER_SECOND, silenceLog: LONG_SILENCES });
      return { world, asked };
    }

    test("runs to completed: ingest, the planned fan-out, the summary and the spoken audit", async () => {
      const { world, asked } = stubRun();

      const run = await runWorkflow(agentDef, "audit", { recording: UPLOAD_ID });

      expect(run.status).toBe("completed");
      // Cut at each pause's midpoint, so three requests and no blind cut.
      expect(run.output).toMatchObject({
        source: "call.m4a",
        codec: "aac",
        durationMs: LONG_SECONDS * 1000,
        segments: 3,
        blindCuts: 0,
        headline: SUMMARY.headline,
        spoken: SUMMARY.spoken,
        audioBytes: MP3_BYTES,
      });
      // In PLAN order, joined at a pause with a paragraph break.
      expect(run.output?.transcript).toBe(
        ["words of segment 0", "words of segment 1", "words of segment 2"].join("\n\n"),
      );
      expect([...asked].sort((a, b) => a - b)).toEqual([0, 1, 2]);
      // The id the run reports is the MP3 `narrate` stored.
      const mp3 = world.files?.writes.find((write) => write.name === "audit.mp3");
      expect(run.output?.audio).toBe(mp3?.id);
      expect(run.steps.filter((step) => step.name === "transcribeSegment")).toHaveLength(3);
    });

    test("a segment that fails is re-issued ALONE, and a resume replays the whole fan-out", async () => {
      // Segment 1's first request answers a 500 — retryable — and the worker
      // dies just before `summarize`, with the fan-out journaled.
      const { asked } = stubRun(1);
      const run = await runWorkflow(
        agentDef,
        "audit",
        { recording: UPLOAD_ID },
        { crashAt: "summarize" },
      );
      const attempts = () =>
        Object.fromEntries(
          run.steps
            .filter((step) => step.name === "transcribeSegment")
            .map((step) => [step.key, step.attempts]),
        );

      expect(run.crashed).toBe(true);
      // The failed segment was asked twice and its siblings once each: a retry
      // re-runs ONE step, never the fan-out around it.
      expect([...asked].sort((a, b) => a - b)).toEqual([0, 1, 1, 2]);
      expect(attempts()).toEqual({
        "transcribeSegment#0": 1,
        "transcribeSegment#1": 2,
        "transcribeSegment#2": 1,
      });

      // The redelivery walks the body again over the same journal: every
      // segment is replayed from it, so the provider hears nothing more.
      asked.length = 0;
      await run.restart();

      expect(run.status).toBe("completed");
      expect(asked).toEqual([]);
      expect(attempts()).toEqual({
        "transcribeSegment#0": 1,
        "transcribeSegment#1": 2,
        "transcribeSegment#2": 1,
      });
      expect(run.output?.transcript).toBe(
        ["words of segment 0", "words of segment 1", "words of segment 2"].join("\n\n"),
      );
    });
  });

  describe("a toolchain that is not there", () => {
    beforeEach(() => {
      installStubWorld({
        uploads: {
          files: {
            [UPLOAD_ID]: { bytes: new Uint8Array(2048), name: "call.m4a", type: "audio/mp4" },
          },
        },
      });
      // A path that does not exist, so every machine meets the same missing
      // toolchain: a developer with ffmpeg installed would otherwise run a real
      // conversion here, a slower and different test from CI, which has none.
      vi.stubEnv("AAI_FFMPEG_PATH", "/nonexistent/ffmpeg");
      vi.stubEnv("AAI_FFPROBE_PATH", "/nonexistent/ffprobe");
    });

    test("a FatalError in the first step fails the run on ONE attempt, not six", async () => {
      const run = await runWorkflow(agentDef, "audit", { recording: UPLOAD_ID });

      expect(run.status).toBe("failed");
      // Either member of the toolchain: which one the message names is the
      // step's business, and this spec is about neither. What it is about is the
      // two assertions below — the ENGINE honouring `FatalError`.
      expect(run.error).toMatch(/ff(mpeg|probe)/i);
      const ingest = run.steps.find((step) => step.name === "ingestRecording");
      // The whole point of `FatalError`: `maxAttempts: 6` is the budget this call
      // site asks for, and a failure that cannot change must not spend it. A step
      // that burned all six here would delay the real error by minutes in
      // production and cost five more conversions of a file that is not going to
      // convert.
      expect(ingest?.status).toBe("failed");
      expect(ingest?.attempts).toBe(1);
    });

    test("the failure is DURABLE: a redelivery reports it rather than trying again", async () => {
      const run = await runWorkflow(agentDef, "audit", { recording: UPLOAD_ID });
      expect(run.status).toBe("failed");

      // A terminal run is done, and a redelivery of one is ordinary rather than an
      // error — the platform's queue acks on a 200, so any delivery whose ack was
      // lost arrives again after the run finished.
      await run.restart();
      expect(run.status).toBe("failed");
      expect(run.steps.filter((step) => step.name === "ingestRecording")).toHaveLength(1);
      expect(run.deliveries).toBe(2);
    });

    test("the clock is journaled BEFORE the step that fails, so the run's start survives", async () => {
      // `ctx.now()` and the ingest are issued together in one `Promise.all`, so a
      // failing ingest must not lose the clock read that went out beside it. It is
      // journaled through the same append a step is, into a key space of its own —
      // which is why it reads back off `reads` rather than `steps`.
      const run = await runWorkflow(agentDef, "audit", { recording: UPLOAD_ID });

      const clock = run.reads.find((read) => read.key === "now!0");
      expect(clock?.kind).toBe("now");
      expect(typeof clock?.value).toBe("number");
    });
  });
});

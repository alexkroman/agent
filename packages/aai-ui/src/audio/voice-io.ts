// Copyright 2025 the AAI authors. MIT license.

import {
  PLAYBACK_DONE_MAX_WAIT_MS,
  PLAYBACK_DONE_POLL_MS,
  VOICE_CAPTURE_CONSTRAINTS,
} from "../types.ts";
import { assertGranted, releaseStreamOnFailure, workletCrash } from "./capture.ts";
import { type PreConnectCapture, startCapture } from "./preconnect.ts";

/**
 * How much of one turn's playback was covered by concealment rather than
 * received audio — the playback worklet's underrun report, in the shape
 * WebRTC's `inbound-rtp` audio stats use, so the numbers mean the same thing
 * here as in a `getStats()` dump.
 *
 * Sample counts are at the playback context's rate — the DEVICE's, not the
 * TTS stream's — as WebRTC counts at its playout rate; divide by the context's
 * `sampleRate` for time.
 *
 * A turn with `concealmentEvents: 0` never needed its jitter buffer; a turn
 * with a high `silentConcealedSamples` share starved for longer than
 * concealment can plausibly cover, which is a bandwidth problem rather than a
 * buffer-tuning one.
 *
 * @public
 */
export type PlaybackStats = {
  /** Samples emitted to cover a gap, including the silent ones. */
  concealedSamples: number;
  /** The subset of {@link PlaybackStats.concealedSamples} that were silence. */
  silentConcealedSamples: number;
  /** Distinct underrun episodes, however many render quanta each spanned. */
  concealmentEvents: number;
  /** Episodes that lasted long enough to decay to silence. */
  silentConcealmentEvents: number;
};

/** Configuration for creating a {@link VoiceIO} instance. */
export type VoiceIOOptions = {
  /** Sample rate in Hz expected by the STT engine (e.g. 16000). */
  sttSampleRate: number;
  /**
   * Sample rate in Hz used by the TTS engine (e.g. 24000). Playback converts it
   * to the device's rate, so it need not match the hardware.
   */
  ttsSampleRate: number;
  /** Source URL or data URI for the capture AudioWorklet processor. */
  captureWorkletSrc: string;
  /** Source URL or data URI for the playback AudioWorklet processor. */
  playbackWorkletSrc: string;
  /** Callback invoked with buffered PCM16 microphone data to send to the server. */
  onMicData: (pcm16: ArrayBuffer) => void;
  /**
   * Called when an AudioWorklet processor throws and is killed by the browser
   * (the node produces no further audio or messages), so the session can
   * transition out of listening/speaking instead of looking healthy forever.
   */
  onError?: ((err: Error) => void) | undefined;
  /**
   * Called at the end of any turn whose playback had to conceal a gap. Never
   * called for a clean turn, so it can be wired straight to a warning.
   */
  onPlaybackStats?: ((stats: PlaybackStats) => void) | undefined;
  /**
   * Called every {@link PLAYBACK_PROGRESS_INTERVAL_MS} while the playback
   * buffer holds unplayed agent audio, with its depth in ms. Wire it to the
   * session's `playback_progress` frame: it is the host's only closed-loop
   * view of playback, and without it the host assumes every chunk it forwards
   * starts playing on arrival at exactly 1.0x — so a client whose buffer runs
   * ahead of the wall clock is told the line is silent while the caller is
   * still listening. Unwired, the host degrades to that estimate.
   */
  onPlaybackProgress?: ((bufferedMs: number) => void) | undefined;
  /**
   * Called once if the microphone delivers nothing but digital silence for
   * the first {@link MIC_SILENCE_PROBE_MS} of capture — a muted or wrong input
   * device, which otherwise looks exactly like a user who hasn't spoken.
   */
  onMicSilent?: (() => void) | undefined;
  /**
   * A microphone already opened by {@link openPreConnectCapture}, whose buffered
   * audio is the start of this path's capture. Ownership passes to the
   * returned {@link VoiceIO}: its `close()` stops the stream.
   */
  preConnect?: PreConnectCapture | undefined;
  /**
   * Called once, before any live frame reaches `onMicData`, with the audio
   * {@link VoiceIOOptions.preConnect} held — already at `sttSampleRate`, in
   * order. Separate from `onMicData` because it is a deliberate burst the
   * sender's backpressure check must not drop. Unwired, it goes to
   * `onMicData` chunk by chunk.
   */
  onPreConnectAudio?: ((chunks: ArrayBuffer[]) => void) | undefined;
};

/**
 * Audio I/O interface for voice capture and playback.
 *
 * Manages microphone capture via an AudioWorklet and TTS audio playback
 * through a second AudioWorklet. Implements {@link AsyncDisposable} for
 * resource cleanup.
 */
export type VoiceIO = AsyncDisposable & {
  /** Enqueue a PCM16 audio buffer for playback through the TTS pipeline. */
  enqueue(pcm16Buffer: ArrayBuffer): void;
  /** Signal that all TTS audio for the current turn has been enqueued.
   *  Resolves when the worklet has finished playing all buffered audio. */
  done(): Promise<void>;
  /** Immediately stop playback and discard any buffered TTS audio. */
  flush(): void;
  /** Release all audio resources (microphone, AudioContext, worklets). */
  close(): Promise<void>;
};

/**
 * Create a {@link VoiceIO} instance that captures microphone audio and
 * plays back TTS audio using the Web Audio API.
 *
 * Playback runs on a context at the DEVICE's own rate (48 kHz on an iPhone,
 * 44.1 kHz on some Macs, 16 or 24 kHz on a Bluetooth headset with the mic
 * open), and the playback worklet converts the TTS stream to it with a
 * band-limited filter — so nothing between the worklet and the speaker
 * converts again. Capture runs on its own context at the STT rate, so the
 * browser converts the mic with its band-limited resampler; the two share one
 * context only when the device already runs at the STT rate. A browser that
 * declines the capture rate fails init rather than streaming mislabelled
 * audio.
 *
 * @param opts - Voice I/O configuration options.
 * @returns A promise that resolves to a {@link VoiceIO} handle.
 * @throws If microphone access is denied or AudioWorklet registration fails.
 */
export async function createVoiceIO(opts: VoiceIOOptions): Promise<VoiceIO> {
  const {
    sttSampleRate,
    ttsSampleRate,
    captureWorkletSrc,
    playbackWorkletSrc,
    onMicData,
    onError,
    onPlaybackStats,
    onPlaybackProgress,
    onMicSilent,
    preConnect,
  } = opts;
  const onPreConnectAudio =
    opts.onPreConnectAudio ??
    ((chunks: ArrayBuffer[]) => {
      for (const chunk of chunks) onMicData(chunk);
    });

  // A pre-connect capture already running at the STT rate IS this path's
  // capture: adopting its context and node keeps the stream seamless — no
  // gap, no overlap. At any other rate it hands over only the stream (the
  // grant) and its buffer, which is resampled below.
  const adopted = preConnect?.sampleRate === sttSampleRate ? preConnect : null;
  const detached = preConnect && !adopted ? await preConnect.detach() : null;

  // No sampleRate: the context runs at the hardware rate, and the playback
  // worklet converts the TTS stream to it (`inputRate` below). A context
  // asked for 24 kHz on a 48 kHz device makes the browser convert at the
  // output instead, and that conversion is where Safari's clicks came from.
  const ctx = new AudioContext({ latencyHint: "playback" });
  // One context can only run at one rate, so capture gets its own unless the
  // device already runs at the STT rate — the point being to let the browser
  // resample the mic stream, since its resampler is band-limited. `latencyHint:
  // "interactive"` because this side is barge-in sensitive, unlike playback.
  const sharesContext = !adopted && ctx.sampleRate === sttSampleRate;
  const capCtx =
    adopted?.ctx ??
    (sharesContext
      ? ctx
      : new AudioContext({ sampleRate: sttSampleRate, latencyHint: "interactive" }));

  // Release every context this call created, whether one or two.
  async function closeContexts(): Promise<void> {
    const contexts = sharesContext ? [ctx] : [ctx, capCtx];
    await Promise.all(
      contexts.map((c) =>
        c.close().catch((err: unknown) => {
          console.warn("AudioContext close failed:", err);
        }),
      ),
    );
  }

  // Mic permission, context resume, and worklet registration are independent —
  // run them concurrently so a slow permission prompt doesn't serialize setup.
  const streamPromise = preConnect
    ? Promise.resolve(preConnect.stream)
    : navigator.mediaDevices.getUserMedia({
        audio: { deviceId: { ideal: "default" }, ...VOICE_CAPTURE_CONSTRAINTS },
      });

  // A single Promise.all so the first rejection (typically getUserMedia
  // permission denial) fails the whole init immediately instead of waiting
  // for the remaining steps to settle.
  let stream: MediaStream;
  try {
    [stream] = await Promise.all([
      streamPromise,
      ctx.resume(),
      capCtx.resume(),
      // An adopted context registered the capture processor already.
      adopted ? undefined : capCtx.audioWorklet.addModule(captureWorkletSrc),
      ctx.audioWorklet.addModule(playbackWorkletSrc),
    ]);
    // The capture rate is not advisory: capture audio is sent to a socket
    // that declared sttSampleRate, so a context running at some other rate
    // streams audio that only sounds like speech to the wrong decoder. The
    // playback rate is whatever the device picked; the worklet converts.
    assertGranted(capCtx.sampleRate, sttSampleRate, "capture");
  } catch (err: unknown) {
    releaseStreamOnFailure(streamPromise);
    await closeContexts();
    throw err;
  }

  const { mic, capture } = adopted
    ? // Synchronous from the buffer's flush to the sink swap, so no live frame
      // can land between the two and reach the wire ahead of older audio.
      adopted.handOff({ onBuffered: onPreConnectAudio, onChunk: onMicData, onSilent: onMicSilent })
    : await startCapture(capCtx, stream, {
        onMicData,
        onMicSilent,
        // Resampled and flushed before `start()`, for the same ordering reason.
        buffered: detached,
        onBuffered: onPreConnectAudio,
      });

  // No further mic chunks will ever arrive — surface it rather than staying
  // silently deaf.
  capture.node.onprocessorerror = () => onError?.(workletCrash("capture"));

  let playNode: AudioWorkletNode | null = null;
  /**
   * Turn ids for the drain handshake. Every `done()` posts a fresh id and the
   * worklet echoes it on the matching 'stop', so a stop the worklet posted for
   * an EARLIER turn — already in flight when a barge-in flushed that turn —
   * cannot settle the current turn's wait. Dropping only `reason: 'interrupt'`
   * stops was not enough: the stale one is a legitimate drain stop, just for a
   * turn the host has already moved past, and settling on it reports the live
   * reply finished while it is still speaking.
   */
  let turnSeq = 0;
  /**
   * The drain wait in flight, if any.
   *
   * ONE field, because the resolver and the turn it belongs to are one fact:
   * as two independently-nulled variables they could disagree, and did — the
   * suspended-context branch of `done()` cleared the turn and left the resolver
   * set. A single nullable makes that unrepresentable.
   */
  let pendingStop: { turn: number; settle: () => void } | null = null;
  const lifecycle = new AbortController();

  /** Settle whatever drain wait is pending and forget the turn it belonged to. */
  function settlePendingStop(): void {
    const pending = pendingStop;
    pendingStop = null;
    pending?.settle();
  }

  /** The playback worklet's turn-boundary report (see `stopTurn` there). */
  type WorkletStopMessage = {
    reason?: "done" | "interrupt";
    /** The turn id this turn's 'done' carried, echoed back. */
    turn?: number | null;
    stats?: PlaybackStats;
  };

  function onWorkletStop(msg: WorkletStopMessage): void {
    // Report before the drops below: concealment that happened before a
    // barge-in is real playback trouble, and dropping the stop must not drop
    // the measurement with it.
    if (msg.stats && msg.stats.concealedSamples > 0) onPlaybackStats?.(msg.stats);
    // An interrupt's stop belongs to a turn flush() already settled, so it is
    // dropped outright rather than counted against the next turn.
    if (msg.reason === "interrupt") return;
    // A drain stop for a turn the host is no longer waiting on — the flush
    // that ended that turn already settled its promise. Settling here would
    // report the CURRENT reply finished while it is still speaking.
    if (pendingStop !== null && msg.turn !== pendingStop.turn) return;
    settlePendingStop();
  }

  // One persistent node per session: the worklet's 60s Float32 buffer is
  // multi-MB, so tearing it down per reply would pay a fresh allocation and
  // worklet instantiation on every conversational turn. The processor resets
  // its own per-turn state after each 'stop'.
  function ensurePlayNode(): AudioWorkletNode {
    if (playNode) return playNode;
    // The worklet reads its OUTPUT rate from its global scope (this node's
    // context, at the device rate); `inputRate` is the stream it converts from.
    const node = new AudioWorkletNode(ctx, "playback-processor", {
      processorOptions: { inputRate: ttsSampleRate },
    });
    node.connect(ctx.destination);
    node.port.onmessage = (e: MessageEvent) => {
      if (e.data.event === "stop") onWorkletStop(e.data as WorkletStopMessage);
      else if (e.data.event === "progress") onPlaybackProgress?.(e.data.bufferedMs as number);
    };
    // A dead processor never posts 'stop' — settle any pending done() wait so
    // session state can't hang in "speaking", then surface the failure.
    node.onprocessorerror = () => {
      const err = workletCrash("playback");
      settlePendingStop();
      onError?.(err);
    };
    playNode = node;
    return node;
  }

  const io: VoiceIO = {
    enqueue(pcm16Buffer: ArrayBuffer) {
      if (lifecycle.signal.aborted) return;
      if (pcm16Buffer.byteLength === 0) return;
      const node = ensurePlayNode();
      node.port.postMessage({ event: "write", buffer: new Uint8Array(pcm16Buffer) }, [pcm16Buffer]);
    },

    done() {
      if (!playNode) return Promise.resolve();
      // The turn is over — always tell the worklet, whether or not we wait:
      // without the 'done' the buffered reply strands (isDone stays false),
      // and on resume the processor conceals forever after the drain, with
      // its per-turn state and stats bleeding into the next reply.
      const turn = ++turnSeq;
      playNode.port.postMessage({ event: "done", turn });
      // The worklet reports completion from process(), which only runs while
      // the context is rendering. If it's suspended/closed (e.g. a backgrounded
      // tab), the 'stop' round-trip never happens — resolve now rather than hang.
      if (ctx.state !== "running") {
        // Settle a wait this call replaces, rather than dropping the resolver
        // and leaving its promise to strand.
        settlePendingStop();
        return Promise.resolve();
      }
      // `Promise.withResolvers` for the same reason `stop()` above uses it: the
      // resolver is stored on `pendingStop` for the port handler to call, so it
      // has to outlive the constructor rather than be hoisted out of one.
      const { promise, resolve } = Promise.withResolvers<void>();
      // Settle a resolver this call replaces so its promise never strands.
      settlePendingStop();
      // Bounded wait: if the context suspends mid-playback or the processor
      // dies, the 'stop' message never arrives — resolve anyway so session
      // state can't be stuck in "speaking". The poll catches a suspension
      // quickly; the hard cap covers a silently dead processor and sits
      // just past the worklet's PLAYBACK_BUFFER_SECONDS ring (the longest
      // legitimate drain).
      const settle = (): void => {
        clearInterval(poll);
        clearTimeout(cap);
        // Only clear the slot if it is still THIS wait: a later `done()` may
        // have replaced it, and clearing then would drop the live turn.
        if (pendingStop?.settle === settle) pendingStop = null;
        resolve();
      };
      const poll = setInterval(() => {
        if (ctx.state !== "running") settle();
      }, PLAYBACK_DONE_POLL_MS);
      const cap = setTimeout(settle, PLAYBACK_DONE_MAX_WAIT_MS);
      pendingStop = { turn, settle };
      return promise;
    },

    flush() {
      if (!playNode) return;
      // The interrupted turn is over: settle its pending done() now. The stop
      // the worklet posts for this interrupt carries reason 'interrupt' and is
      // dropped by the port handler above; a DRAIN stop for the same turn that
      // was already in flight is dropped by the turn-id check there.
      settlePendingStop();
      playNode.port.postMessage({ event: "interrupt" });
    },

    async close() {
      if (lifecycle.signal.aborted) return;
      lifecycle.abort();
      // Bounded stop→ack wait, so the tail of speech reaches onMicData
      // before the port is torn down with the context — otherwise the last
      // ~100ms of an utterance is dropped.
      await capture.stop();
      mic.disconnect();
      capture.node.disconnect();
      if (playNode) playNode.disconnect();
      for (const t of stream.getTracks()) t.stop();
      await closeContexts();
    },

    async [Symbol.asyncDispose]() {
      await io.close();
    },
  };
  return io;
}

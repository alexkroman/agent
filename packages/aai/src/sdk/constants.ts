// Copyright 2025 the AAI authors. MIT license.

import type { BuiltinTool } from "./types.ts";

/**
 * Default rate (PCM16, Hz) for audio the user speaks. Equal to
 * {@link DEFAULT_TTS_SAMPLE_RATE} on purpose: 24 kHz is the only rate
 * AssemblyAI's Voice Agent API accepts in either direction
 * (`ASSEMBLYAI_S2S_SAMPLE_RATE`), it is a native output rate of every TTS
 * provider, and every STT provider accepts it. One rate both ways means the
 * default config is already right for S2S instead of being re-pinned.
 *
 * @internal
 */
export const DEFAULT_STT_SAMPLE_RATE = 24_000;
/** Default rate (PCM16, Hz) for audio the agent speaks. @internal */
export const DEFAULT_TTS_SAMPLE_RATE = 24_000;

/** Wall-clock budget (ms) for one tool `execute` call before it is aborted. */
export const TOOL_EXECUTION_TIMEOUT_MS = 30_000;
/** Deadline (ms) for `session.start()` — providers must be open by then. */
export const DEFAULT_SESSION_START_TIMEOUT_MS = 10_000;
/**
 * Default time to wait for a client `tool_result` in host mode before a
 * relayed tool call is rejected. Generous because the client executes the
 * tool out-of-process (e.g. a tau2 harness) and may run slow simulations.
 *
 * @internal
 */
export const DEFAULT_RELAY_TOOL_TIMEOUT_MS = 120_000;
/**
 * Grace period for the host-mode handshake: how long to wait for the first
 * `config` frame carrying the `host` block before rejecting the connection.
 *
 * @internal
 */
export const DEFAULT_HOST_HANDSHAKE_TIMEOUT_MS = 15_000;
/**
 * Default `idleTimeoutMs` (ms of user silence before the session is closed).
 * Re-armed on every inbound audio frame; `0` or a non-finite value disables
 * the timer entirely.
 */
export const DEFAULT_IDLE_TIMEOUT_MS = 300_000;
/**
 * How often the host pings an open session socket.
 *
 * A voice session is silent on the wire in the server→client direction for as
 * long as the user says nothing — no speech means no transcript, no reply, no
 * TTS audio. Measured against a deployed agent behind Fly's proxy, such a
 * session was dropped ~40s in, with no close frame on either side (so nothing
 * in the app logs, and `close_code` unset on the client). Inbound audio did not
 * prevent it: a client streaming continuous silence died on the same schedule
 * as one sending nothing at all, which is what points at the idle *response*
 * direction rather than the connection as a whole.
 *
 * 15s keeps two intervals inside that ~40s window, so a single missed tick is
 * not fatal, and stays well under the 60s idle timeout common to other proxies
 * this may sit behind. Ping frames rather than a protocol message: they cost a
 * couple of bytes, need no client support (every WebSocket implementation
 * auto-replies with a pong), and can't be mistaken for session traffic.
 *
 * @internal
 */
export const SESSION_KEEPALIVE_INTERVAL_MS = 15_000;
/**
 * How long a disconnected session's slot state survives awaiting a resume
 * (`?sessionId=<id>` reconnect) before it is reclaimed. Sized above the client's
 * worst-case automatic-reconnect span (partysocket: exponential from 1s capped
 * at 15s, 10 retries ≈ 105s), so a reconnect that exhausts its backoff still
 * finds the state it left behind.
 *
 * @internal
 */
export const SESSION_RESUME_GRACE_MS = 120_000;
/** Cap on one slot's stored value; `host/session-state-store.ts` says why 1 MiB. @internal */
export const MAX_SESSION_STATE_BYTES = 1_048_576;

/** @internal */
export const FETCH_TIMEOUT_MS = 15_000;

/**
 * Identity the network builtins (`visit_webpage`, `get_page_design`) present
 * when fetching model-controlled URLs — one definition so every builtin shows
 * the same identity in server logs.
 *
 * @internal
 */
export const TOOL_USER_AGENT =
  "Mozilla/5.0 (compatible; VoiceAgent/1.0; +https://github.com/AssemblyAI/aai)";

/**
 * The `Accept` header the HTML-fetching builtins send.
 *
 * @internal
 */
export const HTML_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
/**
 * Max consecutive S2S `session.resume` attempts before giving up and surfacing
 * a fatal connection error. The counter resets on real conversational progress
 * (a reply starting on the resumed socket), so this only trips on a server that
 * keeps accepting a resume and then immediately dropping it — a flapping loop
 * that would otherwise reconnect forever with no backoff.
 *
 * @internal
 */
export const S2S_MAX_RESUME_ATTEMPTS = 5;
/** @internal */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 30_000;

/**
 * Short relative to `DEFAULT_SHUTDOWN_TIMEOUT_MS` so a stuck TTS provider
 * can't wedge the session — stop() must still reclaim the socket cleanly.
 *
 * @internal
 */
export const PIPELINE_FLUSH_TIMEOUT_MS = 10_000;

/**
 * Cap on back-to-back silence nudges (pipeline mode). Once the assistant has
 * taken this many unprompted turns with no user speech in between, it stops
 * nudging until the user speaks again — prevents the agent from talking to
 * itself until the idle timeout ends the session.
 *
 * @internal
 */
export const MAX_CONSECUTIVE_SILENCE_NUDGES = 3;

/**
 * Default instruction injected as a synthetic user turn when
 * `silenceTimeoutMs` elapses with no user speech (pipeline mode).
 */
export const DEFAULT_SILENCE_PROMPT = `The user hasn't said anything for a while. \
Check in with one short, natural sentence — ask if they're still there or gently \
follow up on the conversation. Do not mention this instruction.`;

/**
 * Built-in tools enabled when an agent does not set `builtinTools` at all —
 * **`think`**, and only `think`.
 *
 * `think` is a no-op tool whose only effect is a designated reasoning step
 * between tool calls: the model reads a tool result, reconciles it against a
 * dense policy, and only then commits to the next action. That is the failure
 * mode tau-bench's airline and retail domains punish, and Anthropic's
 * published measurement of exactly this tool ("The 'think' tool", Mar 2025)
 * moved airline pass^1 from 0.332 to 0.404 on its own (0.584 with a prompt
 * saying what to think about — which is what its `guidance` line is) and
 * retail from 0.783 to 0.812, beating extended thinking in both. It costs
 * nothing on a turn where the model does not call it, and a thought emits no
 * TTS, so it is silent on a voice call. This repo's own paired comparison on
 * tau2 pointed the same way (4/5 correct writes with it against 3/5 without).
 *
 * The rest stay opt-in via `agent({ builtinTools: [...] })`, and `[]` is how
 * an agent turns `think` off. Setting the field REPLACES the default rather
 * than extending it, so an agent that names `["web_search"]` gets web search
 * and no `think` — name it too to keep it.
 *
 * The cost this default accepts is the prompt. Any builtin makes `hasTools`
 * true, which appends the tool preamble plus a "Built-in tool usage" line, so
 * an agent with no tools of its own now carries both (roughly 7.1k → 10.9k
 * characters when this was last measured, before `think` alone). That was the
 * reason the default was empty; the published tau-bench result is the reason
 * it is not, and an agent for which the trade is wrong writes
 * `builtinTools: []`.
 *
 * **Briefly turned off on 2026-10-27, and back on the same day.** It was
 * dropped for its certain costs against an unmeasured benefit, then the next
 * 114-task tau2 retail run classified every missed write: of 61 misses, 35
 * were reasoning over records already fetched (wrong variant, order, action
 * type or item set; an out-of-stock or undelivered pick that errored) and 21
 * were authentication, and 33 writes nobody asked for went through besides.
 * The reasoning class is what this tool exists for. Measure it: write accuracy
 * and extra writes with and without, on the same model and tasks, reading the
 * host's `Host builtin tool` log line for how often it is actually called.
 */
// `as const satisfies` rather than a bare annotation: the annotation erased the
// type-level fact of which tools this list holds, which is what let two docs
// (and the scaffold guide shipped to users) go on claiming a four-tool
// "cognitive set" default long after it was removed, with nothing able to
// check them.
export const DEFAULT_BUILTIN_TOOLS = ["think"] as const satisfies readonly BuiltinTool[];

/**
 * Cap (characters) on a tool result's JSON serialization **as the CLIENT sees
 * it** — the `tool.completed` frame, and the per-message `history` content —
 * where a longer result is trimmed and ends with
 * `TOOL_RESULT_TRUNCATION_MARKER`.
 *
 * **It is not applied to the copy the model reads.** `capToolResult` runs on
 * the wire frame only; the provider gets the tool's full string and keeps it in
 * the conversation for the rest of the call. This doc said "as seen by the LLM
 * and the client" for a long time, and the two published docs that repeated it
 * (`ToolDef.execute`, the tools page) turned an unshaped `await res.json()`
 * into advice. Capping the provider's copy too would silently truncate results
 * an author may be relying on, so the framework WARNS instead — once per tool,
 * naming the size (`warnOversizedResult`, `aai-runtime/src/tools/executor.ts`).
 */
export const MAX_TOOL_RESULT_CHARS = 16_000;

/**
 * Appended to a tool result the framework trimmed at
 * `MAX_TOOL_RESULT_CHARS`, so a model reading
 * it can tell the record is incomplete rather than answering from a partial list
 * as though it were the whole one.
 */
export const TOOL_RESULT_TRUNCATION_MARKER = "\n[truncated]";
/**
 * Wire cap on a single transcript event's text (matches the per-message
 * `history` content cap). Bounds what a hostile/buggy server can push into
 * client state per frame; a legitimate turn never approaches it.
 *
 * @internal
 */
export const MAX_TRANSCRIPT_CHARS = 100_000;
/**
 * Wire cap on an error event's message.
 *
 * @internal
 */
export const MAX_ERROR_MESSAGE_CHARS = 10_000;
/** Wire cap on a `custom_event` event name (`ctx.send` → client). */
export const MAX_CLIENT_EVENT_NAME_LENGTH = 256;
/**
 * Wire cap on a `custom_event`'s serialized payload (64 KB) — prevents
 * memory abuse via `ctx.send`. The payload is arbitrary JSON, so any
 * enforcement is imperative (serialize + measure) rather than in the zod
 * schema.
 */
export const MAX_CLIENT_EVENT_PAYLOAD_BYTES = 65_536;
/**
 * Cap on raw wire data echoed into warn/info logs.
 *
 * @internal
 */
export const LOG_PREVIEW_CHARS = 200;
/** @internal */
export const MAX_PAGE_CHARS = 10_000;
/** @internal */
export const MAX_HTML_BYTES = 200_000;
/**
 * `get_page_design`: cap on the returned (stripped) HTML markup.
 *
 * @internal
 */
export const MAX_DESIGN_HTML_CHARS = 30_000;
/**
 * `get_page_design`: cap on each returned CSS source (inline blocks / one stylesheet).
 *
 * @internal
 */
export const MAX_DESIGN_CSS_CHARS = 20_000;
/**
 * `get_page_design`: max linked stylesheets fetched per page.
 *
 * @internal
 */
export const MAX_DESIGN_STYLESHEETS = 5;
/**
 * Cap on a `fetch_json` response body — bounds host memory on a hostile URL.
 *
 * @internal
 */
export const MAX_JSON_BYTES = 1_000_000;
/**
 * Transcript messages a `history.restored` frame carries, and the browser
 * client keeps in its session snapshot (tool-call rows likewise).
 *
 * A DISPLAY and wire bound, and nothing else: it decides neither what a
 * session remembers nor what the model is sent. Both of those are budgeted in
 * TOKENS by the host runtime — the request against the model's context window,
 * the record against memory — because a message count predicts neither.
 *
 * @internal
 */
export const MAX_CLIENT_MESSAGES = 200;
/**
 * The barge-in gates live in `barge-in-constants.ts` — moved when this file
 * reached the source-length cap, and re-exported here so no import moved. See
 * that module for why the two are separate decisions rather than one dial.
 */
export {
  DEFAULT_INTERRUPTION_MIN_DURATION_MS,
  DEFAULT_MIN_BARGE_IN_WORDS,
} from "./barge-in-constants.ts";
// The two phrase lists that sit on top of those gates (`barge-in-phrases.ts`)
// and the two windows deciding when agent audio may LEAVE
// (`speak-gate-constants.ts`) are NOT re-exported here: this file is at the
// 500-line cap, and `internal.ts` — the only subpath that publishes a default
// — reaches those modules directly. Nothing outside the framework reads
// either set.

/**
 * Spoken when the session cannot start at all — a provider failed to open, so
 * there is no conversation to have (pipeline mode).
 *
 * STT and TTS open concurrently and each goes live on its own, so the common
 * case is that TTS connected and STT did not: the agent has a working voice and
 * nothing to listen with. Saying nothing leaves the caller holding a line that
 * sounds connected and never responds — indistinguishable, from their side,
 * from a dead call. One sentence tells them to hang up and try again, which is
 * the only useful thing left to do. Set `startFailurePhrase: ""` to disable.
 */
export const DEFAULT_START_FAILURE_PHRASE = `I am sorry, I am having trouble with \
my connection and cannot hear you. Please hang up and call back.`;

/**
 * Minimum sustained speech before an interim-triggered barge-in aborts the
 * agent's reply (pipeline mode) — measured from the utterance's first partial,
 * LiveKit's `min_interruption_duration` analog. A companion to
 * `DEFAULT_MIN_BARGE_IN_WORDS`: that one asks "is this enough words to be
 * an interruption", this one asks "has it lasted long enough to be speech at
 * all". Committed turns (STT finals) are never gated, so nothing the caller
 * actually said is lost — a gated barge-in only means the agent finishes its
 * sentence first.
 *
 * Non-zero by default because the alternative is worse than the latency: room
 * noise and the tail of the agent's own audio both produce short interim
 * transcripts, and every one of them used to abandon a reply mid-word. Callers
 * heard the agent give up on its own sentences.
 */

/**
 * Spoken when a pipeline turn's LLM stream fails, so a provider outage is a
 * recoverable moment in the conversation instead of a dead line.
 *
 * Without it the caller hears nothing at all: a failed turn produces no text,
 * so nothing reaches TTS, and the only trace is a `llm` session error the
 * browser surfaces silently. Observed against the AssemblyAI LLM Gateway
 * returning 429 and 500 — three SDK retry attempts, then a turn that simply
 * never speaks.
 *
 * Asks the user to repeat rather than just apologizing: the session is still
 * live and the next turn usually succeeds, so the useful thing is to hand the
 * conversation back. `""` disables it.
 */
export const DEFAULT_ERROR_PHRASE = "Sorry, I had a problem just then. Could you say that again?";

/** @internal */
export const MAX_WS_PAYLOAD_BYTES: number = 1 * 1024 * 1024;
/** @internal */
export const MAX_MESSAGE_BUFFER_SIZE = 100;

// Client-audio budgets (mic capture, playback jitter buffer/concealment,
// pacing lead, client send backpressure) live in their own module; re-exported
// here so `@alexkroman1/aai` stays the one import path for constants.
export {
  CAPTURE_STOP_ACK_TIMEOUT_MS,
  CLIENT_AUDIO_LEAD_MS,
  MAX_PLAYBACK_BUFFERED_MS,
  MIC_BUFFER_SECONDS,
  MIC_SEND_MAX_BUFFERED_BYTES,
  MIC_SILENCE_PROBE_MS,
  PACER_BURST_MS,
  PLAYBACK_BUFFER_SECONDS,
  PLAYBACK_CONCEAL_FADE_MS,
  PLAYBACK_CONCEAL_FLOOR,
  PLAYBACK_DONE_MAX_WAIT_MS,
  PLAYBACK_DONE_POLL_MS,
  PLAYBACK_FILL_MS,
  PLAYBACK_PROGRESS_INTERVAL_MS,
} from "./client-audio-constants.ts";
export {
  DEFAULT_MAX_TURN_SILENCE_MS,
  DEFAULT_MIN_TURN_SILENCE_MS,
} from "./endpointing-constants.ts";
// Pipeline/provider tuning (dead-air cover phrases, false-interruption
// recovery, TTS batching, STT framing, provider connect budgets) lives in its
// own module for file-length reasons; re-exported here so `@alexkroman1/aai`
// stays the one import path for constants.
export {
  DEAD_AIR_COVER_MAX_MS,
  DEAD_AIR_COVER_PHRASES,
  DEAD_AIR_OPENING_PHRASE,
  DEFAULT_DEAD_AIR_COVER_MS,
  DEFAULT_FALSE_INTERRUPTION_PROMPT,
  DEFAULT_SPEECH_IDLE_TIMEOUT_MS,
  DEFAULT_VOICE_FOCUS,
  DEFAULT_VOICE_FOCUS_THRESHOLD,
  MAX_CONSECUTIVE_FALSE_INTERRUPTION_RESUMES,
  MAX_PREEMPTIVE_SPECULATIONS_PER_UTTERANCE,
  PREEMPTIVE_QUIET_MS,
  STT_CONNECT_MAX_RETRIES,
  STT_CONNECT_RETRY_DELAY_MS,
  STT_CONNECT_TIMEOUT_MS,
  STT_FRAME_FLOOR_MS,
  STT_FRAME_MAX_MS,
  STT_FRAME_TARGET_MS,
  TAIL_RESUME_MIN_UNHEARD_MS,
  TTS_CANCEL_ACK_TIMEOUT_MS,
  TTS_KEEPALIVE_INTERVAL_MS,
  TTS_RECONNECT_TIMEOUT_MS,
} from "./pipeline-tuning-constants.ts";
export { HEARD_AUDIO_LAG_MS, PIPELINE_PLAYBACK_GRACE_MS } from "./playback-timing-constants.ts";
// The Voice Agent API's one sample rate, split off for the same file-length reason
// and re-exported for the same import-path one.
export { ASSEMBLYAI_S2S_SAMPLE_RATE } from "./s2s-constants.ts";
export {
  STEP_FETCH_CONNECTIONS,
  STEP_FETCH_INACTIVITY_MS,
  STEP_FETCH_KEEP_ALIVE_MS,
  STEP_FETCH_PIPELINING,
} from "./step-fetch-constants.ts";
// LLM tool-loop defaults (step budget + tool choice) — own module for
// file-length reasons; re-exported so `@alexkroman1/aai` stays the one import
// path for constants.
export { DEFAULT_MAX_STEPS, DEFAULT_TOOL_CHOICE } from "./tool-loop-constants.ts";
// Workflow-upload budgets, split off for the same file-length reason and
// re-exported for the same import-path one.
export {
  MAX_UPLOAD_BYTES_ENV,
  MAX_WORKFLOW_UPLOAD_BYTES,
  UPLOAD_CHUNK_BYTES,
  UPLOAD_CLAIM_BATCH,
  UPLOAD_ID_PREFIX,
  UPLOAD_PART_ATTEMPTS,
  UPLOAD_PART_BYTES,
  UPLOAD_PART_CONCURRENCY,
  UPLOAD_RESUME_ATTEMPTS,
  UPLOAD_RESUME_BASE_MS,
  UPLOAD_RESUME_MAX_MS,
  UPLOAD_RETRY_BASE_MS,
  UPLOAD_RETRY_MAX_MS,
  UPLOAD_TOKEN_RE,
} from "./upload-constants.ts";

/**
 * Highest server-declarable audio sample rate (Hz). Bounds the `config`
 * message schema — the declared rates size client-side allocations, so they
 * must not be an unbounded lever.
 *
 * @internal
 */
export const MAX_AUDIO_SAMPLE_RATE = 192_000;

/**
 * Cap on unsent bytes buffered in a client session WebSocket before the
 * client is treated as stalled and the connection is closed. TTS synthesis
 * outruns real-time playback, so a slow or wedged client link would otherwise
 * accumulate unbounded audio in the socket buffer (and flush stale speech
 * long after barge-in). 4 MiB ≈ 87 s of 24 kHz PCM16 — a voice client that
 * far behind is unrecoverable; closing lets it reconnect/resume cleanly.
 *
 * @internal
 */
export const MAX_CLIENT_WS_BUFFERED_BYTES: number = 4 * 1024 * 1024;

/**
 * Cap on unsent bytes buffered in a provider-facing WebSocket (S2S, OpenAI
 * Realtime, streaming STT) before outbound audio frames are dropped. Mic
 * audio is real-time paced, so a stalled provider link would otherwise
 * accumulate memory without bound — the queue can never drain faster than
 * speech arrives. Unlike the client-side guard above (which closes, since
 * TTS can re-synthesize on reconnect), live speech delivered late is
 * worthless, so frames past the cap are dropped and sending resumes once
 * the buffer drains. 1 MiB ≈ 8–24 s of 16–48 kHz base64/binary PCM16.
 * Non-audio control messages (tool results, session updates) are never
 * gated. See `host/_audio-gate.ts`.
 *
 * @internal
 */
export const MAX_PROVIDER_WS_BUFFERED_BYTES: number = 1024 * 1024;

/**
 * Default streaming STT `prompt` — deliberately empty: transcription is
 * unbiased in BOTH session modes unless an agent sets `sttPrompt` (the
 * pipeline sends it as `prompt`, S2S as `input.transcription_prompt`).
 *
 * Worth knowing what an agent gives up by leaving it empty. Spoken identifiers
 * are the pipeline's quietest transcription failure: a caller spelling out a
 * confirmation code lands in an *interim* turn, and the formatted final turn
 * can revise those characters away entirely, so the code reaches the LLM
 * missing rather than misheard. The model still has a required tool argument to
 * fill, so it substitutes something plausible — in the worst case the example
 * value from the tool's own schema — and the turn fails with no error anywhere.
 * (Reproduced against FDB-v3: a spelled order ID was dropped from every final
 * turn, and the agent called the tool with the schema's example value.)
 *
 * A prompt only helps when it is specific to the agent's own vocabulary, and
 * showing the spelled→joined form is what makes it stick, e.g.
 * `"Callers read order IDs out character by character: 'K L 4 7 2' is KL472.
 * Never omit a spoken identifier."` A generic version of the same instruction
 * measured no better than none, which is why there is no default here — and
 * why an unrelated prompt is worse than empty: it biases the transcript
 * toward vocabulary the caller never used.
 *
 * **A generic spelled-identifier default was shipped and reverted**, which is
 * the measurement worth keeping: it took an FDB-v3 5-scenario slice from 40% to
 * 80% strict pass, and that win does not transfer to a line whose callers never
 * spell anything, where the same prose steers the transcript toward
 * alphanumeric codes that were never said. Biasing is the agent author's call
 * because only they know the vocabulary; a host-side default can only guess.
 */
export const DEFAULT_STT_PROMPT = "";

/** @internal */
export const WS_OPEN = 1;

/**
 * RFC 6455 Normal Closure — sent on every intentional close. `close()` with no
 * code sends a statusless frame that both ends report as 1005 "No Status
 * Received", making a deliberate teardown look like the peer dropping us.
 *
 * @internal
 */
export const WS_NORMAL_CLOSURE = 1000;

/**
 * The agent UI's Content-Security-Policy.
 *
 * Re-exported so the import path is unchanged; it lives in its own module
 * because it is an HTTP header policy rather than a magic number, and because
 * the argument its `media-src` needs is longer than the header.
 */
export { AGENT_CSP } from "./agent-csp.ts";

/**
 * The agent-env variable the AssemblyAI key lives in — what every AssemblyAI
 * stage descriptor's `envVar` names, what `stepGenerate`/`stepSpeak`/
 * `stepTranscribe*` read by default, what `workflowApp()` requires by default
 * (`WORKFLOW_APP_REQUIRED_ENV`) and what the test installers seed.
 */
export const ASSEMBLYAI_API_KEY_ENV: string = "ASSEMBLYAI_API_KEY";

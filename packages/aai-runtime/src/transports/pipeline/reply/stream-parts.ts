// Copyright 2026 the AAI authors. MIT license.
// Interpretation of the Vercel AI SDK `streamText` `fullStream` parts — text
// deltas, tool calls/results, errors — fanned out to the transcript, TTS, and
// observability sinks, plus the dead-air cover that keeps a caller from
// hearing silence while a tool chain runs.
//
// Split out of `../output/tts.ts`, which owns the turn-level plumbing
// (streamText invocation, TTS coalescing and flush, audio conversion).

import {
  DEFAULT_DEAD_AIR_COVER_MS,
  serializeToolFailure,
  type ToolCompletedBody,
  toolCompletedBody,
} from "@alexkroman1/aai/host-internal";
import { toArgsRecord } from "@alexkroman1/aai/internal";
import { errorMessage, omitUndefined } from "@alexkroman1/aai/utils";
import { APICallError, RetryError } from "ai";
import type { Logger } from "../../../logger.ts";
import type { EmitError, SendTtsText } from "../../types.ts";
import { INTERRUPTED_TOOL_CALL_RESULT } from "../history/index.ts";
import { createDeadAirCover, openingCoverMs } from "./dead-air.ts";
import { type InReplyLineFlags, speakInReply } from "./lines.ts";

/** The completion of a call a turn ended without answering, the turn not cut. */
const UNANSWERED_CALL_FAILURE = serializeToolFailure("The reply ended before this call returned.");

/** Dead-air filler's flags — see `lines.ts`'s table. */
const FILLER: InReplyLineFlags = { record: false, interruptible: true };

/** A single `fullStream` part from `streamText`. */
export type StreamPart = {
  readonly type: string;
  readonly text?: string;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly error?: unknown;
  /** On `tool-call`: the AI SDK cannot run this call (unknown tool, bad input). */
  readonly invalid?: boolean;
  /** On `finish-step`: why the step ended — read by the turn trace. */
  readonly finishReason?: string;
  readonly rawFinishReason?: string;
};

/** Dependencies the stream-part handler needs from the owning transport. */
type StreamPartHandlerDeps = {
  /** Receives each assistant text delta (accumulated into the transcript). */
  onDelta: (delta: string) => void;
  /** Forwards text to the active TTS session (no-op if none), carrying `record`. */
  sendTtsText: SendTtsText;
  /**
   * A speech segment ended — see {@link TtsTextCoalescer.boundary}. Omitted when
   * `sendTtsText` does no batching, in which case there is nothing to release.
   */
  onTtsBoundary?: (() => void) | undefined;
  /** Observability-only tool-call notification. */
  onToolCall: (callId: string, name: string, args: Record<string, unknown>) => void;
  /**
   * A call ENDED — exactly once per `onToolCall` with an id, whatever became of
   * it (see the `tool-error` case and `settleUnanswered`). The body is the
   * finished `tool.completed`: capped, named and classified.
   */
  onToolCallDone?: ((done: ToolCompletedBody) => void) | undefined;
  /** Report an LLM-stream error. */
  emitError: EmitError;
  /**
   * How long the turn may send nothing to TTS before filler is spoken —
   * The opening gap gets its own phrase and later ones cycle — see
   * {@link createDeadAirCover}. Defaults to
   * {@link DEFAULT_DEAD_AIR_COVER_MS}; `0` disables the cover outright.
   */
  deadAirCoverMs?: number | undefined;
  /**
   * Epoch ms the caller stopped talking, when this turn answers a fresh
   * commit and the STT timed it — anchors the OPENING filler on the caller's
   * wait rather than on the commit (`openingCoverMs` in `dead-air.ts`).
   */
  callerStoppedAt?: number | undefined;
  /**
   * The owning turn's abort signal. The dead-air cover is a real timer, and a
   * barge-in can abort the turn while a tool execution has the `fullStream`
   * read parked — deferring `dispose()` for seconds. The signal lets the
   * armed timer die with the turn instead of speaking filler into the
   * post-cancel silence (and polluting the interrupted-turn transcript).
   */
  signal?: AbortSignal | undefined;
  /**
   * Is the caller speaking right now? Filler is silence-cover, so playing it
   * over a live utterance is worse than the silence it exists to hide: the
   * caller hears the agent talk across them, and (measured on EVA's
   * turn-taking metric) it registers as an agent interruption — 1.5s of
   * simultaneous speech on one turn, scored 0.13 out of 1.
   *
   * This is the case `interruptionMinDurationMs` deliberately leaves open: a
   * continuation too short to count as a barge-in does not cancel the reply, so
   * without this check the filler talks over it. Omitted by callers with no
   * speech tracking, which keeps the filler unconditional as before.
   */
  callerSpeaking?: (() => boolean) | undefined;
  /**
   * The dead-air cover gave up on this turn — see `DeadAirCoverDeps.giveUp`.
   * The stream's owner ends the turn as failed.
   */
  onDeadAirGiveUp?: (() => void) | undefined;
  /**
   * Is a tool call speaking for itself right now? (`ToolDef.messages`, see
   * `../../../tools/messages-runner.ts`.)
   *
   * Vapi disables its idle messages during a tool call for this reason and it
   * transfers exactly: a tool declaring a 3s delay rung and a session on the
   * default cover window would otherwise produce two sentences about one
   * silence, the second of them generic. The gap is covered — by a line the
   * AUTHOR wrote, which is strictly better than this module's — so the cover
   * re-arms instead, the same way it does for a caller who is talking.
   *
   * True only while a call with a START or a DELAYED line is in flight. A tool
   * that declares only `complete`/`failed` is as silent as any other during
   * its execution and still gets the generic cover.
   */
  toolCovering?: (() => boolean) | undefined;
  log: Logger;
  sid: string;
};

/** Max `responseBody` characters kept in a log line — providers pad error JSON. */
const MAX_LOGGED_RESPONSE_BODY = 300;

/**
 * Compact HTTP diagnostics for a failed LLM call, for the one log line the
 * failure gets (see {@link createStreamPartHandler}'s `error` case).
 *
 * An `APICallError`'s `message` alone is the bare HTTP status text
 * ("Internal Server Error"), which cannot be acted on: whether a provider
 * outage is worth reporting upstream turns on the status code and the
 * provider's own request id, and which endpoint was even called turns on the
 * URL. Retries wrap the last attempt in a `RetryError`, whose message
 * ("Failed after 3 attempts…") hides all of it one level down.
 *
 * Returns `{}` for anything that is not an HTTP failure — a tool error, an
 * abort, a malformed-response error — so the caller can spread it
 * unconditionally.
 */
export function llmErrorDetails(error: unknown): Record<string, unknown> {
  const call = RetryError.isInstance(error) ? error.lastError : error;
  if (!APICallError.isInstance(call)) return {};
  return {
    statusCode: call.statusCode,
    url: call.url,
    ...omitUndefined({
      requestId: call.responseHeaders?.["x-request-id"],
      responseBody: call.responseBody?.slice(0, MAX_LOGGED_RESPONSE_BODY),
    }),
  };
}

/**
 * The one sentence a failed LLM call reaches the CALLER as — `error.reported`'s
 * `message`, which a browser client renders verbatim.
 *
 * The sibling of {@link llmErrorDetails}, and split from it along the line
 * between a log line and a banner: that one returns fields for an operator
 * reading a log, this one a sentence for whoever is looking at the screen. Both
 * unwrap a `RetryError` the same way, so the two never disagree about which
 * attempt they are describing.
 *
 * Two things it adds to {@link errorMessage}, which already refuses to answer
 * with an empty string and already names the status and the host:
 *
 * - **A rejected credential says so.** `401`/`403` is the single most likely
 *   first-run failure — a key that is wrong, expired, or never set — and it is
 *   the one that explains itself least: the provider's own body says "Invalid
 *   API key" without saying whose, and the status is a number. Naming the act
 *   ("rejected the API key") is what turns the banner into an instruction.
 * - **The provider is named by the HOST that answered** (via `errorMessage`),
 *   which is as specific as this layer can be honest about: the credential's
 *   ENV VAR name is known only at provider-resolution time
 *   (`providers/_llm-registry.ts`), and the transport is handed a built
 *   `LanguageModel`, not the descriptor it came from.
 *
 * One more rule belongs with it, and it is the reason a caller still saw
 * nothing useful after `errorMessage` stopped answering blank: **a refused call
 * is reported ONCE.** It arrives twice — as the `error` part handled below, and
 * then as a throw, because the AI SDK's `steps` promise rejects with "No output
 * generated. Check the stream for errors." once the stream ends having produced
 * none. The second names no cause, and arriving last it is the sentence a
 * client's banner is LEFT showing. `consumeLlmStream` therefore reports from its
 * catch only when nothing reported from the stream ({@link StreamPartHandler.errored}).
 * Verified against a live 401 through the real gateway client: both frames
 * arrive, in that order.
 *
 * @internal
 */
export function llmErrorSentence(error: unknown): string {
  const call = (RetryError.isInstance(error) ? error.lastError : error) ?? error;
  const described = errorMessage(call);
  if (!APICallError.isInstance(call)) return described;
  if (call.statusCode === 401 || call.statusCode === 403) {
    return `The LLM provider rejected this agent's API key: ${described}. Check the API key in the agent's environment.`;
  }
  return gatewayRefusalSentence(call.responseBody) ?? described;
}

/**
 * The two 400s the AssemblyAI LLM Gateway answers a FIRST project with, each
 * turned into the edit that fixes it — or `undefined` for any other body.
 *
 * Both are the gateway's own sentences, matched on the response body because
 * the status (400, "invalid request body") is shared with every malformed
 * request. Each was hit by a new author who could not tell from the banner
 * what to change, or where:
 *
 * - **"does not have access to this LLM Gateway model"** — the LLM Gateway is
 *   not covered by AssemblyAI's free credits, so a key on an account with no
 *   payment method is refused for the default model. The answer is billing, or
 *   the `llm` field; naming `agent.ts` matters because a template's `agent()`
 *   call usually omits `llm`, so there is no line to find.
 * - **"does not support tools"** / **"does not support tool_choice"** — the
 *   model has no tool calling (`tools: false` in the gateway catalog), and this
 *   agent has tools. A tool-free agent never sees it: the request omits the
 *   key (`startLlmStream`).
 */
function gatewayRefusalSentence(body: string | undefined): string | undefined {
  if (body === undefined) return undefined;
  if (/does not have access to this LLM Gateway model/i.test(body)) {
    return 'Your AssemblyAI account cannot use this LLM Gateway model. The LLM Gateway is not part of the free credits: add a payment method at https://www.assemblyai.com/dashboard (Settings → Billing), or set `llm: "<model id>"` in agent.ts to a model your account can use.';
  }
  const noTools = /model (\S+) does not support tool/i.exec(body);
  if (noTools !== null) {
    return `The LLM model ${noTools[1]} cannot call tools, and this agent has tools. Set \`llm: "<model id>"\` in agent.ts to a model that supports tool calling.`;
  }
  return undefined;
}

/** Stateful per-turn stream-part handler — see {@link createStreamPartHandler}. */
export type StreamPartHandler = {
  /** Interpret one `fullStream` part. */
  handle(part: StreamPart): void;
  /** Release turn-scoped resources (timers). Idempotent; call when the turn ends. */
  dispose(): void;
  /**
   * An `error` part arrived during this turn.
   *
   * A provider failure reaches the host two different ways: as this stream part
   * (logged "LLM stream error") and, when it leaves the turn with no output, as
   * a thrown `No output generated`. A gateway 500 produces both. The caller
   * speaks a recovery phrase on either, so it needs the part-level signal too —
   * the stream can otherwise end "successfully" having emitted nothing but an
   * error.
   */
  errored(): boolean;
  /**
   * Speak one code-initiated line inside this reply — `speakInReply`
   * (`lines.ts`), through this handler's separator and transcript.
   * The dead-air cover and a tool's declared messages are its two callers.
   */
  speak(text: string, line: InReplyLineFlags): void;
};

/** `out`, with one space in front when a segment boundary needs it. */
function separated(out: string, boundary: boolean, lastChar: string): string {
  if (!boundary || lastChar === "" || /\s/.test(lastChar) || /^\s/.test(out)) return out;
  return ` ${out}`;
}

/**
 * Stateful per-turn handler for `streamText` `fullStream` parts.
 *
 * Tracks text-segment boundaries so that consecutive segments — which the
 * Vercel SDK emits across tool-call hops as `text-end` followed later by a
 * fresh `text-start` — don't fuse into "...up.Got it" when concatenated for
 * the transcript or streamed to TTS. When a boundary is crossed and neither
 * side carries whitespace, a single space is injected into both streams.
 */
export function createStreamPartHandler(deps: StreamPartHandlerDeps): StreamPartHandler {
  const { onDelta, sendTtsText, onToolCall, onToolCallDone, emitError, signal, log, sid } = deps;
  const coverMs = deps.deadAirCoverMs ?? DEFAULT_DEAD_AIR_COVER_MS;
  const callerSpeaking = deps.callerSpeaking ?? ((): boolean => false);
  const toolCovering = deps.toolCovering ?? ((): boolean => false);
  const ttsBoundary = deps.onTtsBoundary ?? ((): void => undefined);
  let pendingSeparator = false;
  let lastChar = "";
  // The same pair for the recorded transcript (`onDelta`) — see `emitText`.
  let recordSeparator = false;
  let lastRecordedChar = "";
  const separate = (): void => {
    pendingSeparator = true;
    recordSeparator = true;
  };
  // Has the model spoken any text this turn? Set by the first `text-delta`,
  // and what decides which filler fits the next gap (see the timer body).
  let spokeText = false;
  // An `error` part arrived — see StreamPartHandler.errored.
  let errored = false;
  // Calls announced and not yet answered, id → name. This is what makes the
  // completion exactly-once: an answered call leaves, and `settleUnanswered`
  // answers whatever is left when the turn is cut or ends.
  const unanswered = new Map<string, string>();
  // The calls the AI SDK flagged `invalid` on their `tool-call` part, so their
  // `tool-error` reads as a malformed call rather than a failed one.
  const invalidCalls = new Set<string>();

  /**
   * Send text to the caller.
   *
   * `record: false` marks filler — the opening phrase and the dead-air cover
   * cycle. Those are timing artifacts, not dialogue: they exist so a tool chain
   * doesn't sound like a dropped call. They still go to TTS (the caller hears
   * them) and to the interim transcript built from what reaches TTS (the caption
   * matches the audio), but they are kept out of `onDelta`, which accumulates the
   * turn's text for the conversation history, `ctx.messages` and session resume.
   *
   * Recording them cost twice: context spent restating "Still working on that.
   * Just a moment longer." across every later turn, and a model shown its own
   * filler as an example of what its turns look like.
   *
   * The flag is load-bearing in a SECOND place now: it rides through to the TTS
   * send, where the heard cursor uses it to decide which characters of what the
   * caller heard may be truncated into history (`../heard/tracker.ts`). Filler is
   * audible — so it moves the heard POSITION — and still never recorded.
   */
  function emitText(delta: string, record = true): void {
    if (delta.length === 0) return;
    const out = separated(delta, pendingSeparator, lastChar);
    pendingSeparator = false;
    lastChar = out.slice(-1);
    // The TRANSCRIPT is separated against its own last character: filler is
    // heard and never recorded, so a recorded segment after it must not open
    // with the space that separated it from the filler, and the filler itself
    // is a boundary between the two recorded segments it sits between.
    if (record) {
      const recorded = separated(delta, recordSeparator, lastRecordedChar);
      recordSeparator = false;
      lastRecordedChar = recorded.slice(-1);
      onDelta(recorded);
    } else recordSeparator = true;
    sendTtsText(out, { record });
  }

  // Armed at CONSTRUCTION, which is what covers the turn's OPENING gap — the
  // window between the committed user turn and the model's first stream part.
  // `createDeadAirCover` owns the timer, the backoff, the phrase cycle, and the
  // two log lines that say what it did.
  const cover = createDeadAirCover({
    coverMs,
    // Only when anchored: an anchored opening is also a floor under the tool
    // window, and the fixed fallback must not become one.
    openingMs:
      deps.callerStoppedAt === undefined
        ? undefined
        : openingCoverMs(coverMs, deps.callerStoppedAt, Date.now()),
    signal,
    callerSpeaking,
    toolCovering,
    spokeText: () => spokeText,
    // A filler is audible and never recorded: `speak` below, with the flags
    // `lines.ts`'s table gives it.
    speak: (phrase) => speak(phrase, FILLER),
    giveUp: deps.onDeadAirGiveUp,
    log,
    sid,
  });

  /** Report one call's end, once: a call already answered is ignored. */
  function complete(callId: string, result: string, outcome?: ToolCompletedBody["outcome"]): void {
    const toolName = unanswered.get(callId);
    if (toolName === undefined) return;
    unanswered.delete(callId);
    onToolCallDone?.(toolCompletedBody({ toolCallId: callId, toolName, result, outcome }));
  }

  /**
   * Answer every call the stream will no longer answer. On a CUT (the turn's
   * signal: a barge-in, a cancel, a reset) it runs from the abort listener,
   * synchronously, so the completions precede the `reply.cancelled` or
   * `session.reset` the cut is reported with — the drain stops reading parts
   * on abort, so nothing else would answer them — and carries the result the
   * pipeline's history records for a call cut before it answered. On any
   * other end (a fatal tool, a failed request, a step that stopped before
   * executing its calls) it runs from `dispose`, as a failure.
   */
  function settleUnanswered(outcome: "cancelled" | "failed"): void {
    const result = outcome === "cancelled" ? INTERRUPTED_TOOL_CALL_RESULT : UNANSWERED_CALL_FAILURE;
    for (const callId of [...unanswered.keys()]) complete(callId, result, outcome);
  }
  const onCut = (): void => settleUnanswered("cancelled");
  signal?.addEventListener("abort", onCut, { once: true });

  function dispose(): void {
    cover.dispose();
    signal?.removeEventListener("abort", onCut);
    settleUnanswered(signal?.aborted === true ? "cancelled" : "failed");
  }

  function speak(text: string, line: InReplyLineFlags): void {
    speakInReply(
      {
        emit: emitText,
        boundary: ttsBoundary,
        separate,
      },
      text,
      line,
    );
  }

  function emitToolResult(part: StreamPart): void {
    // Inline execution finished — surface completion so the client UI can
    // flip the tool-call from "pending" to "done". The body builder classifies
    // the string whole, then caps it to the wire schema's limit.
    const callId = part.toolCallId ?? "";
    if (!callId) return;
    const raw =
      (part as { output?: unknown; result?: unknown }).output ??
      (part as { result?: unknown }).result ??
      "";
    complete(callId, typeof raw === "string" ? raw : JSON.stringify(raw));
  }

  function emitToolCall(part: StreamPart): void {
    // Observability only — actual execution happens inline via toVercelTools.
    // An invalid tool call carries raw-string input; coerce it so the
    // `tool_call` frame stays schema-valid (a non-record args drops it).
    const callId = part.toolCallId ?? "";
    if (callId) {
      unanswered.set(callId, part.toolName ?? "");
      if (part.invalid === true) invalidCalls.add(callId);
    }
    onToolCall(callId, part.toolName ?? "", toArgsRecord(part.input));
  }

  function emitToolError(part: StreamPart): void {
    // What an INVALID call (unknown tool, unparseable input) and a thrown
    // `execute` both become. The model gets it as an error result in the
    // step's messages; this line is the only place an operator sees WHY.
    log.warn("Tool call failed", {
      sid,
      toolCallId: part.toolCallId,
      toolName: part.toolName,
      error: errorMessage(part.error),
    });
    // And it is the call's completion: such a call gets no `tool-result`, so
    // without this its `tool.called` was never answered. The result is the
    // error the model was handed.
    const callId = part.toolCallId;
    if (!callId) return;
    complete(callId, errorMessage(part.error), invalidCalls.has(callId) ? "invalid" : "failed");
  }

  function handle(part: StreamPart): void {
    switch (part.type) {
      case "text-delta": {
        const t = part.text ?? "";
        if (t.length > 0) {
          spokeText = true;
          // The model is speaking again — whatever gap was open just closed.
          cover.clear();
        }
        emitText(t);
        return;
      }
      case "text-end":
        separate();
        // This segment is finished, so nothing more will arrive to batch with
        // what is buffered — release it now rather than across the gap that
        // usually follows (a tool call).
        ttsBoundary();
        return;
      case "tool-call": {
        // A tool call speaks NO filler of its own. It used to: an immediate
        // hold phrase on the structural bet that a turn opening with a tool
        // call means silence is coming. That bet is paid on every such turn
        // however fast the tool returns, and the case it covers is a strict
        // subset of "nothing audible for `coverMs`" — which the window armed at
        // construction already covers, and covers better. All this branch does
        // now is re-open that window across the execution.
        //
        // Belt-and-braces for a tool call not preceded by `text-end`: the
        // execution window must never start with speech still buffered.
        ttsBoundary();
        // The execution window is open: from here until the model speaks
        // again, nothing reaches TTS on its own. The re-arm rules — the short
        // window, and a deadline a tool call may only pull IN — are
        // `DeadAirCover.onToolCall`'s.
        cover.onToolCall();
        emitToolCall(part);
        return;
      }
      case "tool-result":
        cover.onToolResult();
        emitToolResult(part);
        return;
      case "tool-error":
        // A failed call is over too — the cover's in-flight count needs it.
        cover.onToolResult();
        emitToolError(part);
        return;
      case "error": {
        errored = true;
        const msg = llmErrorSentence(part.error);
        log.error("LLM stream error", { message: msg, sid, ...llmErrorDetails(part.error) });
        // NON-fatal: `errored` above ends this TURN (the outcome speaks
        // `errorPhrase`), and the session keeps taking turns after it.
        emitError("llm", msg, { fatal: false });
        return;
      }
      default:
        return;
    }
  }

  return { handle, dispose, errored: () => errored, speak };
}

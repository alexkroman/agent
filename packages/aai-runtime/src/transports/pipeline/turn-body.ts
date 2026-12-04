// Copyright 2026 the AAI authors. MIT license.
// The body of an ordinary pipeline turn: push the user message, consume the
// LLM stream, and hand the result to one of the three outcomes.
//
// Split out of `transport.ts`, which keeps the session-lifetime
// scaffolding (providers, turn machine, reply scaffold, lifecycle). Every
// collaborator here is already built by the time this is constructed, so this
// module composes them and owns no state of its own — the one place where "what
// a turn DOES" reads end to end.

import type { ModelMessage } from "ai";
import type { FatalToolLatch } from "../../tools/index.ts";
import type { UsageMeter } from "../../usage-meter.ts";
import type { EmitError, SendTtsText } from "../types.ts";
import type { HeardTracker } from "./heard/index.ts";
import {
  type ExecutedCallLedger,
  type ExecutedToolCall,
  interruptedStepMessages,
  type PersistedReply,
  type PipelineHistory,
} from "./history/index.ts";
import type { TurnLlmRunner } from "./llm/index.ts";
import type { SpeechGate, TurnGuardrails } from "./output/index.ts";
import type { SpeculationController } from "./speech/index.ts";
import type { TurnGate, TurnMetrics } from "./turn/index.ts";
import type { TurnOutcome } from "./turn-outcome.ts";

/**
 * How one turn ended, as `ServerSession.announce`'s `onOutcome` reports it:
 * `"told"` (the reply was spoken and played out), `"interrupted"` (the turn
 * was cut — a barge-in, an interrupt, the session ending) or `"failed"` (the
 * model call failed, or the turn ended with nothing said).
 */
export type TurnVerdict = "told" | "interrupted" | "failed";

/** Run one ordinary (non-greeting) turn for `userText`, resolving how it ended. */
export type TurnBody = (
  userText: string,
  kind?: {
    synthetic?: boolean;
    /**
     * Appended to the MODEL's copy of the user message only — the conversation
     * record and the client transcript stay what the caller said. Set for a
     * turn whose utterance cut a reply (`buildCutNote` in `heard/recovery.ts`).
     */
    note?: string;
    /**
     * The committed utterances whose STT marks this turn claims, when they are
     * not just `userText` — a turn answering several queued utterances at once
     * claims EACH, in order, so the newest one's timing is the one reported
     * and no duplicate's mark is left behind (`../turn/caller-queue.ts`).
     */
    claims?: readonly string[];
  },
) => Promise<TurnVerdict>;

/** Compose the turn body from the transport's already-built collaborators. */
export function createTurnBody(deps: {
  gate: TurnGate;
  history: PipelineHistory;
  heard: HeardTracker;
  outcome: TurnOutcome;
  consumeLlmStream: TurnLlmRunner;
  speculation: SpeculationController;
  /** The transport's reply scaffold — mints the reply id, signal and drain. */
  runReply: (
    idPrefix: string,
    body: (signal: AbortSignal) => Promise<boolean /* spoke */>,
  ) => Promise<void>;
  /** This session's guardrails — `NO_GUARDRAILS` for almost every agent. */
  guardrails: TurnGuardrails;
  /** The holdable funnel, so a blocked reply can be dropped unspoken. */
  speech: SpeechGate;
  /** Reset per turn; read by the LLM runner. See `../../tools/error-policy.ts`. */
  fatalTool: FatalToolLatch;
  /** The session's token meter, when the host built one. */
  usage?: UsageMeter | undefined;
  /** The gated send — how a refusal or a replacement reaches the caller. */
  sendTtsText: SendTtsText;
  /** Report a turn-level error (never fatal — a failing turn is not a failing session). */
  emitError: EmitError;
  /** Per-reply marks — the turn claims the committed utterance it answers. */
  metrics?: TurnMetrics | undefined;
  /**
   * Register a reply committed WHOLE, so a cut while its audio is still
   * playing takes back what the caller never heard — `createHeardHistory`.
   */
  trackPersisted: (reply: PersistedReply, historyEpoch: number) => void;
  /**
   * What the session's tools report each call into, so a barge-in can keep the
   * calls its unfinished step already RAN — `history/executed-calls.ts`.
   */
  executedCalls: ExecutedCallLedger;
}): TurnBody {
  const {
    gate,
    history,
    heard,
    outcome,
    consumeLlmStream,
    speculation,
    runReply,
    guardrails,
    speech,
    fatalTool,
    usage,
    sendTtsText,
    emitError,
    trackPersisted,
    executedCalls,
  } = deps;

  /**
   * Say one sentence the MODEL did not produce, and record it as the agent's
   * turn: a guardrail's refusal, or its replacement for a blocked reply.
   *
   * Recorded rather than merely spoken, unlike the two recovery phrases: those
   * are the framework apologizing for itself, where this is the agent's actual
   * answer for this turn. A caller who asks the same thing again should be
   * talking to an agent that remembers refusing.
   */
  function speakInstead(text: string, historyEpoch: number): void {
    sendTtsText(text);
    const llm = history.pushLlm({ role: "assistant", content: text });
    trackPersisted({ text, llm, conversation: outcome.finishSpokenTurn(text) }, historyEpoch);
  }

  /**
   * Everything between the user message landing in history and the request
   * going out: the input guardrail and the token budget.
   *
   * Answers `undefined` to mean "carry on"; a boolean is the turn's `spoke`
   * result and the caller returns it untouched. Its own function because both
   * are refusals of the same kind — reasons this turn never reaches the model —
   * and because `runTurn` reads as one story only while the branches that end
   * it early are somewhere else.
   *
   * It runs OUTSIDE the speech hold, and that is load-bearing for the first
   * branch: an input refusal is the agent's answer for this turn and no output
   * guardrail is going to judge it, so buffering it would mean holding a
   * sentence nothing will ever release.
   */
  async function beforeModel(
    userText: string,
    signal: AbortSignal,
    historyEpoch: number,
  ): Promise<boolean | undefined> {
    // BEFORE the model, which is the whole point of an input guardrail: a
    // refusal here costs no tokens and the model never sees the utterance. The
    // user message is pushed by the caller regardless — the caller DID say it,
    // and a conversation that silently forgets a refused turn is one the model
    // will answer inconsistently on the next.
    const refused = await guardrails.checkInput(userText);
    if (refused !== undefined) {
      if (signal.aborted) return false;
      speakInstead(refused, historyEpoch);
      return true;
    }
    // The budget, checked where a request is about to be made rather than
    // mid-stream — see `../../usage-meter.ts`. FATAL, which for this reporter is the
    // omitted third argument: every later turn would be refused the same way,
    // and a client left interactive would be talking to nothing.
    const exhausted = usage?.exhausted();
    if (exhausted !== undefined) {
      emitError("internal", exhausted);
      return false;
    }
    return undefined;
  }

  /**
   * A FAILED turn's ending, before any fragment it produced is committed:
   * `true`/`false` is the turn's `spoke` result, `undefined` carries on.
   *
   * A caller's turn hears `errorPhrase`. An INJECTED turn (an announcement, a
   * silence nudge) answers nobody, so the phrase ("could you say that again?")
   * would answer a question the caller never asked: it fails silently, and its
   * outcome tells whoever injected it (`announce`'s `onOutcome`) so they can
   * try again. A prompt the failed turn left no trace of (`trace` counts its
   * step messages and text) is rolled back, as a barge-in rolls one back, so a
   * retry does not stack a second copy behind it.
   */
  function recoverFailure(
    failed: boolean,
    syntheticPrompt: string | undefined,
    trace: number,
    historyEpoch: number,
  ): boolean | undefined {
    if (!failed) return undefined;
    if (syntheticPrompt === undefined) return outcome.speakRecovery(true) ? true : undefined;
    if (trace > 0) return undefined;
    if (gate.historyCurrent(historyEpoch)) history.dropTrailingUser(syntheticPrompt);
    return false;
  }

  /**
   * The three ordinary endings, plus the one the output guardrail adds.
   *
   * The guardrail runs FIRST of the four: a blocked reply must not reach the
   * model's history, and `speakRecovery` would speak into a gate still holding.
   */
  async function afterModel(
    signal: AbortSignal,
    historyEpoch: number,
    accumulated: string,
    responseMessages: readonly ModelMessage[],
    failed: boolean,
    /** A FAILED turn's calls no completed step carries — see `history/executed-calls.ts`. */
    executed: readonly ExecutedToolCall[],
    /** The turn's own prompt, when it was INJECTED rather than said. */
    syntheticPrompt: string | undefined,
  ): Promise<boolean> {
    const blocked =
      accumulated.length === 0 ? undefined : await guardrails.checkOutput(accumulated);
    if (blocked !== undefined) {
      // The model's words are dropped unspoken, and its step messages go with
      // them — the tool calls included. A history holding results the agent
      // never reported is one where the agent silently knows things it did not
      // say; the cost is that a later turn may call those tools again.
      speech.discard();
      if (signal.aborted) return false;
      speakInstead(blocked, historyEpoch);
      return true;
    }
    speech.release();
    // Persist the assistant tool-call message(s) and their `tool` results so
    // the next turn retains tool context, not just the spoken transcript.
    // A failed turn can end mid-step exactly as a barge-in does (a fatal
    // sibling call, a stream error, a stall), and the calls that step already
    // ran are kept by the same rules — as one pair, after the completed steps.
    const persisted = [...responseMessages, ...interruptedStepMessages(executed, undefined)];
    const llm = persisted.length > 0 ? history.pushLlm(...persisted) : [];
    const recovered = recoverFailure(
      failed,
      syntheticPrompt,
      persisted.length + accumulated.length,
      historyEpoch,
    );
    if (recovered !== undefined) return recovered;
    if (accumulated.length === 0) return false;
    // Committed WHOLE, while most of it is still to be synthesized and played:
    // registered so a cut in that window records only what was heard.
    const conversation = outcome.finishSpokenTurn(accumulated);
    trackPersisted({ text: accumulated, conversation, llm }, historyEpoch);
    return true;
  }
  return async function runTurn(userText, kind) {
    // An injected prompt (resume / silence nudge) this turn never got to use is
    // rolled back rather than left standing as something the user said — see
    // persistBargeIn.
    const syntheticPrompt = kind?.synthetic === true ? userText : undefined;
    // Claimed BEFORE runReply, which discards any survivor. Null unless
    // preemption is on AND a speculation for exactly this text is adoptable —
    // in which case the reply is already generating and the turn below drains
    // it through the ordinary handler instead of launching a second request.
    // A speculation ran without the note, so it is a different request from
    // this one and cannot be adopted.
    const claimed = kind?.note === undefined ? speculation.take(userText) : null;
    // The verdict: "told" only once a turn that did not fail spoke AND its
    // playout was not cut (`runReply` drains after the body returns, so the cut
    // is read off the turn's signal once it has settled).
    let spoken = false;
    let turnSignal: AbortSignal | undefined;
    await runReply("pipeline", async (signal) => {
      turnSignal = signal;
      for (const claim of kind?.claims ?? [userText]) deps.metrics?.claimTurn(claim);
      // A fresh signal for this turn's tools to abort, and no error carried
      // over from the last one.
      fatalTool.reset();
      // reset() bumps this before clearing history — the persistence below
      // runs asynchronously after the abort and must not write the
      // interrupted tail into (or emit a transcript over) a fresh conversation.
      const historyEpoch = gate.historyEpoch();
      history.pushConversation({ role: "user", content: userText });
      history.pushLlm({
        role: "user",
        content: kind?.note === undefined ? userText : `${userText}\n\n${kind.note}`,
      });

      const stopped = await beforeModel(userText, signal, historyEpoch);
      if (stopped !== undefined) return stopped;

      // Hold every recordable send until the reply can be judged whole. A
      // no-op unless this session declares an output guardrail; filler still
      // passes straight through, so the caller hears the dead-air cover during
      // the wait. A SCOPE rather than a `hold()` call so that a throw anywhere
      // below cannot leave the funnel shut — see {@link SpeechGate.withHold}.
      return await speech.withHold(async () => {
        let accumulated = "";
        // Portion of `accumulated` already inside persisted step messages.
        let persistedLen = 0;
        const onDelta = (delta: string): void => {
          accumulated += delta;
        };
        // Opened before the request, so every call this turn starts is its own.
        const calls = executedCalls.beginTurn();
        const { messages: responseMessages, failed } = await consumeLlmStream(
          signal,
          onDelta,
          () => {
            persistedLen = accumulated.length;
          },
          // Re-parented onto this turn's signal here and not at claim time: a
          // barge-in on the adopted reply must kill the request the speculation
          // started, and until this line nothing owns it.
          claimed?.adopt(signal),
          // A poisoned adoption restarts the run from scratch, so everything
          // accumulated from the abandoned one is about to be regenerated —
          // including, when the model spoke before calling its tool, an opening
          // the caller hears twice. The audio is unavoidable; recording it twice
          // is not. `heard` starts a new reply for the same reason: its spans
          // index THIS string, and the still-playing preamble stays honest
          // because `startReply` deliberately leaves the playback clock alone.
          () => {
            accumulated = "";
            persistedLen = 0;
            heard.startReply();
          },
          // The request is over — on EVERY exit, a throw included — so no later
          // call is this turn's; what it recorded stays readable below.
        ).finally(() => calls.end());

        if (signal.aborted) {
          // Nothing held may be spoken into a turn the caller talked over.
          speech.discard();
          outcome.persistBargeIn({
            historyEpoch,
            accumulated,
            heardChars: heard.heard().recordableChars,
            persistedLen,
            stepMessages: responseMessages,
            // Read NOW, at the cut: a call still running is recorded as
            // interrupted rather than awaited (see `executed-calls.ts`).
            executedCalls: calls.unanswered(responseMessages),
            syntheticPrompt,
          });
          return false;
        }

        const spoke = await afterModel(
          signal,
          historyEpoch,
          accumulated,
          responseMessages,
          failed,
          // Read only for a failure: a turn that finished has every step.
          failed ? calls.unanswered(responseMessages) : [],
          syntheticPrompt,
        );
        // A failed turn can still have spoken a fragment; it did not tell.
        spoken = spoke && !failed;
        return spoke;
      });
    });
    if (turnSignal?.aborted === true) return "interrupted";
    return spoken ? "told" : "failed";
  };
}

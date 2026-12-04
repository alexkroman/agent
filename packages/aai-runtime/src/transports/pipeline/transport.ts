// Copyright 2026 the AAI authors. MIT license.
// Pipeline transport — STT → LLM → TTS orchestration behind the Transport interface.
//
// Pipeline mode executes tools inline via streamText's `tools.execute`.
// A `tool.called` report is observability-only here; runtime.ts routes it to
// `client.toolCall` directly (bypassing ServerSession's tool-dispatch path,
// which is S2S-only). `sendToolResult` is a no-op because results are
// already handled by streamText.

import { omitUndefined } from "@alexkroman1/aai/utils";
import {
  createFatalToolLatch,
  createToolSpeechController,
  ToolCallGuards,
  toVercelTools,
  withConfirmationGate,
  withHandoffGate,
} from "../../tools/index.ts";
import { createEmitError } from "../emit-error.ts";
import {
  type ChainedTurnKind,
  type InjectedTurnOutcome,
  resolveSystemPrompt,
  type Transport,
} from "../types.ts";
import { createPipelineCommands } from "./commands.ts";
import { createHeardTracker } from "./heard/index.ts";
import {
  createContextBudget,
  createExecutedCallLedger,
  createHeardHistory,
  createPipelineHistory,
} from "./history/index.ts";
import { createDialogKnobs, createPersonaStep } from "./knobs/index.ts";
import { createPipelineLifecycle } from "./lifecycle.ts";
import { createTurnLlmRunner, type SharedLlmRequest } from "./llm/index.ts";
import { type PipelineTransportOptions, resolvePipelineOptions } from "./options.ts";
import { createAudioOut, flushTtsAndWait, NO_GUARDRAILS } from "./output/index.ts";
import { createPipelineProviderSessions } from "./providers.ts";
import { createReplyRunner } from "./reply-runner.ts";
import { createSessionSignal } from "./session-signal.ts";
import {
  createForceEndOfTurn,
  createKeytermHarvester,
  createPipelineSpeculation,
  createUserActivity,
} from "./speech/index.ts";
import {
  createCallerTurnQueue,
  createTurnChain,
  createTurnGate,
  createTurnMachine,
  createTurnMetrics,
  turnCrashLogger,
  withSttMarks,
} from "./turn/index.ts";
import { createTurnBody } from "./turn-body.ts";
import { createTurnOutcome } from "./turn-outcome.ts";

export type { PipelineTransportOptions } from "./options.ts";

/**
 * Everything a `streamText` request carries that a turn and a speculation must
 * AGREE on, built once and spread into both — see `SharedLlmRequest`. One
 * assembly, because two lists drift: `maxOutputTokens`, `maxRetries` and
 * `onUsage` once reached the turn and not the speculation, so an ADOPTED one
 * ran uncapped, on the vendor's default retries, and off this session's meter.
 */
function buildSharedLlmRequest(
  opts: PipelineTransportOptions,
  resolved: ReturnType<typeof resolvePipelineOptions>,
  step: Pick<SharedLlmRequest, "dialogStep" | "personaStep" | "contextBudget">,
): SharedLlmRequest {
  const usage = opts.usage;
  return {
    llm: opts.llm,
    toolChoice: resolved.toolChoice,
    resetToolChoice: resolved.resetToolChoice,
    temperature: opts.temperature,
    maxOutputTokens: opts.maxOutputTokens,
    maxRetries: opts.maxRetries,
    onUsage: usage === undefined ? undefined : (reported) => usage.record(reported),
    dialogStep: step.dialogStep,
    personaStep: step.personaStep,
    maxSteps: resolved.maxSteps,
    contextBudget: step.contextBudget,
    log: resolved.log,
    sid: opts.sid,
  };
}

/** Create a pipeline-mode Transport (STT → LLM → TTS). @internal */
export function createPipelineTransport(opts: PipelineTransportOptions): Transport {
  const resolved = resolvePipelineOptions(opts);
  const {
    log,
    sttSampleRate,
    ttsSampleRate,
    startSpeakingFloorMs,
    deadAirCoverMs,
    heardLagMs,
    errorPhrase,
    startFailurePhrase,
    preemptiveGeneration,
    preemptiveQuietMs,
    speechIdleTimeoutMs,
    toolSchemas,
    executeTool,
  } = resolved;
  // This session's guardrails and its token meter, both absent for the
  // overwhelming majority of agents — see `output/guardrails.ts` and
  // `../../usage-meter.ts`.
  const guardrails = opts.guardrails ?? NO_GUARDRAILS;
  const usage = opts.usage;
  // One latch per SESSION, reset at the top of every turn: turns are serialized
  // by the turn chain, and the tool set below is built once. See
  // `../../tools/error-policy.ts` for why the latch's signal is not the turn's.
  const fatalTool = createFatalToolLatch();
  // Each reply's per-stage marks, reported as `metrics.collected` when it settles.
  const metrics = createTurnMetrics({ usage, now: opts.heardNow });

  const { callbacks, sessionConfig } = opts;
  // The per-STATE knobs a `dialog()` can move mid-call, and the active persona's
  // `interruption`, over the agent's own settings. Constant thunks when neither
  // declares one, so such a session behaves exactly as it did — and see
  // `knobs/dialog.ts` for why the other two a state may declare cannot
  // reach here at all.
  const knobs = createDialogKnobs(opts.dialogTurn, resolved, opts.personaInterruption);
  // One scope up from the dialog's: the active PERSONA's two model knobs, per
  // step — and deliberately not its tool set; `knobs/persona.ts` has
  // the measurement behind that.
  const personaStep = createPersonaStep(opts.personaTurn);
  // A THUNK, not the value: this used to capture the string here, which froze
  // the prompt for the length of the call. Every consumer below already
  // re-assembles its request per turn (`startLlmStream` is the one place a
  // `streamText` call is built), so the only thing that had to change is WHEN
  // the value is read — and a `SystemPromptOption` that is a plain string
  // resolves to itself, so a session with nothing to vary sends the same bytes
  // this line used to hand it.
  const systemPrompt = (): string => resolveSystemPrompt(sessionConfig.systemPrompt);
  // Omitting the third argument says the session is OVER — see pipeline-error.ts.
  const emitError = createEmitError(callbacks);

  const sessionAbort = createSessionSignal();
  // Turn-crash handler for turnChain.chain call sites — see turnCrashLogger.
  const logTurnCrash = turnCrashLogger(log, opts.sid);
  // The ONE spelling of "stopped": the lifecycle's phase machine, read by every
  // collaborator below. A thunk because `lifecycle` is built last, and none of
  // them reads it before then.
  const isTerminated = (): boolean => lifecycle.isTerminated();
  // Invalidation epochs for queued turns and an aborted turn's deferred
  // persistence — see pipeline-turn-gate.ts.
  const gate = createTurnGate();
  // Turn lifecycle (the abortable in-flight reply, whether it has spoken,
  // and the TTS audio gate) — the named transitions in
  // pipeline-turn-state.ts are the only way this state changes. `spoke()`
  // is what barge-in gates on: a turn that has not spoken cannot be spoken
  // over, and aborting it would discard the reply mid-computation only to
  // restart a slower one — a user re-prompting into the silence would
  // starve the reply indefinitely.
  // It also owns the two facts that used to sit beside it here as loose `let`s
  // — the turn draining its TTS, and the turn being a false-interruption resume
  // — for the reason the module doc gives.
  const turns = createTurnMachine();
  // Pipeline transport owns its conversation memory (ServerSession does not in
  // pipeline mode): a text view (client/resume/tool-context) and a
  // ModelMessage view (what the LLM sees, incl. tool calls/results).
  const history = createPipelineHistory(sessionConfig.history, { log, sid: opts.sid });
  // Bounds what each STEP sends the model, in TOKENS, and learns the request's
  // fixed cost from the provider's own reported usage — so it is built once per
  // SESSION, and it bounds the REQUEST and never `history`. It is the ONLY
  // bound on a request — an unknown context window is budgeted too. The
  // argument is in pipeline-context-budget.ts.
  const contextBudget = createContextBudget({
    llm: opts.llm,
    contextWindow: opts.contextWindow,
    log,
    sid: opts.sid,
  });
  // Turn serializer + its queued-turn epoch check — see createTurnChain.
  const chainOfTurns = createTurnChain({ gate, isTerminated });
  // Caller turns waiting behind a slow reply are answered once — see
  // createCallerTurnQueue. Every OTHER turn (greeting, line, nudge, resume)
  // seals it, so a later utterance cannot jump ahead of that turn.
  const callerTurns = createCallerTurnQueue({
    queueEpoch: gate.queueEpoch,
    queueCurrent: gate.queueCurrent,
  });
  const turnChain: typeof chainOfTurns = {
    chain(start, onStranded) {
      callerTurns.seal();
      chainOfTurns.chain(start, onStranded);
    },
    settled: chainOfTurns.settled,
  };
  // What the caller has actually HEARD of the current reply: the barge-in
  // gate, the cut point history is truncated to, and the resume anchor, all
  // from one cursor — see createHeardTracker.
  const heard = createHeardTracker({
    sampleRate: ttsSampleRate,
    lagMs: heardLagMs,
    now: opts.heardNow,
  });

  const llmRequest = buildSharedLlmRequest(opts, resolved, {
    dialogStep: knobs.dialogStep,
    personaStep,
    contextBudget,
  });

  // PREEMPTIVE GENERATION (OFF by default). Constructed before the speech
  // handlers because they drive it, and deliberately NOT wired into `turns` or
  // the turn chain: a speculation occupies no turn, so every barge-in gate
  // below behaves exactly as it does with the flag off. See
  // pipeline-speculation.ts.
  const speculation = createPipelineSpeculation({
    // Off whenever a dialog or a persona varies the LLM knobs: this constructor
    // decides once, from the SESSION's `toolChoice`, whether speculating is free
    // at all — a state or a persona that pins a tool would make every
    // speculation end at the tool boundary and be discarded, with the gate
    // still believing it is free.
    // And off under push-to-talk, where no pause is a turn boundary to adopt at.
    enabled:
      preemptiveGeneration &&
      opts.turnDetection !== "manual" &&
      knobs.dialogStep === undefined &&
      personaStep === undefined,
    quietMs: preemptiveQuietMs,
    request: llmRequest,
    toolSchemas,
    systemPrompt,
    history,
    sessionSignal: sessionAbort.signal,
    // "The floor is free": no turn running and nothing still playing out.
    isIdle: () => !(turns.inFlight() || heard.pending()),
  });

  // Everything between a reply and the caller's ear: the speech funnel, the
  // two TTS handlers, and the speak gate that may hold both — the
  // start-speaking floor and the post-interruption backoff, as ONE deadline.
  const audioOut = createAudioOut({
    startSpeakingFloorMs,
    interruptionBackoffMs: knobs.interruptionBackoffMs,
    backoffMayVary: opts.dialogTurn !== undefined || opts.personaInterruption !== undefined,
    now: opts.heardNow,
    turns,
    heard,
    tts: () => providers.tts,
    callbacks,
    guardrails,
    metrics,
    log,
    sid: opts.sid,
  });
  const sendTtsText = audioOut.sendTtsText;

  // Nudger, recovery, speaking edges and STT handlers — see createUserActivity.
  const {
    nudger,
    recovery,
    speechEdges,
    sttEvents,
    manualTurn,
    commitTypedTurn,
    callerStoppedAt,
    turnWasBackchannel,
  } = createUserActivity({
    log,
    sid: opts.sid,
    callbacks,
    silenceTimeoutMs: opts.silenceTimeoutMs,
    silencePrompt: opts.silencePrompt,
    resumeFalseInterruption: knobs.resumeFalseInterruption,
    speculation,
    speechIdleTimeoutMs,
    minBargeInWords: knobs.minBargeInWords,
    interruptionMinDurationMs: knobs.interruptionMinDurationMs,
    continuationWindowMs: knobs.continuationWindowMs,
    onInterrupted: audioOut.onInterrupted,
    userTurnLimit: opts.userTurnLimit,
    turnDetection: opts.turnDetection,
    onUtteranceEnded: metrics.onUtteranceEnded,
    // `providers` is reached lazily: this fires from an STT event, which only
    // exists once `providers.open()` has run.
    forceEndOfTurn: createForceEndOfTurn({
      stt: () => providers.stt,
      sttName: opts.stt.name,
      log,
      sid: opts.sid,
    }),
    isTerminated,
    isSessionActive: () => !isTerminated(),
    isTurnInFlight: () => turns.inFlight(),
    isTurnDraining: () => turns.draining(),
    isResumeTurnInFlight: () => turns.resumeInFlight(),
    hasTurnSpoken: () => turns.spoke(),
    isPlaybackPending: () => heard.pending(),
    hasSpokenRecordable: () => heard.spokeRecordable(),
    abortInFlightTurn: () => abortInFlightTurn(),
    tailResumePrompt: () => heard.resumePrompt(),
    cutAnchor: () => heard.cutAnchor(),
    runChainedTurn,
  });

  // Provider lifecycle (open/adopt/close of the STT+TTS pair) lives in
  // pipeline-providers.ts; the (hoisted) handlers below route provider
  // events back into this turn orchestrator.
  const providers = createPipelineProviderSessions({
    sid: opts.sid,
    stt: opts.stt,
    tts: opts.tts,
    providerKeys: opts.providerKeys,
    llmOpenError: opts.llmOpenError,
    sttSampleRate,
    ttsSampleRate,
    sttPrompt: opts.sttPrompt,
    signal: sessionAbort.signal,
    handlers: {
      ...withSttMarks(metrics, sttEvents),
      // `lifecycle` is constructed further down (it needs `outcome` and
      // `runReply`), so these two reach it lazily. Both fire only after
      // `providers.open()`, which `lifecycle.start` is what calls.
      onSttError: (err) => lifecycle.onProviderError("stt", err),
      onTtsError: (err) => lifecycle.onProviderError("tts", err),
      // Both go through the output path, which owns the double gate and the
      // one queue they share — see pipeline-audio-out.ts.
      onTtsAudio: audioOut.onTtsAudio,
      onTtsWords: audioOut.onTtsWords,
    },
    onAudioReady: () => lifecycle.onAudioReady(),
    emitError,
    log,
  });

  // Built once per session, not per turn: per-call aborts still track the
  // owning turn because streamText forwards its own abortSignal into each
  // execute's options, which takes precedence in toVercelTools.
  // Speaks whatever `messages` a tool declares — see `../../tools/messages-runner.ts`.
  // Session-scoped like the tool set; the turn binds its own speech channel.
  const toolSpeech = createToolSpeechController({ log, sid: opts.sid });
  // Session-scoped like the tool set that reports into it; each turn opens its
  // own record (`turn-body.ts`).
  const executedCalls = createExecutedCallLedger();

  // Wrappers around every model tool call. Before: a declared handoff runs
  // only on the caller's request or a second attempt (`tools/handoff-gate.ts`),
  // and a declared write only on a caller turn spoken into silence
  // (`tools/confirmation-gate.ts`).
  // After: the result's proper nouns bias the STT for the rest of the call
  // (`speech/keyterms.ts`), on providers that can take them mid-stream.
  const keyterms = createKeytermHarvester((terms) => providers.stt?.updateKeyterms?.(terms));
  const gatedExecuteTool = withHandoffGate(
    withConfirmationGate(executeTool, {
      schemas: toolSchemas,
      turnWasBackchannel,
      log,
      sid: opts.sid,
    }),
    { schemas: toolSchemas, log, sid: opts.sid },
  );
  const tools = toVercelTools(toolSchemas, {
    executeTool: async (name, args, sessionId, messages, options) => {
      const result = await gatedExecuteTool(name, args, sessionId, messages, options);
      keyterms.observe(result);
      return result;
    },
    sessionId: opts.sid,
    toolSpeech,
    // The one thing that makes `ToolDef.onError`'s fatal arm stop a turn rather
    // than merely reject a call: the AI SDK swallows the rejection, so the
    // latch is how the in-flight request finds out.
    onFatalToolError: (error) => fatalTool.report(error),
    messages: () => history.conversation,
    // What makes a tool able to read what an earlier tool in the SAME turn
    // answered: the step's own messages only reach `llm` when the step ends,
    // and this view is the one `ctx.messages` reads.
    // Through the ledger, so `ctx.messages` gets the verdict the model's view
    // does: a call cut mid-run reads as "outcome unknown", never the
    // executor's cancellation, and one that never ran records nothing.
    recordToolResult: (message) => {
      const recorded = executedCalls.conversationResult(message);
      if (recorded !== null) history.pushToolResult(recorded);
    },
    // What a barge-in reads to keep the calls its unfinished step already ran
    // — the step's own messages never materialize (`history/executed-calls.ts`).
    trackCall: (call) => executedCalls.track(call),
    // Session-scoped like the tool set: an argument shaped unlike the records,
    // or an identical failed call, is refused before it runs — `call-guards.ts`.
    guards: new ToolCallGuards({ rememberFailures: true }),
  });

  function runChainedTurn(text: string, crashLabel: string, kind?: ChainedTurnKind): void {
    if (kind?.synthetic === true || kind?.isResume === true) {
      // Exactly once, and never into the turn chain: a throwing reporter must
      // cost the reporter, not the turn behind it.
      const report = (verdict: InjectedTurnOutcome): void => {
        try {
          kind?.reportOutcome?.(verdict);
        } catch (err) {
          logTurnCrash("Pipeline injected turn outcome handler threw")(err);
        }
      };
      turnChain.chain(
        async () => {
          turns.setResumeScope(kind?.isResume === true);
          try {
            const verdict = await runTurn(text, {
              synthetic: kind?.synthetic === true,
              ...omitUndefined({ note: kind?.note }),
            }).catch((err: unknown): InjectedTurnOutcome => {
              logTurnCrash(crashLabel)(err);
              return "failed";
            });
            report(verdict);
          } finally {
            turns.setResumeScope(false);
          }
        },
        // Never started: an interrupt or reset stranded it, or the session ended.
        () => report("dropped"),
      );
      return;
    }
    // Something the CALLER said: it joins a caller turn still waiting to start,
    // or becomes one — see createCallerTurnQueue.
    const waiting = callerTurns.commit(text, kind?.note);
    if (waiting === undefined) {
      log.info("Pipeline caller turn joined a queued turn", { sid: opts.sid });
      return;
    }
    // The raw chain: a caller turn must not seal the queue it just opened.
    chainOfTurns.chain(async () => {
      const { text: userText, utterances, note } = waiting.take();
      const count = utterances.length;
      if (count > 1)
        log.info("Pipeline answering queued caller turns once", { sid: opts.sid, count });
      await runTurn(userText, { claims: utterances, ...omitUndefined({ note }) }).catch(
        logTurnCrash(crashLabel),
      );
    });
  }

  /** Abort the in-flight turn (if any) and cancel TTS playback. */
  function abortInFlightTurn(): void {
    // FIRST: latch where the caller's ear had got to, before anything resets
    // the playback clock that position is read from. The persistence below runs
    // when the aborted stream settles, long after this — see HeardTracker.cut.
    heard.cut();
    turns.interrupt();
    providers.tts?.cancel();
    // Anything the speak gate still holds belongs to the turn just aborted.
    // Dropped rather than flushed — a queue that outlives its turn is a
    // second, later opinion about what the caller heard.
    audioOut.drop();
  }

  // How a turn is wrapped up once its stream settles — interrupted, failed, or
  // spoken. See pipeline-turn-outcome.ts.
  const outcome = createTurnOutcome({
    history,
    callbacks,
    providers,
    gate,
    errorPhrase,
    startFailurePhrase,
    sendTtsText,
    drainTts: () => drainTts(sessionAbort.signal),
  });

  const consumeLlmStream = createTurnLlmRunner({
    ...llmRequest,
    systemPrompt,
    messages: history.llm,
    tools,
    fatalTool,
    deadAirCoverMs,
    callerStoppedAt,
    // An open speech edge means an utterance is in progress (0 when not).
    callerSpeaking: () => speechEdges.durationMs() > 0,
    toolSpeech,
    sendTtsText,
    callbacks,
    emitError,
    onLlmTiming: metrics.onLlm,
    log,
    sid: opts.sid,
  });

  /** Per-turn TTS drain — see flushTtsAndWait in pipeline-stream.ts. */
  function drainTts(signal: AbortSignal): Promise<void> {
    return flushTtsAndWait({ tts: providers.tts, signal, log, sid: opts.sid, emitError });
  }

  // The reply scaffold (reply id, turn controller, TTS drain) — see
  // reply-runner.ts.
  const runReply = createReplyRunner({
    speculation,
    callbacks,
    metrics,
    armFloor: () => audioOut.armFloor(),
    sessionSignal: sessionAbort.signal,
    turns,
    heard,
    drainTts,
    rearmNudger: () => nudger.arm(),
  });

  // The ordinary turn body (user message → LLM stream → outcome) — see
  // createTurnBody. Declared after `runReply` because it wraps it.
  const runTurn = createTurnBody({
    gate,
    history,
    heard,
    outcome,
    consumeLlmStream,
    speculation,
    runReply,
    guardrails,
    speech: audioOut.speech,
    fatalTool,
    usage,
    sendTtsText,
    emitError,
    metrics,
    trackPersisted: createHeardHistory({ history, heard, gate, log, sid: opts.sid }),
    executedCalls,
  });

  // Session lifecycle: open/greet/teardown — see
  // pipeline-transport-lifecycle.ts. Built last because it wraps `runReply`
  // and `outcome`; `providers` reaches back into it through the two lazy
  // handlers above.
  const lifecycle = createPipelineLifecycle({
    sid: opts.sid,
    log,
    callbacks,
    emitError,
    sessionAbort,
    greeting: sessionConfig.greeting,
    skipGreeting: opts.skipGreeting,
    gate,
    turns,
    turnChain,
    history,
    outcome,
    speculation,
    nudger,
    recovery,
    speechEdges,
    providers: () => providers,
    onTerminated: () => {
      // A pending flush timer keeps the event loop alive and would fire into
      // a session whose providers are closed — the same rule the dialog
      // deadlines follow.
      audioOut.stop();
    },
    abortInFlightTurn,
    heard,
    sendTtsText,
    drainTts,
    runReply,
    holdFloor: knobs.holdFloor,
    logTurnCrash,
  });

  return createPipelineCommands({
    lifecycle,
    providers: () => providers,
    history,
    heard,
    gate,
    recovery,
    speechEdges,
    nudger,
    speculation,
    manualTurn,
    commitTypedTurn,
    isBusy: () => turns.inFlight() || heard.pending(),
    abortInFlightTurn,
    runChainedTurn,
    isTerminated,
    log,
    sid: opts.sid,
  });
}

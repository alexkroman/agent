// Copyright 2026 the AAI authors. MIT license.
/**
 * The TEXT-DRIVEN eval session: a real agent, driven by what a caller SAID.
 *
 * What is real here: `createRuntime`, the pipeline transport, the LLM (a live
 * provider on a live key), the tool executor, `ctx` and its slots, history
 * trimming, the step budget, and the session event stream the assertions read.
 * What is not: the two speech stages (see `stub-speech.ts`) and the client — a
 * recording {@link ClientSink} stands in for a browser.
 *
 * That is the whole point of the split. A voice agent's input is paced PCM, and
 * the audio boundary is where the two eval levels divide:
 *
 * - **Above it** — tool choice, tool arguments, tool ORDER, step count, what the
 *   agent said, history handling. This module.
 * - **Below it** — endpointing, splits and merges, barge-in, and the
 *   `speech.started`/`reply.cancelled` ratio. NOT this module, and nothing
 *   driven through it can say anything about one: a committed transcript arrives
 *   because the harness said so, at the instant it said so.
 *
 * Neither substitutes for the other, and an eval written here must not be
 * described as if it covered the second. A turn-taking replay harness cannot
 * settle a tool-choice regression, and this cannot see an endpointing bug.
 *
 * ## Why not a `?host=1` WebSocket
 *
 * This was written when the client protocol had no text command, and the answer
 * outlived that. There is one now — `user_text` in `sdk/protocol-commands.ts` —
 * but it is a TYPED turn, answered past the transcriber: no quiet-final drop, no
 * push-to-talk window, no barge-in thresholds. An eval driven through it would
 * grade a path a voice caller never takes. The fake transcriber below commits
 * `text` where a real one would (`stt.commit`), so the turn under test is the
 * spoken one the agent ships for, and host mode stays the wrong seam for a text
 * target — the seam that IS right is the one below the wire.
 *
 * The cost of that is stated rather than papered over: this does not exercise
 * `../session/ws-handler.ts`, the audio pacer, or frame ordering. Those have unit and
 * scenario coverage; what had none was "given this utterance, did the agent do
 * the right thing".
 *
 * ```ts no-check
 * import { evalCredentials, openEvalSession } from "@alexkroman1/aai-runtime/eval";
 * import agentDef from "./agent.ts";
 *
 * const creds = evalCredentials(agentDef);
 * const session = await openEvalSession({ agent: agentDef });
 * try {
 *   const turn = await session.say("what can you help me with?");
 *   expect(turn.text).toMatch(/order/i);
 * } finally {
 *   await session.close();
 * }
 * ```
 *
 * @module
 */

import type { AgentDef, SessionEvent } from "@alexkroman1/aai";
import {
  claimDtmfSender,
  declaredWorkflowName,
  type ProviderEnv,
} from "@alexkroman1/aai/host-internal";
import { invariant, sleep } from "@alexkroman1/aai/internal";
import type { ClientSink } from "@alexkroman1/aai/protocol";
import { omitUndefined } from "@alexkroman1/aai/utils";
import type { WorkflowClient } from "@alexkroman1/aai/workflow-api";
import { silentLogger } from "../logger.ts";
import { withHostCredentialFallback } from "../providers/host-env.ts";
import { requiredProviderEnvVars } from "../providers/resolve.ts";
import { createRuntimeWithSeams } from "../runtime/index.ts";
import { SessionRefusedError } from "../session/index.ts";
import { wrapStart } from "../workflow/_client-wrap.ts";
import { credentialVerdict } from "./_credential-verdict.ts";
import { declaredAgentEnv } from "./_env.ts";
import { type EvalSessionEnd, watchSessionEnd, watchSessionEndHook } from "./_session-end.ts";
import { checkedIdentity, observeSessionContext, recordIdentity } from "./_session-identity.ts";
import { assertTurnMeasurable, measuredToolCalls, measuredTurn } from "./_turn-faults.ts";
import { saidIn, TURN_ENDS } from "./events.ts";
import type {
  EvalSession,
  EvalSessionOptions,
  EvalTurn,
  EvalWorkflowStart,
  HostEvalSessionOptions,
} from "./session-types.ts";
import { installStubSpeechProviders, type StubSpeechProviders } from "./stub-speech.ts";

// Declared beside each other in `session-types.ts`, re-exported here so the
// barrels and every relative importer keep naming this module.
export type {
  EvalSession,
  EvalSessionOptions,
  EvalTurn,
  EvalWorkflowStart,
  HostEvalSessionOptions,
} from "./session-types.ts";

/** How long one turn may take before the harness gives up on it. */
const DEFAULT_TURN_TIMEOUT_MS = 90_000;
/** How often the turn wait re-reads the event list. */
const POLL_MS = 25;

/**
 * What {@link evalCredentials} found on this machine.
 *
 * @sealed
 */
export type EvalCredentials = {
  /**
   * The provider credentials the host environment carries, ready to hand to
   * {@link EvalSessionOptions.providerEnv}. Only provider-credential names are
   * copied, so no unrelated host variable can reach the agent.
   */
  readonly env: ProviderEnv;
  /** Credential names this agent needs and this machine does not have. */
  readonly missing: readonly string[];
  /** Nothing missing — an eval can run. */
  readonly ready: boolean;
  /** Why an eval would skip, phrased as the fix. `undefined` when ready. */
  readonly reason: string | undefined;
};

/**
 * The agent env `aai eval` declared for this run — what `aai dev` would hand
 * the same agent, resolved from the project's `.env` — or `undefined` when the
 * run was not started by `aai eval` (a bare `vitest`, a CI job that sets its
 * own).
 *
 * What `describeEval`, `openEvalSession`, `openEvalTextAgent` and
 * `evalSimulation` default `env` to. Read it in a case that calls the agent's
 * own helpers directly — a database client built from `{ env }` — rather than
 * reading the variable `aai eval` passes it in, which is internal.
 *
 * ```ts
 * import { evalAgentEnv } from "@alexkroman1/aai-runtime/eval";
 *
 * const env = evalAgentEnv() ?? {};
 * console.log(Object.keys(env));
 * ```
 *
 * @public
 */
export function evalAgentEnv(): Readonly<Record<string, string>> | undefined {
  return declaredAgentEnv();
}

/**
 * Can this machine run evals against `agent` — a VOICE agent, through
 * {@link openEvalSession} / `describeEval`?
 *
 * One of three gates, one per harness, because each asks which keys ITS run
 * dials: this for a voice session, `evalTextCredentials` for a `mode: "text"`
 * agent (`openEvalTextAgent`), `evalWorkflowCredentials` for a workflow app
 * (`openEvalWorkflows`). The `describe*Eval` suites call the right one.
 *
 * An eval spends real tokens on a real key, so a suite that cannot find one has
 * to SKIP — and a silent skip is the worst outcome available, because a green
 * run of nothing is indistinguishable from a green run of something. This is
 * the gate: it reports what is missing so the skip can say how to fix itself.
 *
 * **It asks "can this machine run this AGENT", not "which keys does a
 * text-driven eval dial".** Those differ: the speech stages are faked, so an
 * agent declaring `stt: deepgram()` never opens Deepgram here. Answering the
 * narrower question would let an eval pass on a machine where the agent's own
 * `aai dev` cannot start, and the second answer also changes whenever the fakes
 * change — a gate whose meaning moves under it is not a gate.
 */
export function evalCredentials(
  agent: AgentDef,
  hostEnv: Record<string, string | undefined> = process.env,
): EvalCredentials {
  const env = withHostCredentialFallback({}, hostEnv);
  const missing = requiredProviderEnvVars(agent).filter((name) => !env[name]);
  return {
    env,
    ...credentialVerdict(missing),
  };
}

/**
 * Open an eval session against a real runtime.
 *
 * The agent definition is used AS GIVEN apart from its two speech stages, which
 * is the property that matters: an eval measures the agent an author wrote,
 * including its `events` hooks, its slots and its `tools/` files.
 *
 * @throws if the agent declares `s2s`. A speech-to-speech agent has no pipeline
 *   to fake the two ends of — the vendor owns the whole turn — so there is no
 *   text seam to drive it from, and quietly running it as a pipeline agent would
 *   evaluate a configuration nobody deployed.
 */
export async function openEvalSession(options: EvalSessionOptions): Promise<EvalSession> {
  return openEvalSessionWithSeams(options);
}

/**
 * {@link openEvalSession} plus the host-only seam of
 * {@link HostEvalSessionOptions}. `describeEval` is the caller.
 *
 * @internal
 */
export async function openEvalSessionWithSeams(
  options: HostEvalSessionOptions,
): Promise<EvalSession> {
  if (options.agent.s2s !== undefined) {
    throw new Error(
      `Agent "${options.agent.name}" declares an s2s provider, which owns the whole ` +
        "turn — a text-driven eval has no seam to drive it from. Evaluate a " +
        "pipeline (stt/llm/tts) configuration, or drive the deployed agent with audio.",
    );
  }
  // Everything between the install and the returned `close()` is wrapped,
  // because `installStubSpeechProviders` registers a PROCESS-GLOBAL kind pair and the
  // only thing that unregisters it is the handle this function returns. A throw
  // in between — a runtime that will not start, an agent whose provider config
  // is wrong, the greeting timing out — left the pair registered for the
  // worker's life with nobody holding a release, so five repeats against a
  // failing agent orphaned five of them. A runner that catches the throw and
  // runs the next repeat is exactly what makes the leak compound.
  // Before the install, so a typo'd phone number throws with nothing to release.
  const identity = checkedIdentity(options);
  const fake = installStubSpeechProviders();
  try {
    return await openWithFakes({ ...options, ...identity }, fake);
  } catch (err) {
    fake.release();
    throw err;
  }
}

async function openWithFakes(
  options: HostEvalSessionOptions,
  fake: StubSpeechProviders,
): Promise<EvalSession> {
  const events: SessionEvent[] = [];
  // Late-bound: the end watch needs the session's `stop`, and the session needs
  // this sink. Nothing can end a session before it exists.
  let end: EvalSessionEnd | undefined;
  const sink: ClientSink = {
    open: true,
    event(e) {
      events.push(e);
      end?.observe(e);
    },
    playAudioChunk() {
      // A text-driven eval discards agent audio: the fakes synthesize silence,
      // and the caller's ear is the other level's subject.
    },
  };

  const turnTimeoutMs = options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
  // Absent, the env `aai eval` declared for this project (`evalAgentEnv`).
  const agentEnv = options.env ?? declaredAgentEnv();
  const providerEnv = options.providerEnv ?? withHostCredentialFallback({ ...agentEnv });
  // Every `ctx.workflows.start` a tool makes, so a turn can report the run it
  // started — read off the client the tools reach, like `pressed` below.
  const starts: EvalWorkflowStart[] = [];
  const workflows =
    options.workflows === undefined
      ? undefined
      : recordingStarts(options.workflows, options.agent.workflows, starts);
  // The agent's own hook, watched rather than replaced — see `_session-identity.ts`.
  const observed = observeSessionContext(options.agent);
  // And its `onSessionEnd`, so the turn that hung up can wait for what it
  // wrote — see `_session-end.ts`.
  const endHook = watchSessionEndHook(observed.agent);
  // The seams variant, for `generate` — a host-only option (`HostRuntimeOptions`).
  const runtime = createRuntimeWithSeams({
    // `omitUndefined`, not `...omitUndefined({ llm })`: the conditional spread
    // of an object literal is the idiom `guard-invariants` rule 2 exists to keep
    // out, and the truthiness spelling is the one its regex cannot see.
    agent: {
      ...endHook.agent,
      stt: fake.stt,
      tts: fake.tts,
      ...omitUndefined({ llm: options.llm }),
    },
    env: { ...agentEnv, ...fake.env },
    providerEnv: { ...providerEnv, ...fake.env },
    // Absent, the runtime builds its own over the DevKit — which is right
    // everywhere but here. See `EvalSessionOptions.workflows`.
    //
    // One `omitUndefined` over the four optional seams rather than four
    // conditional spreads: `guard-invariants` rule 2.
    ...omitUndefined({
      workflows,
      runCode: options.runCode,
      fetch: options.fetch,
      toolTimeoutMs: options.toolTimeoutMs,
      generate: options.generate,
      clientHistorySince: options.historySince,
    }),
    logger: options.logger ?? silentLogger,
  });

  // The RESOLVED set — the agent's own tools plus whichever builtins it enabled,
  // which is what the model was offered. Read off the runtime rather than
  // recomputed from `agent.tools`, so the diagnosis below cannot come to
  // disagree with what the LLM saw.
  const toolNames = runtime.toolSchemas.map((schema) => schema.name);

  const waitFor = async (
    what: string,
    ready: (since: readonly SessionEvent[]) => boolean,
    from: number,
  ): Promise<void> => {
    const deadline = Date.now() + turnTimeoutMs;
    while (true) {
      const since = events.slice(from);
      if (ready(since)) return;
      if (Date.now() >= deadline) {
        throw new Error(
          `eval session timed out after ${turnTimeoutMs}ms waiting for ${what}; ` +
            `events since: ${since.map((e) => e.type).join(", ")}`,
        );
      }
      await sleep(POLL_MS);
    }
  };

  /**
   * The reply to THIS utterance has ended.
   *
   * Not "a reply has ended", which is what the first draft waited for and which
   * is wrong in a way that reads as the agent misbehaving: a terminator can
   * belong to the PREVIOUS reply (a `reply.cancelled` from a barge-in, a late
   * completion), so `say()` returned before the model had run and the case
   * recorded "called no tools". The utterance's own
   * `userTranscript.committed` is the anchor — every event of its reply follows
   * it.
   */
  const repliedTo = (since: readonly SessionEvent[]): boolean => {
    const at = since.findIndex((e) => e.type === "userTranscript.committed");
    return at !== -1 && since.slice(at).some((e) => TURN_ENDS.has(e.type));
  };

  const sessionId = `eval-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  // Where a socket records `?client=`/`?phone=` and a carrier stream its call:
  // after the id is decided, before the session is built.
  recordIdentity(sessionId, options);
  const session = runtime.createSession({
    id: sessionId,
    agent: options.agent.name,
    client: sink,
  });
  // ONE stop, whoever asks for it first — a refusal, a tool's end, a failed
  // start or `close()`. The core's `stop()` is idempotent, but the wrappers the
  // runtime puts around it are not: a second call fires `onSessionEnd` again.
  let stopped: Promise<void> | undefined;
  const stopSession = (): Promise<void> => {
    stopped ??= session.stop();
    return stopped;
  };
  // Claimed right after the session is built, where `../session/attach.ts` claims
  // a real connection's — see `_session-end.ts`.
  const ending = watchSessionEnd(sessionId, stopSession);
  end = ending;
  // `sendDtmf` finds a session through the sender `../session/attach.ts` claims
  // for a real connection. This session has none, so unclaimed every press
  // answered `false` and a phone-menu tool told the model the call had ENDED.
  // Recorded, not played: the fakes discard agent audio anyway.
  const pressed: string[] = [];
  const releaseDtmf = claimDtmfSender(sessionId, (keys) => {
    pressed.push(keys);
  });

  let refused: string | undefined;
  try {
    session.configure(runtime.readyConfig);
    refused = await startOrRefusal(session, stopSession);
    // The greeting is a real turn and belongs in the session's history, so it is
    // driven and awaited rather than skipped: an agent whose opening line asks a
    // question is answered by the case's first `say()`, exactly as a caller
    // would. Whose greeting is `sessionContext`'s to say, so it is read AFTER
    // `start()`, which is where the hook answered.
    const greetingFrom = events.length;
    if (refused === undefined) session.command({ type: "audio_ready" });
    if (refused === undefined && observed.greeting() !== "") {
      await waitFor(
        "the greeting",
        (since) => since.some((e) => TURN_ENDS.has(e.type)),
        greetingFrom,
      );
      // The EARLIEST place a rejected credential is visible, and the cheapest to
      // read: a case that has not said anything yet cannot have written an
      // assertion this could be confused with.
      assertTurnMeasurable("the greeting", events.slice(greetingFrom), toolNames, "voice");
    }
  } catch (err) {
    // The runtime is live from `createRuntime` onward and the caller never
    // receives a handle down this path, so nothing else can shut it down. A
    // greeting that times out is the realistic case, and a runner starts the
    // next repeat immediately afterwards. Best-effort on both, because the
    // ORIGINAL failure is the one worth reporting.
    ending.release();
    releaseDtmf();
    await stopSession().catch(() => undefined);
    await runtime.shutdown().catch(() => undefined);
    throw err;
  }

  // A binding rather than a method on the literal below, so `sayAll` reaches it
  // without `this` — a handle destructured out of a case's context
  // (`async ({ session }) => …`) is exactly the shape that makes a `this`-bound
  // method fail somewhere the type checker cannot see.
  const say = async (text: string): Promise<EvalTurn> => {
    if (refused !== undefined) {
      throw new Error(
        `eval session: cannot say ${JSON.stringify(text.slice(0, 60))} — the agent's ` +
          `sessionContext REFUSED this session (${JSON.stringify(refused)}), so it never ` +
          "started. Assert on `session.refused` for a case about the refusal.",
      );
    }
    if (ending.requested()) {
      throw new Error(
        `eval session: cannot say ${JSON.stringify(text.slice(0, 60))} — the agent ENDED ` +
          "this session (a tool called `endSession(ctx)`) on an earlier turn, so nobody is " +
          "on the line. `turn.endedSession` says which turn it was.",
      );
    }
    const stt = fake.sttSession();
    // The handle this closure belongs to is only returned after
    // `session.start()` resolved, which is what opens the STT stage, and the
    // fake never clears the stream it last opened — so an absent one is this
    // module having reordered its own start, not a case doing anything.
    invariant(stt !== undefined, "eval.session.stt.open", () => ({ sessionId }));
    const from = events.length;
    const pressedFrom = pressed.length;
    const startsFrom = starts.length;
    // A push-to-talk agent answers only what was RELEASED: frame the utterance
    // as its client does, or the final is held and every case times out.
    const manual = options.agent.turnTaking?.detection === "manual";
    if (manual) session.command({ type: "user_turn_start" });
    stt.commit(text);
    if (manual) session.command({ type: "user_turn_commit" });
    // Or the session stopped: an `endSession(ctx, { afterReply: false })`
    // cuts the reply off, and no terminator is coming.
    await waitFor(
      `a reply to ${JSON.stringify(text.slice(0, 60))}`,
      (since) => repliedTo(since) || ending.stopping(),
      from,
    );
    // An end this turn asked for has finished stopping before the turn is read,
    // so nothing more lands in the turn's events — and the `onSessionEnd` that
    // stop called has SETTLED (bounded), so what it wrote is there to assert on.
    await ending.settled();
    if (ending.requested()) await endHook.settled();
    const what = `the reply to ${JSON.stringify(text.slice(0, 60))}`;
    return {
      ...measuredTurn(what, events.slice(from), toolNames, "voice", options.agent),
      endedSession: ending.requested(),
      dtmf: pressed.slice(pressedFrom),
      workflowStarts: starts.slice(startsFrom),
    };
  };

  return {
    id: sessionId,
    refused,
    get ended() {
      return ending.requested();
    },
    events: () => events,
    said: () => saidIn(events),
    toolCalls: () => measuredToolCalls(events, options.agent),
    say,
    async sayAll(lines) {
      const turns: EvalTurn[] = [];
      // Sequential on purpose: `say()` returns when the reply to ITS utterance
      // ends, so awaiting each in turn is what keeps the next line out of the
      // previous turn. A `Promise.all` here would commit every utterance at
      // once and record an order belonging to the harness.
      for (const line of lines) {
        const turn = await say(line);
        turns.push(turn);
        // The agent hung up: a caller does not talk to a dead line, and
        // `say()` would refuse the next one.
        if (turn.endedSession === true) break;
      }
      return turns;
    },
    async close() {
      await ending.settled();
      ending.release();
      await stopSession();
      // The hook this stop (or an earlier hang-up) called, before the runtime
      // it may still be using goes away.
      await endHook.settled();
      releaseDtmf();
      await runtime.shutdown();
      fake.release();
    },
  };
}

/**
 * `client` with its `start` RECORDED into `log`, everything else forwarded
 * (`workflow/_client-wrap.ts`). The name is resolved the way the client
 * resolves it — a def by IDENTITY against what the agent declares — so a start
 * by def and a start by name record the same key, and `evalRunOf` can be asked
 * with either.
 */
function recordingStarts(
  client: WorkflowClient,
  declared: AgentDef["workflows"],
  log: EvalWorkflowStart[],
): WorkflowClient {
  return wrapStart(client, async (start, workflow, input, options) => {
    const runId = await start(workflow, input, options);
    const name =
      typeof workflow === "string"
        ? workflow
        : (declaredWorkflowName(declared ?? {}, workflow) ?? workflow.description ?? "(unnamed)");
    log.push({
      workflow: name,
      def: typeof workflow === "string" ? declared?.[workflow] : workflow,
      runId,
    });
    return runId;
  });
}

/**
 * Start `session`, answering the app's refusal reason when its `sessionContext`
 * refused — `undefined` when it started.
 *
 * The refusal is the runtime's own (`../runtime/session-stream.ts` throws it
 * before the transport starts); this only turns it into a value, and stops the
 * session as `../session/attach.ts` does for a refused connection. Any other
 * failure to start is still a throw.
 */
async function startOrRefusal(
  session: { start(): Promise<void> },
  stop: () => Promise<void>,
): Promise<string | undefined> {
  try {
    await session.start();
    return undefined;
  } catch (err) {
    if (!(err instanceof SessionRefusedError)) throw err;
    await stop().catch(() => undefined);
    return err.reason;
  }
}

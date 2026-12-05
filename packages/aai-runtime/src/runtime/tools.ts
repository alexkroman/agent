// Copyright 2026 the AAI authors. MIT license.
/**
 * Tool-surface assembly for the agent runtime.
 *
 * {@link setupTools} builds the runtime's tool dispatcher, schemas, and LLM
 * guidance for both execution modes — RPC-backed sandbox mode (platform)
 * and in-process self-hosted mode.
 */

import type { AgentDef, SlotStore, StateProjection } from "@alexkroman1/aai";
import type { AgentEnv, ProviderEnv } from "@alexkroman1/aai/host-internal";
import { SANDBOX_ONLY_BUILTINS } from "@alexkroman1/aai/host-internal";
import { clientEventDropMessage, decideClientEvent } from "@alexkroman1/aai/internal";
import type { LlmProvider } from "@alexkroman1/aai/llm";
import { agentToolsets, agentToolsToSchemas, type ToolSchema } from "@alexkroman1/aai/manifest";
import { omitUndefined } from "@alexkroman1/aai/utils";
import type { WorkflowClient } from "@alexkroman1/aai/workflow-api";
import { createStateSync } from "../_state-sync.ts";
import { createGenerateFn, type HostGenerateFn } from "../generate.ts";
import { transcriptField } from "../logger.ts";
import type { SessionDirectory, SessionEmitter, SpeechDirectory } from "../session/index.ts";
import type { SessionStateStore } from "../session-state/store.ts";
import { createSubagentRunner } from "../subagent.ts";
import type { ClientToolBroker } from "../tools/index.ts";
import {
  createToolDispatcher,
  type ExecuteTool,
  executeToolCall,
  mergeBuiltinSurface,
  type SubagentRunner,
} from "../tools/index.ts";
import { sessionKeyResolver } from "../workflow/client-session.ts";
import { type RunNotifier, withNotify } from "../workflow/notify.ts";
import type { HostRuntimeOptions, RuntimeOptions } from "./types.ts";

/**
 * `agent.syncState`'s projections, in declaration order. `agent()` has already
 * checked that each key is its projection's own slot key, so the values carry
 * everything the frame needs.
 */
function toProjectionList(syncState: AgentDef["syncState"]): readonly StateProjection[] {
  return syncState ? Object.values(syncState) : [];
}

/** The runtime's resolved tool surface: dispatcher, schemas, and LLM guidance. */
type ToolSetup = {
  executeTool: ExecuteTool;
  toolSchemas: ToolSchema[];
  toolGuidance: string[];
  /**
   * Send the current `syncState` projection to a client that just connected.
   *
   * Only meaningful on RESUME. A session's state survives a disconnect
   * through the grace window, so a reconnecting browser is looking at a live
   * cart it cannot see — nothing would push again until the next tool call,
   * and there may not be one. Absent on the sandbox path, where the runtime
   * holds no state.
   */
  pushStateSnapshot?: (sessionId: string, emitter: SessionEmitter) => void;
  /**
   * Publish and store what a SESSION EVENT HOOK wrote.
   *
   * The same pair the tool executor runs in its own `finally` — push the
   * projection, then flush — exposed because a hook has no tool call around it
   * and so no other commit point. Absent on the sandbox path for the same reason
   * `pushStateSnapshot` is: the runtime holds no state there.
   */
  commitSessionState?: (sessionId: string) => Promise<void>;
};

/** What each MODE's setup answers. */
type ToolSurface = ToolSetup;

/** Runtime state the tool-setup paths close over. */
type ToolSetupDeps = {
  agent: AgentDef;
  options: HostRuntimeOptions;
  /**
   * The agent's EFFECTIVE LLM descriptor, already resolved by
   * `resolveEffectiveProviders` in runtime.ts — the one owner of the
   * option-vs-agent-field precedence. Passed in rather than re-derived here
   * so ctx.generate can never resolve a different provider than the
   * pipeline runs on.
   */
  llm: LlmProvider | undefined;
  /** Becomes `ctx.env` (frozen) — agent-owned only, see sdk/env-types.ts. */
  env: AgentEnv;
  providerEnv: ProviderEnv;
  /**
   * `ctx.workflows`, the per-RUNTIME client. Undefined when the agent declares
   * no workflows, and the executor substitutes a client that rejects naming
   * the reason — so this is "does this agent have workflows", not "is the
   * option set". A tool call is handed the SESSION's scope of it, built once
   * per session (`session-factory.ts`) — see `scopedWorkflows`.
   */
  workflows: WorkflowClient | undefined;
  /**
   * Watches runs a tool asked to be told about — `start(…, { notify })`.
   *
   * Absent for an agent with no workflows, and absent is what makes `notify` a
   * silent no-op rather than a failure: the option describes what should happen
   * WHEN a run lands, and an agent that cannot start one never lands any.
   */
  notifier?: RunNotifier | undefined;
  logger: NonNullable<RuntimeOptions["logger"]>;
  /**
   * The runtime's live sessions by id (`session/directory.ts`), read per CALL:
   *
   * - the EMITTER, so `ctx.send` and a `syncState` push are recorded in the
   *   session's event stream and seen by its hooks like any other event — they
   *   used to write straight to a `ClientSink`, which made them the two events
   *   no log could contain and no hook could observe. Resolved per send for the
   *   resume reason spelled out at `liveEmitter`.
   * - the token METER, the same way and for the same reason: `ctx.generate` and
   *   `ctx.delegate` spend on the session that called them, and the meter
   *   belongs to a session while this dispatcher belongs to the runtime. A tool
   *   call that finds no entry is uncounted rather than refused — see
   *   `../usage-meter.ts`.
   * - `ctx.speech`, resolved at each `say` — a tool that arms a timer speaks
   *   after a resume swapped the session in.
   * - the session's DIALOGS: a gated tool moves one through the call's own slot
   *   view, which only this executor holds, so it times the write and re-arms
   *   the moved dialog's deadline when the call settles (`dialogs.ts`).
   */
  sessions: Pick<
    SessionDirectory,
    "emitter" | "meter" | "turn" | "workflows" | "providerEnv" | "dialogs"
  > & {
    speech: Pick<SpeechDirectory, "of">;
  };
  /** Where a `clientTool` call waits for the page's answer (self-hosted mode only). */
  clientTools: ClientToolBroker;
  /**
   * Per-session slot state (self-hosted mode only), over the memory or Postgres
   * backend — see `host/session-state-store.ts`. Reclaimed after the resume
   * grace window by `session-state-sweeps.ts`.
   */
  stateStore: SessionStateStore;
};

/**
 * Build the ctx.generate implementation for this runtime: the agent's
 * effective LLM descriptor with credentials from `providerEnv`.
 */
function setupGenerate(deps: ToolSetupDeps, env: ProviderEnv): HostGenerateFn {
  // A caller-supplied one wins — see `HostRuntimeOptions.generate`.
  return (
    deps.options.generate ??
    createGenerateFn({
      llm: deps.llm,
      env,
    })
  );
}

/**
 * Build the ctx.delegate implementation for this runtime.
 *
 * The same three inputs `setupGenerate` takes, plus the two a subagent's
 * BUILTINS need — a subagent may enable `web_search` or `run_code` whether or
 * not the parent agent did, so the surface is resolved per delegation from the
 * same options the parent's builtins were.
 */
function setupSubagents(deps: ToolSetupDeps, env: ProviderEnv): SubagentRunner {
  return createSubagentRunner({
    llm: deps.llm,
    env,
    ...omitUndefined({ fetch: deps.options.fetch }),
    ...omitUndefined({ runCode: deps.options.runCode }),
    ...omitUndefined({ logger: deps.logger }),
  });
}

/**
 * `ctx.generate` and `ctx.delegate` for a tool call in `sessionId`, opened with
 * THAT session's provider env — the runtime's, with the session's own
 * credentials laid over it (`SessionStartOptions.credentials`). A call with no
 * live session behind it gets the runtime's. Built once per env OBJECT (the
 * wiring holds one for the session's life), so a session's models are memoized
 * as the runtime's are.
 */
function sessionModels(
  deps: ToolSetupDeps,
): (sessionId: string | undefined) => { generate: HostGenerateFn; subagents: SubagentRunner } {
  type Models = { generate: HostGenerateFn; subagents: SubagentRunner };
  const build = (env: ProviderEnv): Models => ({
    generate: setupGenerate(deps, env),
    subagents: setupSubagents(deps, env),
  });
  const runtimeModels = build(deps.providerEnv);
  const bySession = new WeakMap<object, Models>();
  return (sessionId) => {
    const env = sessionId === undefined ? undefined : deps.sessions.providerEnv(sessionId);
    if (env === undefined || env === deps.providerEnv) return runtimeModels;
    const known = bySession.get(env);
    if (known) return known;
    const made = build(env);
    bySession.set(env, made);
    return made;
  };
}

/**
 * `ctx.workflows` for a tool call in `sessionId`: the client the session built
 * once at its wiring (`session-factory.ts`, read by id like the meter), or —
 * for a call with no live session behind it: none named, or one already
 * stopped — scoped on the spot, exactly as it was before the wiring held one.
 */
function scopedWorkflows(
  deps: Pick<ToolSetupDeps, "sessions" | "workflows" | "notifier" | "agent" | "env">,
): (sessionId: string | undefined) => WorkflowClient | undefined {
  const sessionKey = sessionKeyResolver(deps.agent, deps.env);
  return (sessionId) =>
    (sessionId === undefined ? undefined : deps.sessions.workflows(sessionId)) ??
    withNotify(deps.workflows, deps.notifier, sessionId, sessionKey);
}

/** Sandbox mode — custom tools are RPC-backed; builtins run host-side. */
function setupSandboxTools(
  deps: ToolSetupDeps,
  rpcExecuteTool: ExecuteTool,
  schemas: ToolSchema[],
): ToolSurface {
  const { agent, options, env, logger } = deps;
  const sessionWorkflows = scopedWorkflows(deps);
  const builtinFetchOpt = options.fetch ? { fetch: options.fetch } : undefined;
  const modelsFor = sessionModels(deps);
  const resolved = mergeBuiltinSurface(
    agent,
    builtinFetchOpt,
    {
      // Never absent — `setupTools` refuses this mode without it, so the `?? []`
      // here defaulted an unreachable path and read as a sanction for a drop.
      schemas,
      ...omitUndefined({ guidance: options.toolGuidance }),
    },
    logger,
  );
  const builtins = resolved.toolset;
  const toolSchemas = resolved.schemas;
  const frozenEnv = Object.freeze({ ...env });

  const executeTool: ExecuteTool = async (name, args, sessionId, messages, callOptions) => {
    // Handle builtins on the host (where SSRF-safe fetch lives) — EXCEPT
    // sandbox-only builtins (see SANDBOX_ONLY_BUILTINS), which execute
    // untrusted JS and must run inside the guest sandbox (Modal/Deno),
    // never on the host. They are delegated via RPC like custom tools;
    // the guest harness runs them directly.
    if (builtins.list()[name] && !SANDBOX_ONLY_BUILTINS.has(name)) {
      // LOGGED, because in this mode nothing else records it: the client sees a
      // `tool.called` only for a call it must run (`session/report.ts`), and a
      // host builtin it never runs. So a relay harness (tau2's) could not tell
      // whether the model used `think` before a write at all — every run read
      // as zero calls, whatever happened. The thought itself is transcript-gated.
      logger.info("Host builtin tool", {
        sid: sessionId,
        tool: name,
        ...(typeof args.thought === "string" ? transcriptField("thought", args.thought) : {}),
      });
      return executeToolCall(name, args, {
        toolset: builtins,
        env: frozenEnv,
        sessionId: sessionId ?? "",
        workflows: sessionWorkflows(sessionId),
        messages,
        ...modelsFor(sessionId),
        usage: deps.sessions.meter(sessionId ?? ""),
        turn: deps.sessions.turn(sessionId ?? ""),
        ...omitUndefined({ speech: sessionId ? deps.sessions.speech.of(sessionId) : undefined }),
        logger,
        signal: callOptions?.signal,
        timeoutMs: options.toolTimeoutMs,
      });
    }
    // Delegate custom tools (and run_code) to the isolate via RPC. Forward
    // `callOptions` (which carries `toolCallId`) — the relay executor needs it to
    // correlate the client's `tool_result`; dropping it makes every relayed
    // tool call fail with "invoked without a toolCallId" in pipeline mode.
    return rpcExecuteTool(name, args, sessionId, messages, callOptions);
  };
  return { executeTool, toolSchemas, toolGuidance: resolved.guidance };
}

/**
 * Self-hosted mode — in-process tool execution. A custom tool with the
 * same name as a builtin wins: the builtin is dropped from both dispatch
 * and schemas rather than emitting a duplicate schema name to the LLM.
 */
function setupSelfHostedTools(deps: ToolSetupDeps): ToolSurface {
  const { agent, options, env, logger, sessions, stateStore } = deps;
  const { clientTools } = deps;
  const sessionWorkflows = scopedWorkflows(deps);
  const builtinOpts = {
    ...omitUndefined({ fetch: options.fetch }),
    // The guest harness runs this path INSIDE the sandbox and provides the
    // real run_code executor, and `aai dev`/`aai start` pass a zero-permission
    // Deno one under AAI_RUN_CODE=deno; without one the builtin refuses.
    ...omitUndefined({ runCode: options.runCode }),
  };
  // Every source as a toolset, in precedence order: the agent's files, what
  // `agent()` and host steps attached (roster, MCP), then builtins LAST — so a
  // file shadows a builtin (`mergeBuiltinSurface` drops and logs it).
  const agentSets = agentToolsets(agent);
  const customSchemas = agentToolsToSchemas(agentSets);
  const builtins = mergeBuiltinSurface(agent, builtinOpts, { schemas: customSchemas }, logger);
  const toolsets = [...agentSets, builtins.toolset];
  const toolSchemas = builtins.schemas;

  const frozenEnv = Object.freeze({ ...env });

  const modelsFor = sessionModels(deps);

  /**
   * `ctx.send` → client `custom_event`, with the wire caps enforced here —
   * this is the single point where a tool's send becomes a client frame now
   * that the runtime runs in-guest (the old guest→host `client/send` relay,
   * which held these checks, is gone). The decision itself is
   * `decideClientEvent` (`aai/sdk/client-event.ts`), shared with the
   * `createToolContext` double so a spec cannot assert a send this drops.
   *
   * **An UNSERIALIZABLE payload is dropped the same way, not thrown.**
   * `JSON.stringify` throws on a cycle or a `BigInt` and returns `undefined` for
   * a function — and this runs INSIDE the tool body, on the tool's own stack, so
   * a throw here failed the whole tool call: the model was told the tool failed
   * and whatever state it had already mutated was reported as a failure, for a
   * fire-and-forget notification the doc above says is droppable. Both sibling
   * stringify sites (`../_state-sync.ts`, the event log) catch for exactly this
   * reason.
   *
   * **Every drop is LOGGED, including the two caps.** `ToolContext.send`'s doc
   * has always promised "dropped (with a warning log)" and the two cap checks
   * were bare `return`s — so the case an author actually hits, a payload that
   * grew past 64 KB, was the one with no signal anywhere: nothing on the wire,
   * nothing in the log, and a `sent` array in their spec that recorded it.
   */
  const sendToClient = (emitter: SessionEmitter, event: string, data: unknown): void => {
    const decision = decideClientEvent(event, data);
    if ("drop" in decision) {
      logger?.warn?.(clientEventDropMessage(event, decision.drop));
      return;
    }
    emitter.emit({ type: "custom.emitted", event, data });
  };

  /**
   * Push the agent's projected state to the client when it changed. The
   * decision (project, compare, cap) lives in `../_state-sync.ts`; this is the
   * wiring and the logging.
   */
  const projections = toProjectionList(agent.syncState);
  const stateSync = projections.length > 0 ? createStateSync(projections) : undefined;
  const syncStateToClient = (
    emitter: SessionEmitter | undefined,
    sessionId: string,
    syncOptions?: { force?: boolean },
  ): void => {
    if (!(emitter && stateSync)) return;
    const result = stateSync(stateStore.syncSession(sessionId), syncOptions);
    if (result.push) {
      emitter.emit({ type: "state.updated", state: result.state });
      return;
    }
    if (result.reason === "failed") {
      logger?.warn?.(`syncState projection failed: ${result.detail}`);
    } else if (result.reason === "too-large") {
      logger?.warn?.(`syncState projection is ${result.bytes} bytes; not sent`);
    }
  };

  const executeTool = createToolDispatcher(toolsets, async (toolset, call) => {
    const { name, args, messages } = call;
    const sid = call.sessionId;
    /**
     * Resolved per send, never captured at dispatch. A tool call routinely
     * outlives the socket that issued it (it may run for the whole tool
     * timeout, and a session survives a disconnect through the resume grace
     * window), so by the time it sends, `emitters` may hold the RESUMED
     * connection's emitter under the same id — captured, both sends below went
     * to the superseded socket instead. For `syncState` that is worse than a
     * dropped frame: the push records the projection as delivered
     * (`lastSent` in _state-sync.ts, keyed by the state object the resume
     * shares), so the next unchanged projection is skipped and the
     * reconnected client stays stale with no further push coming.
     */
    const liveEmitter = (): SessionEmitter | undefined => sessions.emitter(sid);
    const watchDialogs = (view: SlotStore): SlotStore =>
      sessions.dialogs(sid)?.watchTool(view) ?? view;
    // A `"client"` entry is answered by the page: this is the wait for its
    // `tool_result`, which the executor binds only for such an entry, after the
    // toolset's gate. Its deadline is the entry's own.
    const callId = call.options?.toolCallId;
    const run = () =>
      executeToolCall(name, args, {
        toolset,
        ...omitUndefined({
          clientCall:
            callId === undefined
              ? undefined
              : (signal: AbortSignal) => clientTools.wait(sid, callId, signal),
        }),
        env: frozenEnv,
        // Timed by the session's dialogs, so a deadline re-armed after a gated
        // tool's move opens at the send rather than at the settle.
        slots: watchDialogs(stateStore.viewFor(sid)),
        sessionId: sid,
        // Read when the call STARTS, like the meter below: the session built
        // its scoped client once, and a resume holds a new one.
        workflows: sessionWorkflows(sid),
        messages,
        // Resolved when the call STARTS, like the meter: the session's own keys.
        ...modelsFor(sid),
        // Resolved when the call STARTS rather than captured at setup: the
        // meter belongs to the session, and a resume mints a new one.
        usage: sessions.meter(sid),
        // Read when the call STARTS, like the meter: the turn the model is
        // answering has already committed by the time its tools run.
        turn: sessions.turn(sid),
        speech: sessions.speech.of(sid),
        logger,
        // The frame exists so a throw is VISIBLE — see `onUncaught`. `fatal`
        // there means the SESSION is over, which neither of its two arms is.
        onUncaught: (message) =>
          liveEmitter()?.emit({ type: "error.reported", code: "tool", message, fatal: false }),
        timeoutMs: options.toolTimeoutMs,
        // Always defined: `ctx.send` is a no-op when no socket holds the id
        // (the same shape a missing sink produced before), and binding it
        // late is what lets a resumed client receive it.
        send: (event, data) => {
          const emitter = liveEmitter();
          if (emitter) sendToClient(emitter, event, data);
        },
        // Turn cancellation (barge-in/reset/stop) unblocks the tool await.
        signal: call.options?.signal,
      });
    try {
      return await run();
    } finally {
      // Both in `finally` so a throwing tool still publishes and stores what it
      // changed before it failed — a half-applied mutation the UI is not showing
      // is worse than one it is, and the same goes for one nothing stored.
      syncStateToClient(liveEmitter(), sid);
      // Re-arm the deadline of every dialog this call moved — the one move no
      // session event carries. After the push (whose `state.updated` a dialog
      // may itself move on, re-arming there) and before the awaited flush, so
      // a stale timer cannot fire into the gap.
      sessions.dialogs(sid)?.afterTool();
      // THE COMMIT POINT, and it is awaited. `slot.update` is synchronous by
      // contract, so it cannot await a write of its own; this is where a tool
      // call's mutations reach the backend, once per changed slot rather than
      // once per mutation. Fire-and-forget here would drop exactly the writes a
      // crash is supposed to preserve. It never rejects — see `flush`.
      await stateStore.flush(sid);
    }
  });
  /**
   * Forced, and only for a session that ALREADY has state — i.e. a resume, or a
   * reconnect onto hydrated values. A brand-new session has nothing to show.
   *
   * `store.has` is what says which: it is true once a slot has been written or
   * hydrated, which is the same question `stateMap.has(sid)` used to answer.
   */
  const pushStateSnapshot = (sessionId: string, emitter: SessionEmitter): void => {
    if (!(stateSync && stateStore.has(sessionId))) return;
    syncStateToClient(emitter, sessionId, { force: true });
  };

  /**
   * The hook commit. The emitter is read AT CALL TIME for the reason
   * `liveEmitter` is inside a tool call: a session survives a disconnect through
   * the resume grace window, so the emitter under this id may be the resumed
   * connection's by now.
   *
   * Never rejects — `flush` does not, and the push is synchronous — so the
   * emitter can call it fire-and-forget.
   */
  const commitSessionState = async (sessionId: string): Promise<void> => {
    syncStateToClient(sessions.emitter(sessionId), sessionId);
    await stateStore.flush(sessionId);
  };

  return {
    executeTool,
    toolSchemas,
    toolGuidance: builtins.guidance,
    pushStateSnapshot,
    commitSessionState,
  };
}

/**
 * Pick the tool path: RPC-backed sandbox mode when the relay PAIR is provided.
 *
 * **Half a pair is REFUSED, because it used to select the other mode silently.**
 * `RuntimeOptions.toolSchemas` has always documented itself "required when
 * `executeTool` is provided", and what a lone half got was `setupSelfHostedTools`:
 * `createRuntime({ executeTool })` answered `{"error":"Unknown tool: …"}` to every
 * call, relay never invoked and `toolSchemas` empty, so the model was told it had
 * no tools; a lone `toolSchemas` was discarded in favour of `agent.tools`. Both are
 * a mis-wiring in OUR code (the pair is `@internal`, reached only from
 * `../server/host-mode.ts` and the platform harness), so a construction throw naming the
 * absent option is the one failure a caller can act on — `../server/host-mode.ts` already
 * turns it into a handshake rejection quoting it. A discriminated union on
 * `RuntimeOptions` was the candidate and is worse at both ends: it rejects a bag
 * built through `omitUndefined` (this repo's idiom widens both fields to
 * `| undefined`, matching neither arm — a compile error on a CORRECT site), and it
 * guards neither boundary that really carries them, the CLI wrapper's
 * `Record<string, unknown>` and the platform's stored JSON.
 */
export function setupTools(deps: ToolSetupDeps): ToolSetup {
  const { executeTool, toolSchemas } = deps.options;
  // `toolSchemas: []` is a legal relay with no tools, so the test is PRESENCE.
  if (Boolean(executeTool) !== Boolean(toolSchemas)) {
    throw new Error(
      `createRuntime: the relay pair is \`executeTool\` + \`toolSchemas\`, and \`${executeTool ? "toolSchemas" : "executeTool"}\` is absent. Pass both (\`toolSchemas: []\` for a relay with no tools) or neither.`,
    );
  }
  return executeTool && toolSchemas
    ? setupSandboxTools(deps, executeTool, toolSchemas)
    : setupSelfHostedTools(deps);
}

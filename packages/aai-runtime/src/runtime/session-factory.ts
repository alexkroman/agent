// Copyright 2025 the AAI authors. MIT license.
/**
 * Building ONE session: everything `createRuntimeWithSeams` wires a new
 * `ServerSession` with — its controls, its transport, its core, and the state
 * and event-log bookends — over the runtime-scoped collaborators it is handed.
 */

import { invariant } from "@alexkroman1/aai/internal";
import type { AgentConfig } from "@alexkroman1/aai/manifest";
import { omitUndefined } from "@alexkroman1/aai/utils";
import type { WorkflowClient } from "@alexkroman1/aai/workflow-api";
import type { Logger } from "../logger.ts";
import { providerKeysOf, refusalOf, withProviderKeys } from "../providers/client-credentials.ts";
import {
  composeSessionGreeting,
  createResumeFindings,
  createSessionCore,
  createTurnCounter,
  type ServerSession,
  type SessionDirectory,
} from "../session/index.ts";
import type { ClientToolBroker } from "../tools/index.ts";
import type { TransportCallbacks } from "../transports/types.ts";
import { sessionKeyResolver } from "../workflow/client-session.ts";
import { type RunNotifier, withNotify } from "../workflow/notify.ts";
import { openSessionWiring } from "./session-controls.ts";
import { openSessionMemory } from "./session-memory.ts";
import { attachSessionState, type RuntimeSessionState } from "./session-state.ts";
import { attachSessionStream } from "./session-stream.ts";
import type { SystemPromptResolver } from "./system-prompt.ts";
import type { setupTools } from "./tools.ts";
import type { createTransportFactory, SessionBuildOpts } from "./transport.ts";
import type { HostRuntimeOptions } from "./types.ts";

export type SessionFactoryDeps = {
  agent: HostRuntimeOptions["agent"];
  env: HostRuntimeOptions["env"];
  agentConfig: AgentConfig;
  logger: Logger;
  sessionState: RuntimeSessionState;
  sessions: SessionDirectory;
  systemPrompts: SystemPromptResolver;
  buildTransport: ReturnType<typeof createTransportFactory>;
  tools: Pick<
    ReturnType<typeof setupTools>,
    "executeTool" | "toolSchemas" | "pushStateSnapshot" | "commitSessionState"
  >;
  clientTools: ClientToolBroker;
  /** Relay (host) mode's tool-result hook, when this runtime relays tools. */
  relayToolResult: HostRuntimeOptions["onToolResult"];
  /** What a session's memory and recall read — shared with the route table. */
  recall: Omit<Parameters<typeof openSessionMemory>[0], "sessionId" | "prompt" | "slots">;
  /** The runtime's `ctx.workflows`, scoped per session below; absent for an agent with none. */
  workflows: WorkflowClient | undefined;
  /** Watches the runs a tool asked to be told about — `workflow/notify.ts`. */
  notifier: RunNotifier | undefined;
  /** The runtime's provider env, whose keys a session's own credentials replace. */
  providerEnv: Record<string, string>;
};

/** The runtime's `createSession`, over its runtime-scoped collaborators. */
export function createSessionFactory(
  deps: SessionFactoryDeps,
): (sessionOpts: SessionBuildOpts) => ServerSession {
  const { agent, env, agentConfig, logger, sessionState, sessions, tools } = deps;
  // `agent({ workflowKey })`, resolved per session: whose runs a keyless start
  // files and `"session"` reads — the same key the run builtins resolve.
  const sessionKey = sessionKeyResolver(agent, env);

  return function createSession(sessionOpts) {
    // A resume under this id (same key, new socket) reclaims its tool state —
    // cancel the sweep the previous session's stop() scheduled.
    sessionState.sweeps.cancel(sessionOpts.id);
    // The committed-turn count: `ctx.turn` for a tool, and `turn` on the
    // context a resolver or guardrail is handed — so it exists BEFORE the
    // wiring that builds that context.
    const turns = createTurnCounter();
    // Everything one session is wired with before its transport exists — the
    // event emitter and its hooks, the dialogs that address the prompt, the
    // token meter and the guardrails. See `session-controls.ts`.
    const { dialogs, personas, emitter, usage, guardrails, slots } = openSessionWiring({
      agent,
      env,
      sessionId: sessionOpts.id,
      client: sessionOpts.client,
      state: sessionState,
      prompt: deps.systemPrompts,
      limits: agentConfig.usageLimits,
      transport: () => transport,
      logger,
      speech: sessions.speech.of(sessionOpts.id),
      turns,
      ...omitUndefined({ commitSessionState: tools.commitSessionState }),
    });
    // The client's own keys in place of the runtime's — ONE object for the
    // session's life, so `tools.ts` memoizes its models on it.
    const keys = providerKeysOf(sessionOpts.credentials);
    const providerEnv =
      keys === undefined ? deps.providerEnv : withProviderKeys(deps.providerEnv, keys);
    const wiring = {
      sink: sessionOpts.client,
      emitter,
      meter: usage,
      turns,
      // Scoped to THIS session once, here, and read per tool call by id
      // (`tools.ts`), as the meter and the turn count are.
      workflows: withNotify(deps.workflows, deps.notifier, sessionOpts.id, sessionKey),
      providerEnv,
      // A gated tool moves a dialog through the call's own slot view; this is
      // how the executor times that write and re-arms the deadline it moved.
      dialogs,
    };
    const releaseWiring = sessions.claimWiring(sessionOpts.id, wiring);

    // Late-bound: callbacks are built before the ServerSession, filled in below.
    let core: ServerSession | null = null;
    function bindCore(): ServerSession {
      // An invariant rather than a validation: `core` is this closure's own
      // local, filled in below and readable by nobody else, so a null here is a
      // mis-ordering in THIS function and never anything a caller did.
      invariant(core !== null, "session.core.bound");
      return core;
    }

    // A flat forward: what a report MEANS — a `tool.called` the transport
    // already ran versus one it needs run — is the session core's decision,
    // read off the transport's own `capabilities` (`../session/core.ts`).
    const callbacks: TransportCallbacks = {
      report: (event) => bindCore().report(event),
      onAudioChunk: (bytes) => bindCore().onAudioChunk(bytes),
      onReplyStarted: (replyId) => bindCore().onReplyStarted(replyId),
    };

    // What this resume recovered; must exist BEFORE the transport, and
    // `session/resume-found.ts` owns the decision `skipGreeting` becomes.
    const findings = createResumeFindings();
    const { id, skipGreeting, resumed } = sessionOpts;
    // Before the transport, which reads the greeting `sessionContext` answered.
    const memory = openSessionMemory({
      ...deps.recall,
      sessionId: id,
      prompt: dialogs.prompt,
      // The SAME slot view the hooks and resolvers read (`session-controls.ts`).
      slots,
    });
    const transport = deps.buildTransport({
      sessionOpts: {
        ...sessionOpts,
        providerEnv,
        // THE one place the greeting is decided — see `SessionGreeting`.
        greeting: composeSessionGreeting({ skipGreeting, resumed, findings, memory, agentConfig }),
      },
      // The THUNK, not its value: a transport that can resolve per turn does,
      // and one that cannot resolves it once (see `transport.ts`).
      systemPrompt: () => dialogs.prompt.resolve(),
      callbacks,
      guardrails,
      usage,
      ...omitUndefined({ dialogTurn: dialogs.turnKnobs, personaTurn: personas.turnKnobs }),
      ...omitUndefined({ personaInterruption: personas.interruption }),
    });

    core = createSessionCore({
      id: sessionOpts.id,
      agent: sessionOpts.agent,
      client: sessionOpts.client,
      emitter,
      agentConfig,
      executeTool: tools.executeTool,
      toolSchemas: tools.toolSchemas,
      transport,
      logger,
      ...omitUndefined({ onToolResult: deps.relayToolResult }),
      clientTools: deps.clientTools,
      turns: wiring.turns,
    });

    // Hydration in, reclamation out — `attachSessionState` owns both orderings
    // and why they are here rather than in `ws-handler`.
    attachSessionState(core, {
      state: sessionState,
      sessionId: sessionOpts.id,
      emitter,
      // Both claims come off together: they are one session's hold on one id, and
      // releasing only the sink would leave a `ctx.send` from a straggling tool
      // call resolving an emitter whose socket is gone.
      release: () => {
        // The dialog deadlines come off here too: a pending timer keeps the
        // event loop alive and would fire into a session already swept.
        dialogs.stop();
        return releaseWiring();
      },
      pushStateSnapshot: tools.pushStateSnapshot,
      findings,
    });

    // The event log's own bookends — `session-stream.ts`, which also
    // restores the client's prior sessions (`memory`) beside a resume's own log.
    attachSessionStream(core, {
      stream: sessionState.stream,
      sessionId: sessionOpts.id,
      resumed: sessionOpts.resumed === true,
      findings,
      memory,
      refused: refusalOf(sessionOpts.credentials),
    });

    return core;
  };
}

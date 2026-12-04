// Copyright 2026 the AAI authors. MIT license.
/**
 * The studio coding agent's chat surface — served by the guest harness on
 * its PUBLIC tunnel endpoint (`POST /studio/chat`), mirroring how voice
 * sessions connect directly to a deployed agent's sandbox. The browser
 * talks to this sandbox, not to the platform host; the host only brokers
 * the URL (`POST /studio/projects/:project/session`) and serves the
 * guest→host RPCs (workspace sync, chat persistence, builds).
 *
 * The agentic loop runs HERE, in the tenant's own container, on the CALLER'S
 * OWN AssemblyAI key — delivered by `studio/session-init` over the
 * authenticated control channel, never platform-owned. The agent itself is an
 * ordinary `agent()` definition (`studio/agent.ts`) run by the SDK's
 * `createTextAgent`; what this module owns is the HTTP surface, the turn gate,
 * and one turn's delivery and settle. The chat surface's
 * bearer is a separate per-session token the broker mints alongside the
 * session and hands to both this guest and the browser: the tunnel URL is
 * public, and without auth anyone holding it could burn the caller's key
 * and edit their workspace. The token — not the key — is what the browser
 * re-presents on every turn, so no long-lived credential ever crosses the
 * public surface (browser sessions authenticate to the PLATFORM with a
 * Supabase session, and never hold the AssemblyAI key at all).
 *
 * CORS is open (`*`) — the studio page's origin differs per deployment and
 * the bearer, not the origin, is the access control (no cookies exist
 * here).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { errorMessage } from "@alexkroman1/aai";
import {
  ASSEMBLYAI_LLM_API_KEY_ENV,
  BodyTooLargeError,
  readBody,
} from "@alexkroman1/aai/host-internal";
import { omitUndefined } from "@alexkroman1/aai/utils";
import { verifyBearer } from "aai-guest-core/auth";
import { hostRequest } from "aai-guest-core/rpc";
import type { HarnessBundleAccess, StudioSession } from "aai-guest-core/types";
import { convertToModelMessages, type LanguageModel, type UIMessage } from "ai";
import { createStudioAgent, STUDIO_TOOL_TIMEOUT_MS } from "./agent.ts";
import { typecheckWorkspaceDir } from "./build.ts";
import { compactMessages, needsCompaction } from "./compaction.ts";
import { CORS_HEADERS, sendJson } from "./http.ts";
import { STUDIO_TOOL_LABELS } from "./tools.ts";
import { createTurnPolicy } from "./turn-continue.ts";
import { DRAINING_CODE, isDraining, trackTurnWork } from "./turn-drain.ts";
import {
  createWorkspaceCheckpointer,
  MUTATING_TOOLS,
  SYNC_RPC_TIMEOUT_MS,
  settleTurn,
} from "./turn-settle.ts";
import {
  deliverTurn,
  enterTurn,
  TURN_IN_FLIGHT_CODE,
  TURN_IN_FLIGHT_STATUS,
} from "./turn-stream.ts";
import { snapshotWorkspace } from "./workspace-fs.ts";
import type { TypecheckFn } from "./write-diagnostics.ts";

/** Matches the host store's whole-conversation byte cap (4 MB). */
const MAX_CHAT_BODY_BYTES = 4_000_000;

export type StudioChatDeps = HarnessBundleAccess & {
  /** Test seam. Defaults to the gateway model on the session's caller key. */
  model?: LanguageModel;
  /**
   * Test seam for the post-write type check. Defaults to
   * {@link typecheckWorkspaceDir} — a real `tsc --noEmit` spawn, which is
   * exactly right in a sandbox and wrong in a unit test: it is by far the
   * slowest thing a scripted turn does, so a suite running it under parallel
   * load times out on the compiler rather than on anything under test.
   */
  typecheck?: TypecheckFn;
};

/** Run one coding-agent turn, streaming the UI message stream to `res`. */
async function runTurn(
  session: StudioSession,
  deps: StudioChatDeps,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  let body: string;
  try {
    body = (await readBody(req, MAX_CHAT_BODY_BYTES)).toString("utf-8");
  } catch (err) {
    // Over the cap is a 413, answered once the upload has arrived rather than
    // by destroying the socket — the reader's own doc says why.
    sendJson(res, err instanceof BodyTooLargeError ? 413 : 400, { error: errorMessage(err) });
    return;
  }
  let messages: UIMessage[];
  try {
    const parsed = JSON.parse(body) as { messages?: unknown };
    if (!Array.isArray(parsed.messages)) throw new Error("messages must be an array");
    messages = parsed.messages as UIMessage[];
  } catch (err) {
    sendJson(res, 400, { error: errorMessage(err) });
    return;
  }

  // A closed browser tab must stop the LLM stream and in-flight tools.
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });

  // Wall clock, not just steps: the step cap says nothing about how long a
  // user waits, and turns were reaching fifteen minutes (turn-budget.ts). And a
  // bare narration must not be able to end a turn the agent's own plan says is
  // unfinished — see turn-continue.ts for the loop condition that makes that
  // possible and the three ways out of the force. One reducer decides both.
  const turnPolicy = createTurnPolicy();

  // Persist the conversation as it stands BEFORE the turn runs, so a guest
  // that dies mid-turn still leaves the user's prompt and the history behind
  // it. Without this the settle in `onFinish` was the only writer, and a
  // killed first turn erased the whole transcript.
  void hostRequest("studio/persist-chat", { messages }, SYNC_RPC_TIMEOUT_MS).catch(
    (err: unknown) => {
      console.error(`studio chat: failed to persist inbound messages: ${errorMessage(err)}`);
    },
  );

  const checkpointWorkspace = createWorkspaceCheckpointer(session);
  // The workspace type check the agent's post-write diagnostics run on. Handed
  // down as a FUNCTION: `createStudioAgent` builds the one shared checker over
  // it (see there for why there must only be one).
  const typecheck: TypecheckFn = deps.typecheck ?? (() => typecheckWorkspaceDir(session.dir));

  // The coding agent, as an ordinary `agent()` definition — see
  // studio/agent.ts. The SDK owns request assembly from here: model
  // resolution, the builtins, the tool executor and its `ctx`, the per-call
  // deadline, the reserved final answering step, and tool-call repair (which
  // matters here because the studio model regularly emits a whole source file
  // inside a JSON string and breaks the parse).
  // The PLATFORM's runtime (the image's `node_modules`), loaded only here: the
  // coding agent is the harness's own agent, and a static import would put a
  // runtime copy in every guest, agent mode included — where the only runtime
  // is the one the user's bundle carries (`packages/aai-guest/CLAUDE.md`).
  // `createHostTextAgent` is `createTextAgent` with the turn typed as the whole
  // AI SDK result: `deliverTurn` pipes its UI-message stream, which the public
  // `TextTurnResult` slice does not carry.
  const { createHostTextAgent, estimateMessageTokens } = await import(
    "@alexkroman1/aai-runtime/internal"
  );
  const chat = createHostTextAgent({
    agent: createStudioAgent(session, {
      loadBundle: deps.loadBundle,
      executeTool: deps.executeTool,
      typecheck,
    }),
    // `ctx.env` stays EMPTY while the caller's key resolves the model: the
    // coding agent's tools have no business reading a credential, and the
    // providerEnv split is exactly the seam that says so.
    env: {},
    providerEnv: { [ASSEMBLYAI_LLM_API_KEY_ENV]: session.apiKey },
    ...omitUndefined({ model: deps.model }),
    sessionId: `${session.scope}/${session.project}`,
    toolTimeoutMs: STUDIO_TOOL_TIMEOUT_MS,
  });

  const result = chat.stream({
    messages: await convertToModelMessages(messages, { ignoreIncompleteToolCalls: true }),
    signal: abort.signal,
    // Checkpoint after any step that touched the filesystem — see
    // createWorkspaceCheckpointer for why this is not left to onFinish.
    onStepFinish: ({ toolCalls, finishReason }) => {
      if (toolCalls?.some((call) => MUTATING_TOOLS.has(call.toolName))) checkpointWorkspace();
      // The silent stop, named. Since ai@7.0.70 a step's tool calls run ONLY
      // when it finished `stop` or `tool-calls`
      // (`isToolExecutionAllowedFinishReason`), so any other reason drops
      // them with no tool result — and no tool result ends the turn. From
      // outside that is indistinguishable from the agent deciding it was
      // done, which is exactly the report we could not diagnose: "it just
      // stops". `length` means the output ceiling (maxOutputTokens, see
      // studio-limits.ts) was hit mid-call.
      if (finishReason !== "stop" && finishReason !== "tool-calls") {
        console.error(
          `studio chat: step ended ${finishReason} — ${toolCalls?.length ?? 0} tool call(s) dropped unexecuted, turn ends here`,
        );
      }
    },
    // Alongside the agent's own step cap, never instead of it.
    stopWhen: [() => turnPolicy.expired()],
    // A long repair loop accumulates bulky tool results (tsc dumps, build
    // logs) — one per attempt. Without this the raised step cap would just
    // trade a step-cap failure for a context-overflow one.
    prepareStep: async ({ messages: stepMessages }) => {
      // The runtime's estimator is memoized per message object, so re-measuring
      // the whole conversation each step costs only the messages that are new.
      const base = needsCompaction(stepMessages, estimateMessageTokens)
        ? await compactMessages(chat.model, stepMessages, estimateMessageTokens)
        : stepMessages;
      // The deadline notices and the keep-going force all write `toolChoice`,
      // and their order is the behaviour — decided in one tested place.
      return turnPolicy.prepare(base, stepMessages);
    },
  });

  // The stream carries its own failures now — see studio/turn-stream.ts for
  // what a silently truncated turn looked like before it did.
  const { failure } = await deliverTurn(result, res, {
    headers: CORS_HEADERS,
    originalMessages: messages,
    // Fires on finish AND on client abort — either way the workspace edits
    // and the settled conversation reach the host's stores. A failure is
    // logged, never fatal: losing one snapshot must not kill the reply.
    onFinish: ({ messages: updated }) => {
      // Behind any in-flight checkpoint, so the TURN-COMPLETE sync lands last.
      // Tracked, so a shutdown drain waits for it (turn-drain.ts).
      void trackTurnWork(
        settleTurn(session, updated, snapshotWorkspace, checkpointWorkspace),
      ).catch((err: unknown) => {
        console.error(`studio chat: failed to settle turn: ${errorMessage(err)}`);
      });
    },
    toErrorText: errorMessage,
  });
  if (failure !== undefined) {
    // The client was told in-band; this is the operator-side record.
    console.error(`studio chat: turn stream failed: ${errorMessage(failure)}`);
  }
}

/**
 * The harness's HTTP hook for `/studio/*` — returns true when the request
 * was claimed. Wired into `createServerForRuntime`'s `request` option.
 */
export function handleStudioRequest(
  session: StudioSession | null,
  deps: StudioChatDeps,
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  method: string,
): boolean {
  if (!(url === "/studio/chat" || url === "/studio/tools")) return false;
  if (method === "OPTIONS") {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return true;
  }
  if (!session) {
    sendJson(res, 409, { error: "No studio session loaded — re-open the project" });
    return true;
  }
  if (!verifyBearer(req.headers.authorization, session.chatToken)) {
    sendJson(res, 401, { error: "Unauthorized" });
    return true;
  }
  if (url === "/studio/tools") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "Method not allowed" });
      return true;
    }
    sendJson(res, 200, {
      tools: Object.entries(STUDIO_TOOL_LABELS).map(([name, label]) => ({ name, label })),
    });
    return true;
  }
  if (method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return true;
  }
  // A draining guest holds the claim for good (turn-drain.ts), so the 423
  // below would tell the tab another tab is busy — and a busy guest is one the
  // client waits on. 409 is the client's "re-broker" (resilient-fetch.ts),
  // which is the right answer for a sandbox about to be terminated.
  if (isDraining()) {
    sendJson(res, 409, { error: "This sandbox is shutting down", code: DRAINING_CODE });
    return true;
  }
  // One claim on the workspace at a time per guest: a project has one sandbox
  // and every tab posts its own whole-conversation view, so a second concurrent
  // turn interleaves workspace edits and its settle erases the first turn. The
  // same claim is what a mid-turn `studio/session-init` fails to take, which is
  // what stops it deleting the tree under this turn (see studio/turn-stream.ts).
  const release = enterTurn();
  if (!release) {
    sendJson(res, TURN_IN_FLIGHT_STATUS, {
      error: "This project is already running a turn",
      code: TURN_IN_FLIGHT_CODE,
    });
    return true;
  }
  // Released by whichever comes first: the response closing, or the turn
  // settling. Liveness over strictness — the turn promise only resolves once
  // the body has DRAINED, so a client that opens a turn and stops reading
  // would otherwise lock this project's chat out for the life of the sandbox.
  // The residual overlap is a settle (`onFinish` → sync + persist) still
  // running as the next turn starts, which its own inbound persist follows.
  //
  // This is also what keeps the composer's own queue working: it dispatches
  // the next follow-up the moment the client observes the stream end, which is
  // strictly after this response closed here — so back-to-back queued turns
  // are never refused as concurrent (25 in a row, measured).
  res.on("close", release);
  // Tracked past the claim's release: a client abort closes the response
  // before the turn reaches its settle, and a drain must still wait for both.
  void trackTurnWork(runTurn(session, deps, req, res))
    .catch((err: unknown) => {
      const message = errorMessage(err);
      console.error(`studio chat: turn failed: ${message}`);
      if (!res.headersSent) sendJson(res, 500, { error: message });
      else res.destroy();
    })
    .finally(release);
  return true;
}

// Copyright 2026 the AAI authors. MIT license.
/**
 * A reply's tool calls: the step budget, the execution, and where the result
 * lands.
 *
 * Split out of `core.ts` at the 500-line cap, along a seam that file's
 * own header already named — it says the session owns "reply lifecycle,
 * conversation history, idle timeout, and tool-step enforcement", and this is
 * the last of the four. What stays behind is everything about the TURN; what
 * moves here is everything about one CALL inside it.
 *
 * The two properties worth reading before touching this:
 *
 * - **A result is bound to the reply that ISSUED the call**, by object identity.
 *   A barge-in or reset swaps in a fresh reply object mid-call, and the settling
 *   result must land in the now-orphaned one — writing it into the current
 *   reply's `pendingTools` would either hang the turn (an S2S provider waits for
 *   a result it never asked for) or mis-route it.
 * - **The step budget refuses rather than truncates.** Past `maxSteps` the call
 *   is answered with a failure telling the model to speak, so the turn ends with
 *   an answer instead of silence. See the `maxSteps` row in the SDK guide for why
 *   the cap and the forced final answer are one mechanism.
 */

import type { Message } from "@alexkroman1/aai";
import { serializeToolFailure, toolCompletedBody } from "@alexkroman1/aai/host-internal";
import type { AgentConfig } from "@alexkroman1/aai/manifest";
import { errorMessage } from "@alexkroman1/aai/utils";
import type { Logger } from "../logger.ts";
import { runToolCall, type ToolCallContext, toolResultMessage } from "../tools/index.ts";
import type { SessionEmitter } from "./emitter.ts";

/** What the model is told when a reply's tool calls pass `maxSteps`. */
const MAX_STEPS_REFUSAL = "Maximum tool steps reached. Please respond to the user now.";

/** One settled tool call, awaiting the flush that hands it to the transport. */
export type PendingTool = { callId: string; result: string };

/** The mutable per-reply state a tool call reads and writes. */
export type ReplyToolState = {
  currentReplyId: string | null;
  pendingTools: PendingTool[];
  toolCallCount: number;
  abort: AbortController;
  flushedAwaitingContinuation: boolean;
};

/** What one session's tool-step runner needs from the session around it. */
export type ToolStepDeps = {
  sessionId: string;
  agentConfig: AgentConfig;
  /**
   * What the call runs against — the shared core's context
   * (`../tools/run-tool-call.ts`). Its `recordToolResult` is required here:
   * every settled call appends its own result to the live conversation, so the
   * NEXT tool call of the reply reads what this one answered — the `"tool"` arm
   * of {@link Message}.
   *
   * Called beside every `tool.completed` emit below and with the SAME string
   * the event carries, which is what makes the live view and the one a resume
   * rebuilds out of that event stream (`event-history.ts`) the same
   * history rather than two nearly-equal ones.
   */
  toolCall: ToolCallContext & { recordToolResult: (message: Message) => void };
  /**
   * Which CONVERSATION is live — a counter the client's `reset` bumps. A call
   * that settles into a different conversation from the one it was issued in
   * neither records nor publishes its result. `reset` aborts the call, but the
   * aborted result still settles a few microtasks later: recording it put a
   * tool result from the dropped conversation into the fresh one (the next
   * call's `ctx.messages` read it), and its `tool.completed` landed after
   * `session.reset` in the log, where a resume rebuilds it into the new
   * conversation too (`core-cancel-race.test.ts`).
   */
  conversation: () => number;
  emit: SessionEmitter["emit"];
  log: Logger;
  /** True in relay/host mode, where the relay executor emits `tool.called` itself. */
  relayed: boolean;
};

/**
 * Run one tool call against `reply`, returning the promise the turn chain must
 * wait on — or `undefined` when nothing was started (the step budget refused it,
 * or the reply had already ended).
 *
 * @internal
 */
export function runToolStep(
  reply: ReplyToolState,
  call: { callId: string; name: string; args: Record<string, unknown> },
  deps: ToolStepDeps,
): Promise<void> | undefined {
  const { callId, name, args } = call;
  const { emit, log, agentConfig } = deps;
  // In relay/host mode the relay `executeTool` emits the `tool.called` frame
  // itself (keyed by callId), so emitting here too would duplicate it — a
  // duplicate the client RUNS twice, corrupting write state.
  if (!deps.relayed) emit({ type: "tool.called", toolCallId: callId, toolName: name, args });
  if (reply.currentReplyId === null) {
    log.warn("tool.called with no active reply", { sid: deps.sessionId, name });
    return undefined;
  }
  reply.flushedAwaitingContinuation = false;
  reply.toolCallCount++;
  const maxSteps = agentConfig.maxSteps;
  if (maxSteps !== undefined && reply.toolCallCount > maxSteps) {
    log.info("maxSteps exceeded; refusing tool call", {
      toolCallCount: reply.toolCallCount,
      maxSteps,
    });
    // ONE string for the model, the event and the history: the event says what
    // the model was told, and a resume rebuilds the history from the event.
    const refusal = serializeToolFailure(MAX_STEPS_REFUSAL);
    reply.pendingTools.push({ callId, result: refusal });
    emit(
      toolCompletedBody({
        toolCallId: callId,
        toolName: name,
        result: refusal,
        outcome: "refused",
      }),
    );
    deps.toolCall.recordToolResult(
      toolResultMessage({ result: refusal, toolName: name, toolCallId: callId }),
    );
    return undefined;
  }
  // Bound to the conversation this call was issued in — see `conversation`.
  const issuedIn = deps.conversation();
  const dropped = (): boolean => deps.conversation() !== issuedIn;
  const toolCall: ToolStepDeps["toolCall"] = {
    ...deps.toolCall,
    recordToolResult: (message) => {
      if (!dropped()) deps.toolCall.recordToolResult(message);
    },
  };
  return (async () => {
    try {
      // The call itself — coercion, the history snapshot, execution and the
      // recorded result — is `runToolCall`'s, the core the pipeline's tools run
      // through too. The reply's abort signal lets barge-in/reset/stop settle
      // the call.
      const { result, forModel } = await runToolCall(
        { name, args, toolCallId: callId, signal: reply.abort.signal },
        toolCall,
      );
      // Full result goes to the provider; the client `tool.completed` event is
      // capped by the wire schema (MAX_TOOL_RESULT_CHARS), so truncate it or the
      // client silently drops the whole message and the UI tool-call block stays
      // "pending" forever. The asymmetry is deliberate and it is the one thing
      // about the cap an author gets wrong — `warnOversizedResult` in
      // `tools/executor.ts` says so once per tool, since a result that arrives
      // here over the cap is re-sent to the provider on every later turn.
      //
      // The PROVIDER's copy renders record collections as rows; the event and
      // the history keep the tool's own.
      if (dropped()) return;
      reply.pendingTools.push({ callId, result: forModel });
      emit(toolCompletedBody({ toolCallId: callId, toolName: name, result }));
    } catch (err) {
      // What a rejection BECOMES is this transport's half: an S2S service
      // cannot be stopped mid-reply (the `fatalTool` capability), so a fatal
      // verdict and an executor failure alike answer the call with a failure
      // the model reads, and the history records it.
      if (dropped()) return;
      const message = errorMessage(err);
      reply.pendingTools.push({ callId, result: serializeToolFailure(message) });
      emit(
        toolCompletedBody({
          toolCallId: callId,
          toolName: name,
          result: message,
          outcome: "failed",
        }),
      );
      // The EVENT's string, not the provider's — see `recordToolResult`. The
      // two differ here (the provider gets `serializeToolFailure(message)`),
      // and it is the event a resume replays.
      deps.toolCall.recordToolResult(
        toolResultMessage({ result: message, toolName: name, toolCallId: callId }),
      );
    }
  })();
}

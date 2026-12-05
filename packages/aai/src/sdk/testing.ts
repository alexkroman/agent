// Copyright 2026 the AAI authors. MIT license.
/**
 * Test helpers for agent code (the `@alexkroman1/aai/testing` subpath).
 *
 * **Framework-agnostic on purpose.** Everything here returns a fake rather than
 * installing one — `createToolContext`'s `send` records into an array instead of
 * calling a mock library, and each `stub*` hands back a `restore` the caller
 * owns. So this module carries no test-runner dependency, a project on another
 * runner can still use all of it, and a spy can be passed IN wherever a spec
 * wants call-order assertions. The half that installs into vitest, including an
 * `install*` per fake that registers its own cleanup, is
 * `@alexkroman1/aai/testing/vitest`.
 *
 * **This module is the assembly point, not the implementation.** Each fake is a
 * function plus the shape of what it records, and lives in its own module beside
 * this one; what is here is the re-export surface and `stubReporter`. Reading
 * order, roughly by what a spec reaches for first:
 *
 * - `_testing-context.ts` — `createToolContext`, whose `ctx.speech` records into
 *   `ctx.said` (`_testing-session-speech.ts`).
 * - `testing-tools.ts` — `runTool` / `toolRunner`, a tool run by its DEF (the
 *   file's default export, or a speaker's `tools` entry), the second of those
 *   with the agent bound and its gates applied; `toolOf`, the lookup by the
 *   name the model calls; `testing-discovery.ts` — `deployedAgent`, which lowers a project's
 *   own FILES (`tools/`, `system-prompt.md`) onto its `agent.ts` default export
 *   the way the build does — the one function a spec needs.
 * - `_testing-tool-results.ts` — `expectToolOk` / `expectDialogOk`, unwrapping what a gated
 *   tool answered; `_testing-schema.ts` — what a tool's or workflow's input
 *   schema accepts, without reaching through `~standard`.
 * - `testing-delegate.ts` — `stubDelegate`, the same seam one loop up: what a
 *   SUBAGENT concluded, without running one.
 * - `_testing-step-fetch.ts`, `testing-gateway.ts`, `testing-generate.ts`,
 *   `testing-speech.ts`, `_testing-transcribe.ts`, `testing-uploads.ts`,
 *   `testing-client-inbox.ts`, `testing-client-transcript.ts` — the slots a step
 *   reaches through, each answered
 *   in memory.
 * - `testing-workflows.ts` — `createStubWorkflows`, and run snapshots and
 *   progress streams, for a page;
 *   `testing-workflow-ctx.ts` — `createWorkflowContext`, the `ctx` a workflow BODY
 *   takes, which nothing else can hand it.
 *
 * @module testing
 */

import { recordingSlot } from "./_testing-slot.ts";
import { publishStepInfoReader } from "./step-attempt.ts";
import { publishStepReporter } from "./step-report.ts";
import { DEFAULT_STEP_MAX_ATTEMPTS } from "./workflow-ctx-options.ts";

export { dialogRefusalPattern } from "./_dialog-refusal.ts";
export {
  createSlotStore,
  createToolContext,
  endSessionCalls,
  type SentEvent,
  type TestToolContext,
  type ToolContextOverrides,
} from "./_testing-context.ts";
// The `RouteContext` a spec hands an `agent({ routes })` handler, every field
// supplied — the route-side twin of `createToolContext`.
export {
  createRouteContext,
  type RouteContextOverrides,
} from "./_testing-route-context.ts";
export {
  parseSchemaInput,
  parseToolInput,
  schemaInputIssues,
  toolInputIssues,
} from "./_testing-schema.ts";
export {
  createRecordingSpeech,
  type RecordingSpeech,
  type SaidLine,
} from "./_testing-session-speech.ts";
export {
  type StubStepAnswer,
  type StubStepFetch,
  type StubStepRequest,
  stubStepFetch,
} from "./_testing-step-fetch.ts";
// The name a deployed agent registered a def under, by identity — what lets a
// reader take the def (typed) where it used to take the string.
export { toolNameOf } from "./_testing-tool-names.ts";
export {
  dialogResultSchema,
  expectDialogOk,
  expectDialogRefused,
  expectToolFailure,
  expectToolOk,
} from "./_testing-tool-results.ts";
export {
  type StubTranscribe,
  type StubTranscribeCall,
  type StubTranscribeFailure,
  type StubTranscribeLeg,
  type StubTranscribeOptions,
  stubTranscribe,
} from "./_testing-transcribe.ts";
// An AGENT's guardrail list, run by the runtime's own loop: first refusal wins,
// `""` accepts, a throw fails open and is reported.
export {
  type AgentGuardrailDirection,
  type AgentGuardrailJudgement,
  type JudgeAgentGuardrailsOptions,
  judgeAgentGuardrails,
} from "./testing-agent-guardrails.ts";
// A device answering `stepNotifyClient`, in memory.
export {
  type StubClientInbox,
  type StubClientInboxCall,
  type StubClientInboxOptions,
  stubClientInbox,
} from "./testing-client-inbox.ts";
// A client's durable conversation answering `stepClientTranscript`, in memory.
export {
  createTranscriptSession,
  type StubClientTranscript,
  type StubClientTranscriptAnswer,
  type StubClientTranscriptCall,
  type StubClientTranscriptReply,
  stubClientTranscript,
  type TranscriptSessionInput,
} from "./testing-client-transcript.ts";
export {
  type StubDelegate,
  type StubDelegateCall,
  type StubDelegateReply,
  type StubDelegateRoute,
  type StubDelegateScript,
  type StubStepDelegate,
  stubDelegate,
  stubStepDelegate,
} from "./testing-delegate.ts";
// The starter-spec invariants and the prompt↔builtin scan — six shipped specs
// each wrote the same three tests, and three the same 32-line scan.
export {
  type DeployedConfig,
  type DeployedStage,
  expectDeployable,
} from "./testing-deployable.ts";
// Every resting state of a dialog carries an instruction, either form.
export { expectDialogInstructed } from "./testing-dialog-instructed.ts";
export {
  deployedAgent,
  type ProjectFiles,
} from "./testing-discovery.ts";
// A subagent's guardrail, called as the runtime calls it — the one piece of a
// subagent a spec can test without a model.
export { eventsOf, isEvent } from "./testing-events.ts";
// One URL/method router for the global fetch AND the step fetch, one log.
export {
  type FetchRouteHandler,
  type FetchRouteHit,
  type FetchRouteRequest,
  type FetchRoutesOptions,
  type FetchRouteTable,
  routeHandlerOf,
  routeOf,
  type StubFetchRoutes,
  stubFetchRoutes,
} from "./testing-fetch-routes.ts";
export {
  type StubGateway,
  type StubGatewayCall,
  type StubGatewayOptions,
  type StubGatewayRoute,
  stubGateway,
  stubGatewayRoute,
} from "./testing-gateway.ts";
export {
  type StubGenerate,
  type StubGenerateCall,
  type StubGenerateReply,
  type StubGenerateRoute,
  type StubGenerateScript,
  stubGenerate,
} from "./testing-generate.ts";
export { runGuardrail } from "./testing-guardrail.ts";
// Twilio's Calls API answering `stepPlaceCall` / `stepCallStatus`, in memory.
export {
  type StubPlaceCall,
  type StubPlaceCallOptions,
  type StubPlaceCallRefusal,
  type StubPlacedCall,
  stubPlaceCall,
} from "./testing-place-call.ts";
export { expectPromptBuiltinsDeclared } from "./testing-prompt-builtins.ts";
// A source that yields chosen dice faces / indices, and fails when it runs out.
export { type ScriptedDraw, type ScriptedRandom, scriptedRandom } from "./testing-random.ts";
// A `ctx.workflows` that records starts and runs nothing — an eval's client.
export {
  createRecordingWorkflows,
  type RecordedSignal,
  type RecordedStart,
  type RecordingWorkflows,
  type RecordingWorkflowsOptions,
} from "./testing-recording-workflows.ts";
// One session event, envelope stamped, and an agent's `events` handlers driven
// with it — the two halves of a hook's unit spec.
export {
  type FiredEvent,
  fireEvent,
  type SessionEventFields,
  type SessionEventRest,
  sessionEvent,
} from "./testing-session-events.ts";
export {
  runSessionContext,
  runSessionEnd,
  type SessionContextOverrides,
  type SessionEndOverrides,
} from "./testing-session-hooks.ts";
// The three invariants of a slot's DECLARATION, asserted in one call.
export { expectSlotContract, type SlotContractOptions } from "./testing-slot-contract.ts";
export {
  STUB_SPEECH_PCM_BYTES,
  type StubSpeech,
  type StubSpeechCall,
  type StubSpeechOptions,
  stubSpeech,
} from "./testing-speech.ts";
export {
  runTool,
  type ToolBearingAgent,
  type ToolRunner,
  toolOf,
  toolRunner,
} from "./testing-tools.ts";
export {
  type StubUpload,
  type StubUploads,
  type StubUploadsOptions,
  type StubUploadWrite,
  stubUploads,
} from "./testing-uploads.ts";
// Driving a workflow BODY, which nothing else can do: its steps are ordinary
// functions a spec calls directly and its declaration is a value a spec reads,
// but the body takes a `ctx` only an engine constructs. Three templates
// hand-rolled one.
export {
  createWorkflowContext,
  type RecordedSleep,
  type RecordedStep,
  WORKFLOW_CONTEXT_NOW,
  type WorkflowContextOptions,
  type WorkflowContextRecorder,
} from "./testing-workflow-ctx.ts";
export {
  createRunSnapshot,
  createStubWorkflows,
  type RunSnapshotOverrides,
} from "./testing-workflows.ts";

/**
 * One chunk `stepEmit()` wrote, and the stream it went to.
 *
 * @sealed
 */
export type StubEmitted = {
  /** The stream named at the call site. */
  namespace: string;
  /** The value, exactly as the step passed it. */
  chunk: unknown;
};

/**
 * What {@link stubReporter} returns.
 *
 * @sealed
 */
export type StubReporter = {
  /** Every line `stepReport()` wrote, oldest first. */
  lines: string[];
  /** Every chunk `stepEmit()` wrote, oldest first. */
  emitted: StubEmitted[];
  /** Unpublish. Call it in an `afterEach` — see {@link stubReporter}. */
  restore: () => void;
};

/**
 * Answer `stepInfo()` for the step under test, so a body's RETRY branch is
 * reachable from a spec.
 *
 * A step that degrades on its last attempt has two paths and a spec could only
 * ever take one: outside a run `stepInfo()` answers `undefined`, which a body
 * reads as "not retrying". So the branch that exists precisely for the case that
 * goes wrong was the branch no test could enter — and it is the one whose
 * failure is quiet, since a body that mis-reads the ceiling degrades early on
 * every run and still returns an answer.
 *
 * ```ts
 * import { stubStepInfo } from "@alexkroman1/aai/testing";
 * import { onTestFinished, expect, test } from "vitest";
 *
 * declare function summarizeChapter(text: string): Promise<string>;
 *
 * test("falls back to the cheap model on the last attempt", async () => {
 *   const stub = stubStepInfo({ attempt: 3, maxAttempts: 3 });
 *   onTestFinished(stub.restore);
 *   expect(await summarizeChapter("…")).toContain("…");
 * });
 * ```
 *
 * `isLastAttempt` is DERIVED from the two numbers rather than accepted, for the
 * reason the real reader derives it: a fake that let a spec set `attempt: 1` and
 * `isLastAttempt: true` would let a body pass against a state no run can be in.
 *
 * Publishing REPLACES, so a spec that forgets to restore leaves this answering
 * the next file's steps — the same rule {@link stubReporter} follows, and the
 * same remedy.
 *
 * @public
 */
export function stubStepInfo(step: {
  /** 1-based. Defaults to 1. */
  attempt?: number | undefined;
  /** Defaults to whichever is larger of 3 (the SDK's own default) and `attempt`. */
  maxAttempts?: number | undefined;
  /** Defaults to `"step"`. */
  name?: string | undefined;
}): { restore: () => void } {
  const attempt = step.attempt ?? 1;
  const maxAttempts = step.maxAttempts ?? Math.max(DEFAULT_STEP_MAX_ATTEMPTS, attempt);
  const name = step.name ?? "step";
  publishStepInfoReader(() => ({
    name,
    key: `${name}#0`,
    attempt,
    maxAttempts,
    isLastAttempt: attempt >= maxAttempts,
  }));
  return { restore: () => publishStepInfoReader(undefined) };
}

/**
 * Capture what a step narrates and emits.
 *
 * `stepReport()` and `stepEmit()` both go through a published slot, and with nothing
 * published they fall back to the console — which is right for a step under test
 * that nobody is asserting on, and useless the moment the narration IS the
 * subject. It is for a step whose partial results are part of its contract: a
 * fan-out that emits each segment as it lands has a page depending on the shape
 * of those chunks, and nothing else in a spec can see them.
 *
 * The two are separated the way the streams are, so a spec asserting a chunk
 * never has to filter the sentences out of it.
 *
 * ```ts
 * import { stepEmit } from "@alexkroman1/aai/step";
 * import { stubReporter } from "@alexkroman1/aai/testing";
 * import { afterEach, expect, test } from "vitest";
 *
 * const reported = stubReporter();
 * afterEach(reported.restore);
 *
 * test("each segment is emitted as it lands", async () => {
 *   await stepEmit("transcript", { index: 0, text: "hello there" });
 *   expect(reported.emitted).toEqual([
 *     { namespace: "transcript", chunk: { index: 0, text: "hello there" } },
 *   ]);
 * });
 * ```
 *
 * Publishing REPLACES, so a spec that forgets to restore leaves this one
 * answering the next file's steps — the same rule {@link stubStepFetch} follows,
 * and the same remedy.
 *
 * @public
 */
export function stubReporter(): StubReporter {
  const lines: string[] = [];
  const emitted: StubEmitted[] = [];
  const { restore } = recordingSlot(
    publishStepReporter,
    (chunk, options) => ({ chunk, namespace: options?.namespace }),
    ({ chunk, namespace }) => {
      // The namespace is what tells the two apart, and it is the SAME test
      // `stepEmit()`'s own contract rests on: an absent one is the default
      // stream, which is `stepReport()`'s.
      if (namespace === undefined) lines.push(String(chunk));
      else emitted.push({ namespace, chunk });
    },
  );
  return { lines, emitted, restore };
}

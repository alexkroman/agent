// Copyright 2025 the AAI authors. MIT license.
/**
 * Frozen authoring example: `aai:testing` epoch 2.
 *
 * A spec as it was written against epoch 2: model and subagent fakes scripted
 * with `{ reply }` / `{ routes }` and SYNCHRONOUS function routes, a fake built
 * once and shared through `createToolContext({ model, desk })`, a tool run by
 * its def, and the readers a spec asserts through. It must keep compiling
 * against current source for as long as epoch 2 is advertised as supported.
 *
 * What epoch 3 moved, and why this file still compiles:
 *
 * - `StubGenerateRoute` and `StubDelegateRoute` (and the scripts holding them)
 *   now also accept a function answering a PROMISE. Every synchronous route
 *   below is still one of their arms.
 * - `StubGenerate` and `StubDelegate` gained a read-only `peakInFlight`. The
 *   fakes a spec passes as `model`/`desk` are `stubGenerate`/`stubDelegate`
 *   results, which carry it; only a hand-built `{ generate, calls }` literal
 *   would not — and `ToolContextOverrides.model` documents itself as taking a
 *   fake the spec BUILT with `stubGenerate`.
 */

import {
  type createRouteContext,
  createSlotStore,
  createToolContext,
  type dialogRefusalPattern,
  type dialogResultSchema,
  type endSessionCalls,
  type expectDialogOk,
  type expectDialogRefused,
  type expectSlotContract,
  type expectToolOk,
  type parseSchemaInput,
  type parseToolInput,
  type RouteContextOverrides,
  type runGuardrail,
  type runTool,
  type SaidLine,
  type SentEvent,
  type SlotContractOptions,
  type StubDelegate,
  type StubDelegateCall,
  type StubDelegateReply,
  type StubDelegateRoute,
  type StubDelegateScript,
  type StubGenerate,
  type StubGenerateCall,
  type StubGenerateReply,
  type StubGenerateRoute,
  type StubGenerateScript,
  type schemaInputIssues,
  stubDelegate,
  stubGenerate,
  type TestToolContext,
  type ToolBearingAgent,
  type ToolContextOverrides,
  type ToolRunner,
  type toolInputIssues,
  type toolNameOf,
  type toolOf,
  type toolRunner,
} from "../../../sdk/testing.ts";

const verdicts = ["yes", "no"];
const grade: StubGenerateRoute = (call: StubGenerateCall): StubGenerateReply => ({
  object: { score: verdicts.shift() ?? "yes", prompt: call.prompt },
});
const generateScript: StubGenerateScript = {
  routes: { "You grade documents.": grade, "You answer questions.": "The documented answer." },
};
const model: StubGenerate = stubGenerate(generateScript);

const findings = ["Rain on Tuesday.", "Clear on Wednesday."];
const research: StubDelegateRoute = (call: StubDelegateCall): StubDelegateReply => ({
  text: findings.shift() ?? `Nothing found for ${call.task}.`,
  steps: 3,
});
const delegateScript: StubDelegateScript = {
  routes: { researcher: research, "fact-checker": "Both claims check out." },
};
const desk: StubDelegate = stubDelegate(delegateScript);

const overrides: ToolContextOverrides = { model, desk };
export const ctx: TestToolContext = createToolContext(overrides);
export const sharedSlots: TestToolContext = createToolContext({
  slots: createSlotStore(),
  generate: { reply: () => "computed" },
  delegate: { reply: "done" },
});

export const asserted: readonly string[] = [
  ...model.calls.map((call: StubGenerateCall) => call.system ?? ""),
  ...desk.calls.map((call: StubDelegateCall) => call.subagent.name),
];

export const routeOverrides: RouteContextOverrides = {};
export const recorded: readonly (SaidLine | SentEvent)[] = [];
export type SlotContractOptionsAtEpoch2 = SlotContractOptions<unknown>;
export type ToolBearingAgentAtEpoch2 = ToolBearingAgent;
export type ToolRunnerAtEpoch2 = ToolRunner;

/** The value names the epoch promised, pinned by type so a removal is a compile error. */
export type PromisedValues = [
  typeof createRouteContext,
  typeof dialogRefusalPattern,
  typeof dialogResultSchema,
  typeof endSessionCalls,
  typeof expectDialogOk,
  typeof expectDialogRefused,
  typeof expectSlotContract,
  typeof expectToolOk,
  typeof parseSchemaInput,
  typeof parseToolInput,
  typeof runGuardrail,
  typeof runTool,
  typeof schemaInputIssues,
  typeof toolInputIssues,
  typeof toolNameOf,
  typeof toolOf,
  typeof toolRunner,
];

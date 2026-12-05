// Copyright 2025 the AAI authors. MIT license.
/**
 * Capability contract: `testing`.
 *
 * Testing a tool's `execute` in a user's own project: a `ToolContext` with
 * inert defaults and a recording `send`, the fakes its collaborators are driven
 * by (a model, a workflow client, a gateway), the three slots a step
 * body reaches through — the upload store, the HTTP `stepFetch` makes its
 * request with, and the synthesizer `stepSpeak` speaks through — and
 * `deployedAgent`, which is how a spec gets the def a DEPLOYED
 * agent runs when the project's tools are files rather than inline.
 *
 * Three families joined it, each because the same lines were being re-derived
 * in every project's specs rather than because the SDK grew a feature:
 *
 * - **The UNWRAPS.** A tool is run by its DEF (`runTool(theTool, …)`, a
 *   `toolRunner`'s `run(theTool, …)`), so what comes back is typed by the def's
 *   own `execute` — and `expectToolOk` / `expectDialogOk` subtract the
 *   `ToolFailure` arm from that type, unwrapping a dialog's envelope on the way.
 *   They THROW on a refusal quoting it, which is the half a cast cannot do:
 *   `(result as { result: Order }).result` reads `undefined` off a
 *   `ToolFailure` and fails several assertions later, with the sentence the
 *   dialog wrote about what has to happen first thrown away.
 * - **The schema pair, twice over.** A tool's `inputSchema` and a workflow's
 *   `input` are both Standard Schemas, and asking one what it accepts by hand
 *   means optional-chaining the schema, narrowing on `.issues` and casting
 *   `.value`. `parseToolInput` / `toolInputIssues` name the tool;
 *   `parseSchemaInput` / `schemaInputIssues` take the schema itself, which is
 *   what a workflow's `input` needs. Both are here rather than one, because the
 *   positive and negative cases want different answers — the parsed value, or
 *   the issues — and because `~standard` is a wire contract between the schema
 *   library and the SDK, not something a spec should be naming. Whether the
 *   vendor's `validate` is synchronous or async is exactly the detail a
 *   hand-rolled version gets wrong first.
 * - **`stubTranscribe`.** The fourth published slot, beside the upload store,
 *   `stepFetch` and the synthesizer. It answers AssemblyAI's four transcription
 *   endpoints in memory, and it can REFUSE by answering an HTTP status rather
 *   than by minting a `TranscribeError` — a fake that constructed the error
 *   would be asserting the retryable-vs-terminal classification the spec is
 *   trying to test.
 *
 * `installStubUploads`, `installStubStepFetch`, `installStubReporter`,
 * `installStubSpeech` and `installStubTranscribe` are the `/vitest` half of the
 * same five fakes: the fake plus `onTestFinished(restore)`, so the runner unwinds
 * it instead of a hand-kept `restores` array with an `afterEach` that splices it.
 *
 * Re-exported from `@alexkroman1/aai/testing` and its `/vitest` half — one
 * capability across two subpaths, because they are one promise to an author:
 * what is on the second is only the INSTALLATION of what is on the first, split
 * off so the test-runner dependency is opt-in.
 *
 * **It is the head of a FAMILY.** The fakes for workflows, devices, the network,
 * step slots, the deployed def and session events are `testing-workflow`,
 * `testing-client`, `testing-network`, `testing-steps`, `testing-deploy` and
 * `testing-events` — split off when this
 * contract reached 116 names, because each moves for a reason unrelated to a
 * tool's context and every move renumbered the one contract every template
 * spec imports. `aai-runtime`'s `testing-stubs` and `eval-stubs` doors mirror
 * `aai:testing`, which a mirror reads as the whole family
 * (`scripts/_api-contracts-staleness.mjs`).
 *
 * This file is not shipped and nothing imports it — it exists so
 * `pnpm check:api-contracts` can extract a report for this capability alone,
 * hash it, and hold it to a committed epoch. See `scripts/api-contracts.mjs`.
 */

export {
  // `createRouteContext(overrides?)`: the `RouteContext` a route handler's spec
  // hands in, every field supplied, beside `createToolContext`.
  createRouteContext,
  createSlotStore,
  createToolContext,
  dialogRefusalPattern,
  dialogResultSchema,
  endSessionCalls,
  expectDialogInstructed,
  expectDialogOk,
  expectDialogRefused,
  // `toolNameOf(def)` beside `toolOf`; `expectSlotContract` asserts the three
  // invariants of a slot's DECLARATION in one call.
  expectSlotContract,
  // The inverse of `expectToolOk`, pinning a refusal by its `reason`.
  expectToolFailure,
  expectToolOk,
  parseSchemaInput,
  parseToolInput,
  type RouteContextOverrides,
  runGuardrail,
  runTool,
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
  schemaInputIssues,
  stubDelegate,
  stubGenerate,
  type TestToolContext,
  type ToolBearingAgent,
  type ToolContextOverrides,
  type ToolRunner,
  toolInputIssues,
  toolNameOf,
  toolOf,
  toolRunner,
} from "../../sdk/testing-barrel.ts";

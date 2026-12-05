// Copyright 2025 the AAI authors. MIT license.
/**
 * The AAI voice-agent SDK — the AUTHORING surface, and only that.
 *
 * ## What you import from here
 *
 * | Declaring | Use |
 * | --- | --- |
 * | the agent | {@link agent} — one object; {@link AgentDef} documents every field and default, {@link AgentParams} which combinations are legal |
 * | a tool | {@link tool} — but a tool is a FILE: `tools/<name>.ts` default-exporting one IS the tool `<name>`, and `agent({ tools })` is a compile error |
 * | session state | {@link sessionSlot} — a typed named slot; `slot.tool()` reads it, `slot.updateTool()` writes it, `slot.projected` shows it to the browser |
 * | conversation order | {@link dialog} — a tool declared `when` simply does not run outside those states |
 * | work that outlives the call | {@link workflow} — journaled, resumable; {@link workflowApp} for an agent whose front door is a form |
 * | a second tool loop | {@link speaker}, reached with `ctx.delegate` |
 * | who is speaking | {@link roster} — `speaks: true` entries the session hands the caller between, with `handoff` |
 * | the default pipeline, spelled out | {@link assemblyAIPipeline}; {@link assemblyAIS2s} opts into speech-to-speech instead |
 *
 * ```ts
 * import { agent, sessionSlot } from "@alexkroman1/aai";
 *
 * // `sync: true` is what the browser sees; the prompt is system-prompt.md.
 * export const cart = sessionSlot("cart", () => ({ items: [] as string[] }), {
 *   view: (c) => ({ count: c.items.length }),
 *   sync: true,
 * });
 *
 * export default agent({ name: "Storefront" });
 * ```
 *
 * With no provider fields that runs the all-AssemblyAI STT → LLM → TTS
 * pipeline on one `ASSEMBLYAI_API_KEY`. Set any subset of `stt`, `llm`, `tts`
 * to swap a stage; the rest keep the default.
 *
 * **Three primitives here run a defined process, and they are not
 * interchangeable.** A {@link dialog} gates a CONVERSATION — what the agent may
 * say or do next, across turns. A {@link procedure} runs ONE UNIT OF WORK inside
 * a single tool call. A {@link workflow} runs DURABLY, outliving the session.
 *
 * ## Everything else is on a subpath, chosen by WHO READS IT
 *
 * | Subpath | Reach for it when |
 * | --- | --- |
 * | `@alexkroman1/aai-runtime/testing`, `@alexkroman1/aai-runtime/testing/vitest` | any test file — the pure fakes and readers (`createToolContext`, `runTool`, `runWorkflow`) from the first, every `install*` and the eval suites from the second; they re-export this package's `/testing` and `/testing/vitest` |
 * | `@alexkroman1/aai/stt`, `/llm`, `/tts`, `/s2s` | picking a provider for a pipeline stage |
 * | `@alexkroman1/aai/step`, `/step-errors` | writing a step inside a workflow |
 * | `@alexkroman1/aai/workflow-api` | calling a deployed agent from a page, a script or a cron job |
 * | `@alexkroman1/aai/tools` | calling `fetchJson`/`webSearch`/`visitWebpage` from your own tool code |
 * | `@alexkroman1/aai/utils` | small helpers written inside a tool body |
 * | `@alexkroman1/aai/ffmpeg` | running ffmpeg from a step |
 * | `@alexkroman1/aai-runtime` | self-hosting the Node runtime |
 * | `@alexkroman1/aai/protocol`, `/manifest`, `/internal` | framework internals; not covered by semver |
 *
 * A `workflows/*.ts` body is the one file that reads from two of these: the
 * declaration and its `…Of<typeof def>` readings are here, the step vocabulary
 * is `/step`.
 *
 * ## The membership rule
 *
 * A name is on the root when an `agent.ts`, a tool module or a `workflow()`
 * body NAMES it. A name that a narrower subpath OWNS is re-exported here only
 * when it is one of:
 *
 * 1. **A type (or catalog) a root signature is spelled in** — the stage types
 *    `AgentDef` names, `LlmSpec`, `AssemblyAIGatewayModel`, the voice catalog,
 *    the three `…Of<typeof def>` readings, `ToolFailure` and the helpers a tool
 *    body calls beside it — so an author never needs a second import to write
 *    down what `agent()`, `tool()` or `workflow()` asked for.
 * 2. **A MODE preset** — `assemblyAIPipeline` and `assemblyAIS2s`, the two
 *    configurations that pick a session mode. A factory that swaps ONE stage
 *    (`assemblyAITts`, `assemblyAIStt`, `llm`, every vendor's) stays on its
 *    stage subpath; `agent({ voice, llm: "<model id>" })` covers the
 *    AssemblyAI stages without one.
 *
 * Nothing else crosses: `/utils`' formatters are read by a page or a step,
 * `/step` by a step, `/workflow-api` by a caller outside the agent. The
 * narrower subpath keeps every name it re-exports here and keeps owning its
 * capability.
 *
 * @module
 */

// biome-ignore-all lint/performance/noReExportAll: barrel file by design

/**
 * Civil dates and clock times — the strings a tool argument carries, and the
 * arithmetic on them that must not go through the host's time zone.
 */
export * from "./sdk/calendar.ts";

// By NAME: that module also declares `MAX_DB_RESULT_ROWS`, a framework budget
// on `@alexkroman1/aai/internal` — a cap the DRIVER enforces, which no
// `agent.ts` names. Tool code reaches no database at all; the `Db` it bounds is
// the runtime's own.

// The constraint `ctx.step` puts on a name, so a helper that forwards a name to
// `ctx.step` checks its caller's literal the same way.
export type { StepName } from "./sdk/_workflow-ctx-literal.ts";
/** `agent({ clientInbox })` defaults for `WS /inbox`. See `sdk/agent-client-inbox.ts`. */
export type { AgentClientInbox, ClientInboxOptions } from "./sdk/agent-client-inbox.ts";
/** `route()`'s door checks and a thrown `routeError(400, "…")`: `sdk/agent-route-helpers.ts`. */
export {
  type ApiKeyRouteOptions,
  apiKeyRoute,
  type RouteDef,
  RouteError,
  route,
  routeError,
  type ValidatedRouteRequest,
} from "./sdk/agent-route-helpers.ts";
/**
 * `agent({ routes })` — the app's own JSON endpoints under `/api`, as open as the
 * server serving them (`sdk/agent-routes.ts`); `clientRunsRoutes()` is a ready-made pair.
 */
export {
  type AgentRoutes,
  type RouteContext,
  type RouteHandler,
  type RouteRequest,
  type RouteResponse,
  type RouteResponseOptions,
  routeResponse,
} from "./sdk/agent-routes.ts";
/**
 * The two `agent()` fields that bracket a SESSION rather than a turn —
 * `sessionContext` before its first model call, `onSessionEnd` after it stops.
 * Declared beside `types.ts` at its source-length cap; see
 * `sdk/agent-session-lifecycle.ts`.
 */
export type {
  AgentSessionLifecycle,
  SessionContext,
  SessionContextArgs,
  SessionEndContext,
} from "./sdk/agent-session-lifecycle.ts";
/**
 * The signed BRIEF a placed call carries to the session that answers it — what
 * `stepPlaceCall({ brief })` puts on the call and `readCallBrief(call, secret)` reads
 * back; `readCallBrief`/`signCallBrief` are the same two halves unbound.
 */
export {
  CALL_BRIEF_CHUNK_CHARS,
  CALL_BRIEF_SECRET_ENV,
  type CallBrief,
  MAX_CALL_BRIEF_PROMPT_CHARS,
  readCallBrief,
  signCallBrief,
} from "./sdk/call-brief.ts";
export * from "./sdk/client-runs-routes.ts";
// A tool the connected browser page answers — `useClientTool` in `aai-ui`.
export { type ClientToolDef, clientTool } from "./sdk/client-tool.ts";
// `agent()` / `tool()` and the three-arm `AgentParams` union behind them.
export * from "./sdk/define.ts";
/**
 * The dialog statechart — next to `agent()`/`tool()` because it is how a guided
 * agent declares what it may do NEXT, which is authoring rather than an
 * optional utility. Its machine comes from `xstate`, which an author imports
 * directly; nothing here re-exports it.
 */
export * from "./sdk/dialog.ts";
export * from "./sdk/generate.ts";
/**
 * Per-reply metrics, folded — what an `events: { "metrics.collected" }` hook
 * hands its frames to, and `MetricsCollectedEvent`, the frame itself.
 */
// The MCP declaration an `agent.ts` writes. The client that reads it is
// `withMcpTools` on `@alexkroman1/aai-runtime` — this package opens no sockets.
// Exported here rather than through `sdk/types.ts`, which is at its length cap.
export {
  MCP_SERVER_KEY_RE,
  MCP_TOOL_PREFIX,
  type McpResolvable,
  type McpResolveContext,
  type McpServerConfig,
  type McpServers,
  type McpServerUrl,
  mcpToolName,
} from "./sdk/mcp-config.ts";
export * from "./sdk/metrics-collector.ts";
// What `requireEnv` throws, so a tool's `onError` can make only that throw
// fatal — `instanceof MissingEnvError`, or `fatalOnMissingEnv`.
export { MissingEnvError } from "./sdk/missing-env-error.ts";
export { codeMatches, hashCode, mintDigitCode } from "./sdk/one-time-code.ts";
/**
 * The other machine: one unit of WORK inside a tool call, where a flow is where
 * a CONVERSATION is. On the root beside it because an author reaching for one
 * needs to see the other to pick correctly.
 */
export * from "./sdk/procedure.ts";
// The envelope and the field types the event map is spelled in ride the root for
// the map's sake; `/protocol` owns them (a name on both belongs to the narrower).
export type { SessionEventMeta } from "./sdk/protocol-event-meta.ts";
// The one preset that belongs next to `agent()` rather than behind a provider
// subpath: it IS the recommended configuration, and requiring three more
// imports to reach it is what made the wrong mode the easy one.
export * from "./sdk/providers/assemblyai-pipeline.ts";
/**
 * The gateway model ids `agent({ llm })` is written against — the same
 * forgotten-export defect as `AssemblyAITtsVoice` below, one field over.
 *
 * `AgentParams.llm` accepts this type (a bare id routes through the AssemblyAI
 * LLM Gateway on the key every agent already has), so `llm: "some-model"`
 * autocompletes the gateway's ids. Autocomplete, not a guard: the known half is
 * GENERATED from what `/v1/models` advertises and the type is OPEN
 * (`"gpt-5" | … | (string & {})`), so a model shipped after this release
 * still compiles and still runs.
 *
 * `@alexkroman1/aai/llm` keeps it too — that is where an explicit
 * `llm({ provider: "assemblyai", model })` stage is written. `LlmSpec` is the
 * whole type of that `llm` field (and of `speaker({ llm })` and
 * `ctx.generate({ llm })`), here for the same reason: a helper that forwards
 * one names it.
 */
export type { AssemblyAIGatewayModel, LlmSpec } from "./sdk/providers/llm/llm.ts";
/**
 * S2S is opt-in now that the pipeline is the default mode, so the opt-in
 * descriptor lives next to `agent()` too.
 *
 * By NAME rather than `export *`: that module also exports
 * `ASSEMBLYAI_S2S_KIND` and `ASSEMBLYAI_S2S_API_KEY_ENV`, which an `agent.ts`
 * never writes — the descriptor sets the kind, and credentials resolve
 * server-side. Those two, and the `*_KIND`/`*_API_KEY_ENV` constants of the
 * other provider modules, are on `@alexkroman1/aai/host-internal` with
 * the `resolve*Settings` helpers that read them.
 */
export { type AssemblyAIS2sOptions, assemblyAIS2s } from "./sdk/providers/s2s/assemblyai.ts";
/**
 * The four stage descriptor types and the base they narrow.
 *
 * `AgentDef` names all four in its own signature, so an author annotating a
 * stage — a helper that builds one, a config assembled across files — had to
 * import them from up to four provider subpaths to write down a type this
 * barrel already publishes the consumer of. They were FORGOTTEN exports here:
 * declared in the rollup because `AgentDef` references them, exported by
 * nothing, so the shipped authoring guide's own `agent()` signature block
 * named types no import path on this page could supply.
 *
 * The four stage types stay on their own subpaths too — that is where the
 * factory producing one lives — so each still BELONGS to its stage capability
 * under the rule that a name published on both `.` and a narrower subpath is
 * the narrower one's. `ProviderDescriptor` is the exception and left them: one
 * interface had four reference pages, and the base all four narrow spans every
 * stage, so the root is the narrowest thing that can own it.
 *
 * `ProviderCredentialOptions` is here for the same reason. Every provider
 * options interface on all four stages extends it, so no one stage owns it,
 * and the root is again the narrowest place it fits.
 */
export type {
  LlmProvider,
  ProviderCredentialOptions,
  ProviderDescriptor,
  S2sProvider,
  SttProvider,
  TtsProvider,
} from "./sdk/providers.ts";
/**
 * Randomness over a SOURCE rather than the global — the shapes a tool body
 * wants, taking `ctx.random` so that what a tool produced is something a spec
 * can state rather than bound.
 */
export * from "./sdk/random.ts";
/**
 * DECLARING a workflow, and the three types a DECLARATION is read back through.
 *
 * `workflow()` is on the root barrel because declaring one sits beside declaring
 * a tool: an author writes both in `agent.ts`. Everything about the RUN it
 * starts — the option bags, the snapshot union, its guard, the wait cap — is on
 * `@alexkroman1/aai/workflow-api`, whose reader is a page, a script, or a tool
 * annotating a result, and the barrel's membership test is exactly that.
 *
 * `WorkflowClient` stays because `ToolContext.workflows` names it.
 *
 * **The three `…Of<typeof def>` readings are on BOTH, and the root is where an
 * author meets them** (rule 1 above). A body in `workflows/` annotates its
 * parameter with {@link WorkflowInputOf} — the ONE annotation that is not
 * optional, since a hand-written parameter is contravariant and a body
 * disagreeing with its own schema compiles. {@link WorkflowRunOf} is what a
 * `*_status` TOOL holds, and it is spelled in {@link WorkflowOutputOf}, so the
 * third travels with it; a page reaches all three on `/workflow-api` too, which
 * still OWNS the capability.
 *
 * What a BODY is written against joins it, because that is authoring too:
 * {@link WorkflowContext} (an author annotates a body's second parameter with it),
 * the three option bags its methods take, and {@link DEFAULT_STEP_MAX_ATTEMPTS}.
 * Those replaced the Workflow DevKit's `"use step"` /
 * `"use workflow"` directives and its `sleep`/`defineHook` imports — the engine
 * lives in this repo now, so the durability an author reaches for is a method on
 * `ctx` rather than a package this SDK had to track the surface of.
 */
/**
 * Reading a credential off `ctx.env`.
 *
 * On the root barrel rather than `/utils` because it takes a `ToolContext` and
 * is written inside a tool body, which is the root's own membership test — and
 * because the failure it exists to prevent (a `TypeError` on an undeclared
 * variable, serialized to the model, apologised for out loud) is one an author
 * should not have to find a subpath to avoid.
 */
export { fatalOnMissingEnv, requireEnv } from "./sdk/require-env.ts";
/**
 * `roster()` and the `handoff`/`delegate` contract: one list of speakers, the
 * ones that `speaks` handed the CALL, the rest handed a TASK. By NAME rather
 * than `export *`: the module also exports the slot key and the dialog binding,
 * which are `@internal`.
 */
export {
  DELEGATE_TOOL_NAME,
  HANDOFF_TOOL_NAME,
  type HandoffOptions,
  type HandoffResult,
  type Roster,
  roster,
  type SpeakerPosition,
} from "./sdk/roster.ts";
/**
 * Standard Schema acceptance — the two an author names, and the SPEC they are
 * written in terms of.
 *
 * `StandardSchemaV1` and its result/issue types are the ecosystem spec that
 * `tool()`, `ctx.generate`, `step()` and `workflow()` all accept. They used to be
 * reachable from those signatures without being on any authoring subpath, which
 * made them OWNERLESS to the capability contracts: their bodies were hashed in
 * eight capabilities at once. They are on the root now and owned by the
 * `standard-schema` capability alone — a vendor-neutral type an author may name
 * when writing a helper that accepts any schema.
 */
export type {
  InferSchemaOutput,
  StandardSchemaIssue,
  StandardSchemaResult,
  StandardSchemaV1,
  ToolInputSchema,
} from "./sdk/schema.ts";
/**
 * Which phone call a `WS /phone` session is — the carrier, its call id and the
 * stream's custom parameters — read from `ctx.sessionId`. A CLAIM by the far end.
 */
export { type SessionCall, sessionCall } from "./sdk/session-call.ts";
/**
 * Which device a session belongs to, read from `ctx.sessionId` — how a tool hands
 * a run the id `stepNotifyClient` reaches that device by after the call.
 */
export { requireSessionClient, sessionClientId } from "./sdk/session-client.ts";
/** End this session from a tool, after the current reply is spoken — `end_call`. */
export { type EndSessionOptions, endSession } from "./sdk/session-end.ts";
export type {
  AgentTranscriptRecovery,
  AnySessionEvent,
  ClientEventMap,
  ClientEventSender,
  RestoredToolCall,
  SessionErrorCode,
  SessionEvent,
  SessionEventBody,
  SessionEventMap,
  SessionEventType,
  ToolOutcome,
} from "./sdk/session-event-map.ts";
export type {
  SessionEventContext,
  SessionEventHandler,
  SessionEventHandlers,
} from "./sdk/session-events.ts";
/**
 * Where a session's client is — `sessionContext`'s `location`, else the socket's
 * `?location=` — read from `ctx.sessionId`; the place `google_places` and
 * `open_meteo` default to. A CLAIM, never verified; personal data.
 */
export { sessionClientLocation } from "./sdk/session-location.ts";
/**
 * The phone number a session's client reported (`?phone=`), E.164, read from
 * `ctx.sessionId` — a CLAIM by the client, never verified; see its doc.
 */
export { sessionClientPhone } from "./sdk/session-phone.ts";
// Session state's typed seam — next to `agent()`/`tool()` because it is how a
// multi-file agent reads and writes its own state, not an optional utility.
export * from "./sdk/session-slot.ts";
export * from "./sdk/session-speech.ts";
/**
 * The two names a slot's own signatures mention, and only those.
 *
 * By NAME rather than `export *`: that module also holds the storability check
 * and the detached store, which are `@internal` — and an `@internal` name on a
 * public subpath is what `check:api-contracts` refuses, correctly, since it would
 * sit in an author's autocomplete beside `sessionSlot`.
 */
export type { SlotHolder, SlotStore, StateProjection } from "./sdk/session-state.ts";
/**
 * The IANA time zone a session's client reported (`?tz=`, sent by aai-ui from
 * the browser), canonical, read from `ctx.sessionId` — a CLAIM by the client.
 */
export { sessionClientTimeZone } from "./sdk/session-time-zone.ts";
/**
 * `speaker()` and the `ctx.delegate` contract — one definition for a second
 * voice, run OFF the line by `ctx.delegate` (a tool loop with its own context
 * window) or put ON it by a roster's `handoff`.
 */
export * from "./sdk/speaker.ts";
// Resolving what a caller SAID to one of the things a tool holds — the
// never-guess contract, on the root barrel because it is written in a tool body
// beside `toolFailure`, which it returns.
export * from "./sdk/spoken.ts";
/**
 * The OUTBOUND half: data as the words a TTS voice reads correctly — speech,
 * not formatting (`format.ts`'s four are for a page) — then one-time codes a
 * caller reads back, whose read-back is `spokenDigits` (`sdk/one-time-code.ts`).
 */
export * from "./sdk/spoken-render.ts";
/**
 * A signed webhook verified the Standard Webhooks way, or a route that only runs
 * for one. Every export is public. See `sdk/standard-webhook.ts`.
 */
export * from "./sdk/standard-webhook.ts";
/**
 * The `T | ToolFailure` union's control flow, beside the guard and the
 * constructor it belongs with: a tool body writes all three. Its own statement
 * because `tool-failure-flow.ts` imports `sdk/utils.ts`, so re-exporting it
 * from there would close a cycle.
 */
export { failable, orFail } from "./sdk/tool-failure-flow.ts";
/**
 * The zod fields those two share: a rule declared where the MODEL reads it,
 * rather than discovered by being refused after it has already committed.
 */
export * from "./sdk/tool-fields.ts";
/**
 * How a tool call ended and what it answered, read off its `tool.completed` —
 * the parse, the failure test and the dialog envelope in one call.
 */
export { type ToolCompletedView, toolOutcomeOf } from "./sdk/tool-outcome.ts";
export * from "./sdk/types.ts";
/**
 * The utilities written INSIDE a tool body — all fifteen of them, which is
 * `@alexkroman1/aai/utils` minus the five whose reader is not a tool body:
 * `decodeHtmlEntities` and the four narration formatters (`formatBytes`,
 * `formatDuration`, `countWords`, `plural`), which a step and a `client.tsx`
 * both reach for and which are therefore reachable ONLY on that subpath.
 *
 * **The rule is that the two lists agree for everything else**, because the
 * split they used to describe was not one anybody could apply: `safeJsonParse` was here and
 * `isRecord` — the guard you call on what it returns — was not, so a tool body
 * needing both wrote two import lines for one line of helpers, and templates
 * routed around it by taking the root's own names off `/utils` instead. That
 * subpath's membership is a BUILD property (zero-zod, so the CLI can import it
 * on every invocation), which is a fact about its graph rather than a statement
 * about who reads it; nothing on it fails this barrel's own membership test.
 *
 * The narrower subpath stays, because it is what the CLI and the platform
 * import — and because a tool body reaching for one helper should not have to
 * name the root. Neither the slug contract nor the framework's wire helpers are
 * involved either way: those left `sdk/utils.ts` for `@alexkroman1/aai/internal`.
 */
export {
  createKeyedLock,
  errorDetail,
  errorMessage,
  INSTRUCTION_KEY,
  instructionOf,
  isRecord,
  isToolFailure,
  isToolRefusal,
  type KeyedLock,
  type KeyedLockOptions,
  KeyedLockTimeoutError,
  omitUndefined,
  pushCapped,
  responseErrorMessage,
  safeJsonParse,
  stripInstruction,
  type ToolFailure,
  type ToolRefusal,
  type ToolRefusalReason,
  toolFailure,
  toolRefusal,
  type WithInstruction,
  withInstruction,
  withLock,
} from "./sdk/utils.ts";
export {
  DEFAULT_STEP_MAX_ATTEMPTS,
  // Deliberately no `isWorkflowSuspend`: a wait hands back a promise that never
  // settles, so a suspension cannot reach a `catch` (`workflow-replay-suspend.ts`).
  // `describeRun(def, run)`: the one spoken line about a run, which a route
  // handler answers beside the `workflow_status` builtin — written in `agent.ts`'s
  // own vocabulary (`WorkflowDef.describeRun`).
  describeRun,
  // `ctx.poll`'s option bag and what it resolves with: named in `WorkflowContext`.
  type PollFirstWait,
  type PollOptions,
  type PollResult,
  // `ctx.sayOnClient`'s notice, likewise named in `WorkflowContext`.
  type SayOnClientNotice,
  type SleepOptions,
  type StepOptions,
  // The schema-bearing halves of the two option bags above. A type a public
  // signature names must be reachable from the barrel that publishes it, and
  // `ctx.step`/`ctx.waitFor` each take one in their validating overload.
  type StepSchemaOptions,
  type WaitForOptions,
  type WaitForSchemaOptions,
  type WorkflowClient,
  // What a workflow BODY is handed. An author annotates a body's second
  // parameter with it, which is the membership test this barrel applies.
  type WorkflowContext,
  // What `workflow({ input, output })` answers before `.body(fn)` — the two-phase
  // declaration an `agent.ts` writes to keep `typeof def` out of the body's cycle.
  type WorkflowDeclaration,
  type WorkflowDef,
  // `workflow({ onFailure })` — written in the same literal as `run`.
  type WorkflowFailureContext,
  type WorkflowFailureHandler,
  type WorkflowFailureHook,
  // The three `…Of<typeof def>` readings of a declaration — see above. Also on
  // `/workflow-api`, which owns the capability.
  type WorkflowInputOf,
  type WorkflowOutputOf,
  type WorkflowRunOf,
  workflow,
} from "./sdk/workflow.ts";
// How long `signalRun` holds a payload for a wait the run has not reached: an
// `agent.ts` names it when its `onSessionEnd` signals the run it started
// (`{ holdMs: DEFAULT_SIGNAL_HOLD_MS * 2 }`), which is the root's test. Also on
// `/workflow-api`, where a caller outside the agent sizes its own hold.
export { DEFAULT_SIGNAL_HOLD_MS } from "./sdk/workflow-options.ts";

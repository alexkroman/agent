// Copyright 2026 the AAI authors. MIT license.
/**
 * `@alexkroman1/aai/host-internal` — the SDK internals the HOST RUNTIME needs.
 *
 * `@alexkroman1/aai-runtime` is a separate package, so the modules it shares
 * with the SDK have to cross a package boundary. They are not authoring API and
 * carry no semver promise: an `agent.ts` names none of them, and the runtime
 * is the only consumer.
 *
 * Why not `./internal`: that subpath is deliberately ZOD-FREE, and three of
 * these (`EMPTY_PARAMS`, `isConvertibleSchema`, `toToolJsonSchema`) are the
 * schema-conversion helpers, which import zod by construction. Widening
 * `./internal` to fit them would silently delete a documented invariant, so the
 * host support surface gets its own name instead.
 *
 * Like `./internal`, this is on `NON_AUTHORING_SUBPATHS` — no capability, no
 * epoch, and no TypeDoc page.
 */

// The one object `runFfmpeg`, `probeMedia` and `transcodeUpload` spawn through,
// so a spec can hand them a fake child instead of a binary. `installStubFfmpeg`
// on `@alexkroman1/aai-runtime/testing/vitest` is that swap; it is declared on
// the runtime because the SDK's own `/testing/vitest` is `sdk/`, which may not
// reach `host/` (`sdk-host-boundary`).
export { type FfmpegChild, ffmpegProcess } from "./host/_ffmpeg-spawn.ts";
export { asDispatcher, type PinnedRequestInit, pinnedFetch } from "./host/_undici.ts";
// Two host-side helpers the guest harness needs BEFORE (or without) a runtime:
// the harness holds no copy of `aai-runtime` — it drives the agent through the
// runtime its bundle carries — so what it uses on its own lives here.
export { constantTimeEquals, isBlankSecret, parseBearer } from "./host/bearer.ts";
// The size-capped body readers, for the same reason: the workflow API, the
// guest studio's surfaces and the platform each carried a copy, and the
// studio's could not import the runtime's.
export {
  BODY_CLOSED_MESSAGE,
  BodyTooLargeError,
  readBody,
  readStreamCapped,
} from "./host/body-readers.ts";
export {
  RUN_CODE_NO_OUTPUT,
  RUN_CODE_OUTPUT_MAX_CHARS,
  RUN_CODE_REFUSAL,
  RUN_CODE_TIMEOUT_MS,
  type RunCodeExecutor,
  runCodeTruncationNote,
} from "./host/builtin-run-code.ts";
export {
  type BuiltinToolOptions,
  type ResolvedBuiltins,
  resolveAllBuiltins,
  SANDBOX_ONLY_BUILTINS,
  type ToolDefRecord,
} from "./host/builtin-tools.ts";
// The capped child-process runner under `@alexkroman1/aai/coding-tools`. Here
// rather than on that subpath because its reader is the FRAMEWORK: the guest
// harness spawns npm, the CLI bundler and the workspace test run through it,
// and each of those decides for itself whether a killed child is a failure or
// an annotated line. It carries no semver promise, and an `agent.ts` names none
// of it.
//
// `RunCappedOptions` rides with it because `runCapped` NAMES it: a type a
// published signature references and no subpath exports is one a consumer can
// pass and cannot write, which `check:api-nameable` fails on. The edit matcher
// and the workspace grep are deliberately NOT here — they are what
// `createCodingTools` is built from, nothing outside that module imports them,
// and a name published in anticipation of a consumer is a surface with no
// reader.
export {
  outputWithKillNote,
  type RunCappedOptions,
  runCapped,
  type SpawnCappedResult,
} from "./host/coding-spawn.ts";
// `createCodingTools`' budgets and default descriptions: the studio's coding
// agent quotes and extends them; an author overrides through `descriptions`.
export {
  BASH_TIMEOUT_MAX_MS,
  BASH_TIMEOUT_MS,
  CODING_TOOL_DESCRIPTIONS,
  GLOB_LIMIT,
  READ_LIMIT,
} from "./host/coding-tool-descriptions.ts";
export { type EvalWorkerOptions, runEvalWorker } from "./host/eval-worker.ts";
export {
  createLogBuffer,
  DEFAULT_LOG_BUFFER_LINES,
  DEFAULT_LOG_LINE_BYTES,
  DEFAULT_LOG_PAGE_LINES,
  formatLogTime,
  LOG_LINE_TRUNCATED,
  type LogBuffer,
  type LogBufferOptions,
  type LogLine,
  type LogPage,
  type LogStream,
} from "./host/log-buffer.ts";
// What a `run_code` snippet MEANS — the sandbox-side capture program, its
// transport wrappers and the host-side formatting — written once so the
// guest's worker, the self-hosted Deno executor and the eval's `node:vm` one
// cannot answer differently (`run-code-program.ts`). The parity table rides
// with it because those executors sit in three packages that cannot import
// each other.
export {
  parityTimeoutMs,
  RUN_CODE_CAPTURE_SOURCE,
  RUN_CODE_CONTEXT_INPUT,
  RUN_CODE_CONTEXT_PROGRAM,
  RUN_CODE_PARITY_CASES,
  RUN_CODE_RESULT_MARKER,
  RUN_CODE_WORKER_SOURCE,
  type RunCodeInput,
  type RunCodeParityCase,
  readRunCodeResult,
  runCodeAnswer,
  runCodeDenoProgram,
  runCodeInput,
  runCodeTimeoutMessage,
} from "./host/run-code-program.ts";
export { getSessionLocation } from "./host/session-location.ts";
export { CONTAINED_ENV, type DnsLookup, safeFetch, ssrfSafeFetch } from "./host/ssrf.ts";
export { publishBuiltinFetch } from "./sdk/_builtin-fetch-slot.ts";
export { EMPTY_PARAMS } from "./sdk/_internal-types.ts";
export { mapStream } from "./sdk/_map-stream.ts";
// Closest-name suggestions for a refusal naming an unknown workflow, tool or
// field — the one edit-distance ranking every "did you mean" here uses.
export { type NearestNamesOptions, nearestNames } from "./sdk/_nearest-names.ts";
// The route-key matcher `stubFetchRoutes` is built on, shared with the eval
// harness's `evalNetwork` so both fake networks read one key vocabulary (host,
// `*.suffix`, URL prefix, optional METHOD) with one specificity order.
export {
  parseJsonText,
  parseRouteKey,
  type RequestRecord,
  type RouteKey,
  type RouteMatch,
  type RouteTable,
  recordFetchRequest,
  routeKeyMatches,
  routeKeySpecificity,
  routeTable,
} from "./sdk/_route-keys.ts";
// The one writer behind `sessionClientId`, `sessionClientLocation`,
// `sessionClientPhone` and `sessionCall`: every field recorded, and normalized,
// in one call where the session id is decided. The four `setSession*` below are
// its one-field wrappers.
export {
  // The read side of the same maps: an entry that has not outlived its TTL.
  liveSessionEntry,
  recordSessionIdentity,
  type SessionIdentity,
  // The write side of every bounded insertion-order map keyed by session id.
  writeSessionEntry,
} from "./sdk/_session-identity-store.ts";
// A context with no live session behind it: every `say` settles `"dropped"`.
export { DETACHED_SESSION_SPEECH } from "./sdk/_session-speech-detached.ts";
export { serializeToolFailure } from "./sdk/_tool-failure-wire.ts";
// The one spelling of a `tool.completed` body, and the outcome rule behind it.
export {
  classifyToolResult,
  type ToolCompletedBody,
  toolCompletedBody,
} from "./sdk/_tool-outcome.ts";
export { RETRYABLE_STATUS } from "./sdk/_upload-retry.ts";
export type { ExecuteTool, ExecuteToolOptions } from "./sdk/agent-config.ts";
export { AGENT_CSP } from "./sdk/agent-csp.ts";
/**
 * The guardrail runner — one implementation of "first refusal wins, a throw
 * fails open" for every caller, rather than a loop each transport writes for
 * itself. Host support rather than authoring API: an `agent.ts` DECLARES
 * guardrails and never runs them.
 */
export { runAgentGuardrails } from "./sdk/agent-guardrails.ts";
/**
 * The two narrowings of `AgentDef.systemPrompt` — see `agent-instructions.ts`.
 * Host support: a config layer or a runtime has to tell a resolver from a
 * string before it can do anything with either, and getting that wrong puts a
 * function's source text into the model's instructions.
 */
export {
  appendPromptContext,
  staticPromptContext,
  staticSystemPrompt,
  systemPromptResolver,
} from "./sdk/agent-instructions.ts";
// …and of `routeError`: a thrown refusal, read by the same kind of brand.
export { readRouteError } from "./sdk/agent-route-helpers.ts";
// The runtime's half of `routeResponse`: a route's answer crosses from the agent
// bundle's copy of the SDK, so its status is read by brand, not `instanceof`.
export { readRouteResponse } from "./sdk/agent-routes.ts";
// The publisher half of the channel outbox: a host that wants texts and posts
// captured rather than sent (`aai-runtime`, on `AAI_CHANNEL_OUTBOX`) publishes
// where they go. Every send reaches it through `postToChannel`.
export {
  type ChannelOutbox,
  type ChannelOutboxEntry,
  publishChannelOutbox,
} from "./sdk/channels/shared/outbox.ts";
export { assertProviderTriple } from "./sdk/config-rules.ts";
export {
  DEFAULT_HOST_HANDSHAKE_TIMEOUT_MS,
  DEFAULT_RELAY_TOOL_TIMEOUT_MS,
  DEFAULT_SESSION_START_TIMEOUT_MS,
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  DEFAULT_STT_SAMPLE_RATE,
  DEFAULT_TTS_SAMPLE_RATE,
  LOG_PREVIEW_CHARS,
  MAX_CLIENT_WS_BUFFERED_BYTES,
  MAX_CONSECUTIVE_SILENCE_NUDGES,
  MAX_MESSAGE_BUFFER_SIZE,
  MAX_PROVIDER_WS_BUFFERED_BYTES,
  MAX_SESSION_STATE_BYTES,
  MAX_WS_PAYLOAD_BYTES,
  PIPELINE_FLUSH_TIMEOUT_MS,
  S2S_MAX_RESUME_ATTEMPTS,
  SESSION_KEEPALIVE_INTERVAL_MS,
  SESSION_RESUME_GRACE_MS,
  WS_NORMAL_CLOSURE,
} from "./sdk/constants.ts";
export type { AgentEnv, HostCredentialEnv, ProviderEnv } from "./sdk/env-types.ts";
export {
  DEAD_AIR_COVER_MAX_MS,
  DEAD_AIR_COVER_PHRASES,
  DEAD_AIR_OPENING_PHRASE,
  DEAD_AIR_OPENING_TARGET_MS,
  DEAD_AIR_TOOL_COVER_MS,
  DEFAULT_DEAD_AIR_COVER_MS,
  DEFAULT_FALSE_INTERRUPTION_PROMPT,
  DEFAULT_SPEECH_IDLE_TIMEOUT_MS,
  DEFAULT_VAD_THRESHOLD,
  DEFAULT_VOICE_FOCUS,
  DEFAULT_VOICE_FOCUS_THRESHOLD,
  MAX_CONSECUTIVE_FALSE_INTERRUPTION_RESUMES,
  MAX_PREEMPTIVE_SPECULATIONS_PER_UTTERANCE,
  PREEMPTIVE_QUIET_MS,
  STT_CONNECT_MAX_RETRIES,
  STT_CONNECT_RETRY_DELAY_MS,
  STT_CONNECT_TIMEOUT_MS,
  STT_FRAME_FLOOR_MS,
  STT_FRAME_MAX_MS,
  STT_FRAME_TARGET_MS,
  TAIL_RESUME_MIN_UNHEARD_MS,
  TTS_CANCEL_ACK_TIMEOUT_MS,
  TTS_KEEPALIVE_INTERVAL_MS,
  TTS_RECONNECT_TIMEOUT_MS,
} from "./sdk/pipeline-tuning-constants.ts";
export { MAX_FAILOVER_REASON_CHARS } from "./sdk/protocol-events-accounting.ts";
export { defaultProviders } from "./sdk/providers/_default-providers.ts";
/**
 * The provider catalog: one `defineProvider` record per vendor, per stage —
 * kind, credential variable, label and how an author spells the factory. The
 * runtime's opener tables are keyed to it, and the docs site's provider table
 * is generated from it (`define-provider.ts` has the design).
 */
export {
  LLM_PROVIDERS,
  PROVIDER_CATALOG,
  S2S_PROVIDERS,
  type S2sKind,
  STT_PROVIDERS,
  type SttKind,
  TTS_PROVIDERS,
  type TtsKind,
} from "./sdk/providers/catalog.ts";
export {
  defineProvider,
  describeProvider,
  type ProviderDefinition,
  type ProviderStage,
} from "./sdk/providers/define-provider.ts";
export {
  FALLBACK_KIND,
  fallbackMembers,
  isFallbackDescriptor,
  stageMembers,
} from "./sdk/providers/fallback.ts";
/**
 * The LLM stage's host half: the AssemblyAI kind, key variable and gateway
 * endpoints (`stepGenerate` dials the gateway itself, so these cannot live in
 * the runtime's resolver table alone), the validating reader for an
 * AssemblyAI descriptor's `providerOptions`, and the known-provider list (held
 * equal to `KnownLlmProvider` by `llm.test.ts`) plus that closed union itself —
 * the literal half of the open `LlmProviderName`, for the host registry's
 * `satisfies Record<KnownLlmProvider, …>`. Every provider's key variable is in
 * `LLM_PROVIDERS` (the catalog, above); every OTHER provider's base URL lives
 * in `aai-runtime`'s `providers/_llm-registry.ts`, beside its client.
 */
export {
  ASSEMBLYAI_LLM_API_KEY_ENV,
  ASSEMBLYAI_LLM_GATEWAY_EU_URL,
  ASSEMBLYAI_LLM_GATEWAY_URL,
  ASSEMBLYAI_LLM_KIND,
  readAssemblyAILlmProviderOptions,
} from "./sdk/providers/llm/assemblyai.ts";
export { KNOWN_LLM_PROVIDERS, type KnownLlmProvider } from "./sdk/providers/llm/llm.ts";
export { normalizeLlm } from "./sdk/providers/llm/shared/from-string.ts";
/**
 * The generated gateway catalog and its row type.
 *
 * The OPEN id type (`AssemblyAIGatewayModel`) is on `@alexkroman1/aai/llm`,
 * its literals inline; `KnownGatewayModel`, the closed half derived from it,
 * is here with the catalog it keys. The catalog itself is a
 * capability table read by the studio's model selection and by this repo's own
 * gate, and inlining it into the published `.d.ts` made a routine regeneration
 * a classification decision.
 */
export {
  ASSEMBLYAI_GATEWAY_MODELS,
  type GatewayModelInfo,
  gatewayModelIds,
  type KnownGatewayModel,
} from "./sdk/providers/llm/shared/gateway-models.ts";
/**
 * The `*_KIND` / `*_API_KEY_ENV` pairs of the STT, TTS and S2S provider modules.
 *
 * They used to sit on the four stage subpaths, and no author ever typed one: a
 * factory returns the `kind`, and the host resolves the credential out of the
 * agent's env by name. Four of the key names are the same string
 * (`"ASSEMBLYAI_API_KEY"`) under four names, and four of the kinds are
 * (`"assemblyai"`) — the distinct NAMES exist so `apiKeyEnv` can repoint one
 * stage without moving the others, which is a host concern end to end.
 *
 * Here beside the `resolve*Settings` helpers that read them, which is the
 * whole of their readership: the runtime's opener registries, its
 * "Session mode resolved" log, and the platform's credential preflight.
 */
export {
  ASSEMBLYAI_S2S_API_KEY_ENV,
  ASSEMBLYAI_S2S_KIND,
} from "./sdk/providers/s2s/assemblyai.ts";
export { OPENAI_S2S_API_KEY_ENV, OPENAI_S2S_KIND } from "./sdk/providers/s2s/openai.ts";
export {
  ASSEMBLYAI_STT_API_KEY_ENV,
  ASSEMBLYAI_STT_DEFAULT_LANGUAGES,
  ASSEMBLYAI_STT_DEFAULT_MODEL,
  ASSEMBLYAI_STT_KIND,
  isUniversal35Pro,
  resolveAssemblyAISttSettings,
} from "./sdk/providers/stt/assemblyai.ts";
export {
  ASSEMBLYAI_EXPERIMENTAL_API_KEY_ENV,
  ASSEMBLYAI_EXPERIMENTAL_DEFAULT_PROMPT,
  ASSEMBLYAI_EXPERIMENTAL_STT_KIND,
  resolveAssemblyAIExperimentalSttSettings,
} from "./sdk/providers/stt/assemblyai-experimental.ts";
export {
  DEEPGRAM_API_KEY_ENV,
  DEEPGRAM_KIND,
  resolveDeepgramSttSettings,
} from "./sdk/providers/stt/deepgram.ts";
export {
  ELEVENLABS_API_KEY_ENV,
  ELEVENLABS_DEFAULT_MODEL,
  ELEVENLABS_KIND,
  resolveElevenLabsSttSettings,
} from "./sdk/providers/stt/elevenlabs.ts";
export {
  LOCAL_STT_KIND,
  resolveLocalSttSettings,
} from "./sdk/providers/stt/local.ts";
export {
  resolveSonioxSttSettings,
  SONIOX_API_KEY_ENV,
  SONIOX_KIND,
} from "./sdk/providers/stt/soniox.ts";
export {
  ASSEMBLYAI_TTS_API_KEY_ENV,
  ASSEMBLYAI_TTS_EU_HOST,
  ASSEMBLYAI_TTS_HOST,
  ASSEMBLYAI_TTS_KIND,
  ASSEMBLYAI_TTS_MAX_GENERATE_CHARS,
  assemblyAITtsLanguageCodes,
  resolveAssemblyAITtsLanguage,
  resolveAssemblyAITtsSettings,
} from "./sdk/providers/tts/assemblyai.ts";
export {
  CARTESIA_API_KEY_ENV,
  CARTESIA_KIND,
  resolveCartesiaTtsSettings,
} from "./sdk/providers/tts/cartesia.ts";
export {
  RIME_API_KEY_ENV,
  RIME_DEFAULT_LANGUAGE,
  RIME_DEFAULT_MODEL,
  RIME_KIND,
  resolveRimeTtsSettings,
} from "./sdk/providers/tts/rime.ts";
export { ASSEMBLYAI_S2S_SAMPLE_RATE } from "./sdk/s2s-constants.ts";
export { isConvertibleSchema, toToolJsonSchema } from "./sdk/schema.ts";
// The runtime's half of `sessionCall` and of `endSession`, recorded the same way.
export { setSessionCall } from "./sdk/session-call.ts";
// The runtime's half of `sessionClientId` (authoring API on `/tools`): recorded
// where the session id is decided, read back by a tool from `ctx.sessionId`.
export { setSessionClient } from "./sdk/session-client.ts";
export { claimDtmfSender, type DtmfSender } from "./sdk/session-dtmf.ts";
export { claimSessionEnder, type SessionEnder } from "./sdk/session-end.ts";
// The runtime's half of `sessionClientLocation`: the socket's `?location=` and
// `sessionContext`'s `location` are recorded here, cleaned by one rule.
export { normalizeClientLocation, setSessionLocation } from "./sdk/session-location.ts";
// The runtime's half of `sessionClientPhone`, recorded the same way — plus the
// E.164 rule the socket's `?phone=` goes through, which the eval harness's
// `phone` option applies too so both paths record the same number.
export { normalizeE164, setSessionPhone } from "./sdk/session-phone.ts";
export { createDetachedSlotStore, freezeStorable } from "./sdk/session-state.ts";
// The runtime's half of `sessionClientTimeZone`: the socket's `?tz=`, checked
// against the zones this runtime knows and stored canonical.
export { normalizeTimeZone, setSessionTimeZone } from "./sdk/session-time-zone.ts";
// The formatter AND the two types beside it. The type was reachable from no
// published subpath at all, so the runtime's eval readers — which validate a
// caller's schema rather than casting the value — had no way to name their own
// parameter. Not authoring API: an author writes `z.object(…)` and never spells
// the spec's interface.
// `formatSchemaIssues` is deliberately NOT deduped onto `./internal`, though it
// is on both. The host is a real reader of it — the runtime's generate path, its
// tool executor and both workflow schema readers validate a caller's schema and
// render what failed — so it belongs beside the two types that describe its
// input, and the `/internal` copy is the BROWSER's. Moving it would also leave
// this clause type-only, which re-renders every dependent report's import line
// and bumps the `aai-runtime:eval` epoch over a change no consumer can observe.
export {
  formatSchemaIssues,
  type StandardSchemaIssue,
  type StandardSchemaV1,
} from "./sdk/standard-schema.ts";
export { publishStepInfoReader, type StepInfoReader } from "./sdk/step-attempt.ts";
// The publisher half of `stepClientTranscript`: the runtime that holds the
// session log publishes how a step reads one client's part of it.
export {
  CLIENT_TRANSCRIPT_UNAVAILABLE_MESSAGE,
  type ClientTranscriptEraser,
  type ClientTranscriptReader,
  ERASED_TEXT,
  MIN_ERASE_PHRASE_CHARS,
  publishClientTranscriptEraser,
  publishClientTranscriptReader,
  publishedClientTranscriptEraser,
  publishedClientTranscriptReader,
} from "./sdk/step-client-transcript.ts";
export { publishStepDelegate, type StepDelegateFn } from "./sdk/step-delegate.ts";
export {
  publishStepEnv,
  publishStepEnvOverlay,
  type StepEnvOverlayReader,
} from "./sdk/step-env.ts";
export { publishStepFetch, type StepFetch } from "./sdk/step-fetch.ts";
export {
  STEP_FETCH_CONNECTIONS,
  STEP_FETCH_INACTIVITY_MS,
  STEP_FETCH_KEEP_ALIVE_MS,
  STEP_FETCH_PIPELINING,
} from "./sdk/step-fetch-constants.ts";
export { publishStepMcp, type StepMcp, type StepMcpFn } from "./sdk/step-mcp.ts";
// The publisher half of `stepNotifyClient` (authoring API on `/step`): the
// server that holds the `WS /inbox` sockets publishes how a notice reaches one.
export {
  CLIENT_ID_RE,
  CLIENT_INBOX_UNAVAILABLE_MESSAGE,
  type ClientNotifier,
  publishClientNotifier,
} from "./sdk/step-notify-client.ts";
// `stepPlaceCall`'s default `agentUrl`, published by whatever knows where the
// agent is reachable from the internet.
export { publishStepPublicUrl } from "./sdk/step-place-call.ts";
export { publishStepReporter, type StepReporter } from "./sdk/step-report.ts";
export {
  type ClientInboxDefaults,
  publishClientInboxDefaults,
} from "./sdk/step-say-on-client.ts";
export { publishSpeechSynthesizer, type SpeechSynthesizer } from "./sdk/step-speak.ts";
export {
  assertUploadToken,
  labelUpload,
  type OpenUpload,
  publishUploadReader,
  UPLOADS_UNAVAILABLE_MESSAGE,
  type UploadAccess,
  type UploadReader,
  type UploadRecord,
  type UploadWriteMeta,
  type UploadWriter,
} from "./sdk/step-uploads.ts";
// The publisher half of a step's webhook URL — the READER (`stepWebhookUrl`) is
// authoring API on `@alexkroman1/aai/step`. Only a host calls this, and it
// publishes a MINTER rather than an origin because the route belongs to whoever
// answers it: `aai-runtime`'s `publishWorkflowWebhookUrl` is the one caller, and
// `sdk/step-webhook.ts` carries why the path may not be spelled a second time
// here. The message is exported for that publisher's own specs.
export {
  publishStepWebhookUrl,
  STEP_WEBHOOK_URL_UNAVAILABLE_MESSAGE,
  type StepWebhookMinter,
} from "./sdk/step-webhook.ts";
// `resolveAgentInstructions` is the whole author section per request — the
// runtime's per-session resolver and the text agent call it once each.
export {
  agentInstructionsSection,
  authorInstructions,
  buildSystemPrompt,
  clientTimeSection,
  resolveAgentInstructions,
} from "./sdk/system-prompt.ts";
// The tool-message DECLARATION is authoring API (`ToolDef.messages`, on the
// root); choosing which line a given call gets is the runtime's, so the two
// budgets and the three selectors come out here. The runner that speaks them
// is `aai-runtime`'s `aai-runtime/src/tools/messages-runner.ts`.
export {
  DEFAULT_TOOL_START_PHRASES,
  TOOL_START_BLOCKING_MAX_MS,
  // The generic constraint the three selectors below are written against. Here
  // rather than only on the root because a type a published signature NAMES has
  // to be importable from the same subpath as the signature — `check:api-nameable`
  // counts one that is not.
  type ToolMessageBase,
} from "./sdk/tool-messages.ts";
export {
  type DelayedRung,
  eligibleToolMessages,
  matchesToolConditions,
  planDelayedLadder,
  selectToolMessage,
} from "./sdk/tool-messages-select.ts";
export {
  MAX_UPLOAD_BYTES_ENV,
  MAX_WORKFLOW_UPLOAD_BYTES,
  UPLOAD_CHUNK_BYTES,
  UPLOAD_CLAIM_BATCH,
  UPLOAD_ID_PREFIX,
  UPLOAD_PART_BYTES,
  UPLOAD_TOKEN_RE,
} from "./sdk/upload-constants.ts";
// `workflow({ onFailure })`, normalized for the engines that run it.
export {
  asFailureError,
  type ResolvedFailureHandler,
  resolveFailureHandler,
} from "./sdk/workflow-failure.ts";
// `agent({ workflowKey })` resolved — the key the session-scoped client files a
// keyless start under, and the one the run builtins read back.
export { resolveWorkflowKey, type WorkflowKeyContext } from "./sdk/workflow-key.ts";
// The declared-name record behind `workflowNameOf`: the lowering funnels write
// it, and the runtime's client and the eval's recorder read a def against the
// agent's own map through `declaredWorkflowName`.
export { declaredWorkflowName, recordWorkflowNames } from "./sdk/workflow-names.ts";
// The `StartOptions.key` literal a session-scoped client resolves to its id.
export { SESSION_KEY } from "./sdk/workflow-options.ts";
// The one implementation of `ctx.poll`, which every `WorkflowContext` a host
// builds (the replay engine's, an eval's) delegates to.
export { type PollHost, pollWorkflow } from "./sdk/workflow-poll.ts";
// `ctx.report`'s one implementation, delegated to the same way.
export { type ReportHost, reportWorkflow } from "./sdk/workflow-report.ts";
// `StartOptions.label`'s one normalization (the client, the platform's guest
// handler, the recording client).
export {
  MAX_WORKFLOW_RUN_LABEL_CHARS,
  normalizeRunLabel,
} from "./sdk/workflow-run-label.ts";
// `StartOptions.meta`'s one check (the client, the platform's guest handler)
// and the lenient read every journal's decode shares.
export {
  checkRunMeta,
  MAX_WORKFLOW_RUN_META_BYTES,
  MAX_WORKFLOW_RUN_META_KEYS,
  readStoredRunMeta,
} from "./sdk/workflow-run-meta.ts";
// `ctx.sayOnClient`'s one implementation, delegated to the same way.
export { type SayOnClientHost, sayOnClientWorkflow } from "./sdk/workflow-say-on-client.ts";
// `ctx.signalToken`/`ctx.waitForSignal` and the token grammar `signalRun`
// shares with them, so every host mints one token for one label.
export {
  type SignalHost,
  type SignalWaitHost,
  signalTokenFor,
  waitForSignalWorkflow,
  workflowSignalToken,
} from "./sdk/workflow-signals.ts";
export { PUBLIC_URL_UNCONFIGURED_MESSAGE } from "./sdk/workflow-unavailable.ts";

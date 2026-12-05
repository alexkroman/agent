// Copyright 2026 the AAI authors. MIT license.
/**
 * `@alexkroman1/aai/step` — the surface a step body is written
 * against.
 *
 * **The reader is a `workflows/*.ts` module in an agent project.** Nothing here
 * is durable on its own: a call becomes a journaled step only when the body puts
 * it inside `ctx.step(name, fn)`, and outside one it runs inline on every replay
 * with no journal and no retry. So the loop is: `workflow` on the root DECLARES
 * the run and types its input, a `workflows/*.ts` module holds the body, this
 * subpath is what that body is written against, and
 * `useWorkflowRun` in `@alexkroman1/aai-ui` renders it.
 *
 * What is here is one reader's whole vocabulary, in the order a pipeline needs
 * it:
 *
 * - **Bounded fan-out** — {@link mapConcurrent}, a WINDOW over a cursor so a
 *   slow item costs only itself. Replay-safe at any width; its own doc carries
 *   the rule that makes it so.
 * - **Environment** — {@link stepEnv} / {@link requireStepEnv}. A step body has
 *   no `ToolContext`, so this is how it reads `agent({ requiredEnv })`.
 * - **HTTP** — {@link stepFetch} (HTTP/1.1-pinned; `fetch` speaks h2 and a
 *   fan-out on one connection turns a rate limit into an unreadable stream
 *   reset) and {@link multipartBody}.
 * - **Narration** — {@link stepReport} / {@link stepEmit}, what a page's progress
 *   stream renders.
 * - **Being woken** — {@link stepWebhookUrl}, the public callback URL a step
 *   hands a third party so a delivery resolves the body's `ctx.waitFor` instead
 *   of the run polling for an answer. The tool-side spelling of the same URL is
 *   `ctx.workflows.publicWebhookUrl`, which a body and its steps cannot reach.
 * - **The model** — {@link stepGenerate} (one `fetch` to the LLM gateway on the
 *   agent's own key, because the AI SDK would be megabytes in a ~7 KB artifact)
 *   and {@link stepGenerateJson} / {@link stripJsonFence}. For a whole tool
 *   LOOP rather than one prompt, {@link stepDelegate} — a published slot for the
 *   same reason `stepGenerate` is a raw `fetch`: the host owns `ToolLoopAgent`,
 *   and this barrel's whole budget is that nothing here drags it into the agent
 *   bundle.
 * - **Audio, both directions** — {@link stepWriteUpload} / {@link stepReadUpload} /
 *   {@link stepUploadInfo}, {@link stepSpeak} and {@link encodeWav} out, and
 *   {@link stepTranscribeUpload} / {@link stepTranscribeSubmit} /
 *   {@link stepTranscribePoll} for the async job API (and
 *   {@link stepTranscribeDelete} to remove a job afterwards) or
 *   {@link stepTranscribeSync} for the one-request one, back in.
 *   {@link transcribeUploadDurably} is the async trio and the poll as ONE
 *   body-side call over the body's `ctx` — the only name here that takes one.
 * - **Phone calls, outbound** — {@link stepPlaceCall} dials through Twilio and
 *   streams the answered call to an agent's `WS /phone`, with `<Parameter>`s
 *   the answering session reads as `call.parameters`; {@link stepCallStatus}
 *   follows it to one of the statuses that are over ({@link isCallOver}), and
 *   {@link stepEndCall} hangs it up when the body stops following it first.
 * - **The device and the owner** — {@link stepSayOnClient} says a sentence on a
 *   device ({@link sayFailureOnClient} is a run's failure, as
 *   `workflow({ onFailure })`), and {@link stepTextOwner} texts the owner by the
 *   `text_me` builtin's rule.
 * - **Retry classification** — {@link isTransientStatus} / {@link retryAfter},
 *   for a body deciding whether a failure is worth another round, and
 *   {@link stepInfo}, which says which ATTEMPT this is and whether it is the
 *   last. That is what lets a step degrade rather than fail — a smaller model on
 *   the final try beats a failed run — and it is the DevKit's `getStepMetadata()`
 *   with the two differences its own module doc gives.
 *
 * The zod-free budget still applies here and is now a property of BOTH
 * subpaths rather than the reason one of them exists: a `workflows/*.ts` module
 * is bundled separately, so the root barrel's graph would ride into the step
 * bundle. That is also why `stepSpeak` carries the SLOT and the WAV framing
 * rather than a synthesizer, the same split {@link stepFetch} makes with its
 * undici dispatcher.
 *
 * Two neighbours that are deliberately elsewhere. The failure a body THROWS
 * (`toStepError` / `throwStepError` / `throwFatalStepError`, and the
 * `FatalError` / `RetryableError` they resolve to) is on
 * `@alexkroman1/aai/step-errors`, so that importing a classifier is an opt-in
 * rather than something every `/step` reader pays for. And the durable wait is
 * `ctx.sleep` on the `WorkflowContext` the engine hands the body — this SDK
 * owns what is INSIDE a step and never the steps.
 *
 * @module step
 */

// Listed rather than `export *`, the same choice `workflow-api-barrel.ts`
// makes and for the same reason: a wildcard needs a lint suppression, and this
// surface is checked by `pnpm check:api-report` and `check:api-contracts`
// anyway, so an export missing from this list fails a gate rather than
// silently leaving the subpath.
export {
  TranscribeError,
  type TranscribeRequestOptions,
} from "./_transcribe-shared.ts";
export { mapConcurrent } from "./map-concurrent.ts";
// The same window, settling each item rather than racing to the first
// rejection — for a tool on a live call, where one failed item is a name to
// apologize for rather than the end of the run.
export { mapSettled, partitionSettled, type Settled } from "./map-settled.ts";
// What `requireStepEnv` throws — the root's own class, here so a step body can
// tell a missing key from any other failure without importing the root.
export { MissingEnvError } from "./missing-env-error.ts";
// A failed run said on the device, as `workflow({ onFailure })` — the failure
// half of `ctx.sayOnClient`.
export { type SayFailureOnClientOptions, sayFailureOnClient } from "./say-failure-on-client.ts";
export { type StepInfo, stepInfo } from "./step-attempt.ts";
export {
  type ClientTranscript,
  type ClientTranscriptMessage,
  type ClientTranscriptSession,
  type ClientTranscriptTool,
  type StepClientTranscriptOptions,
  stepClientTranscript,
} from "./step-client-transcript.ts";
export { stepDelegate } from "./step-delegate.ts";
export { type EnvContext, requireStepEnv, stepEnv, stepEnvContext } from "./step-env.ts";
export {
  type MultipartBody,
  type MultipartPart,
  multipartBody,
  type StepFetchInit,
  StepTransportError,
  stepFetch,
} from "./step-fetch.ts";
export { StepGenerateError, type StepGenerateOptions, stepGenerate } from "./step-generate.ts";
export {
  type StepGenerateJsonOptions,
  stepGenerateJson,
  stripJsonFence,
} from "./step-generate-json.ts";
export {
  type ClientNotice,
  ClientUnreachableError,
  type ClientUnreachableReason,
  type StepNotifyClientOptions,
  stepNotifyClient,
} from "./step-notify-client.ts";
// The outbound half of telephony: dial through Twilio, follow the call, hang it up.
export {
  CALL_OVER_STATUSES,
  type CallStatusOptions,
  isCallOver,
  type PlaceCallCredentials,
  PlaceCallError,
  type PlaceCallOptions,
  type PlacedCall,
  type PlacedCallStatus,
  stepCallStatus,
  stepEndCall,
  stepPlaceCall,
  TWILIO_ACCOUNT_SID_ENV,
  TWILIO_AUTH_TOKEN_ENV,
} from "./step-place-call.ts";
export { type StepPollUntilOptions, stepPollUntil } from "./step-poll-until.ts";
export { stepEmit, stepReport } from "./step-report.ts";
export { isTransientStatus, retryAfter } from "./step-retry.ts";
export {
  DEFAULT_CLIENT_DELIVERY_ATTEMPTS,
  type StepSayOnClientOptions,
  stepSayOnClient,
} from "./step-say-on-client.ts";
export {
  type SpeakOptions,
  type SpokenAudio,
  STEP_SPEAK_SAMPLE_RATE,
  stepSpeak,
} from "./step-speak.ts";
// The `text_me` builtin's rule, from a step: which number, and which refusals are answers.
export {
  type StepTextOwnerOptions,
  type StepTextOwnerResult,
  stepTextOwner,
} from "./step-text-owner.ts";
export {
  stepTranscribeDelete,
  stepTranscribePoll,
  stepTranscribeSubmit,
  stepTranscribeUpload,
  TRANSCRIBE_API,
  TRANSCRIBE_MODELS,
  type TranscribeProgress,
  type TranscribeSubmitOptions,
  type Transcript,
} from "./step-transcribe.ts";
// The whole async job as a BODY-side composition over a `ctx` — `ctx.poll`'s
// shape, for transcription.
export {
  type DurableTranscript,
  TRANSCRIBE_DURABLY_STEPS,
  TRANSCRIBE_POLL_EVERY_MS,
  TRANSCRIBE_POLL_MAX_MS,
  type TranscribeDurablyHost,
  type TranscribeDurablyOptions,
  transcribeUploadDurably,
} from "./step-transcribe-durably.ts";
export {
  stepTranscribeSync,
  TRANSCRIBE_SYNC_MODEL,
  type TranscribeSyncOptions,
} from "./step-transcribe-sync.ts";
export {
  type ReadUploadOptions,
  stepReadUpload,
  stepUploadInfo,
  type UploadInfo,
  // `UploadInfo.ranges` mentions this, and a type a public signature MENTIONS but
  // does not export is a docs-build warning — which `treatWarningsAsErrors` makes a
  // failed build. `runtime-barrel.ts` carries the same note for the same reason.
  type UploadRange,
  // `UploadInfo` is this plus its derived `label`, so a reader of the one
  // signature has to be able to name the other.
  type UploadRecord,
  type UploadSlice,
} from "./step-uploads.ts";
export { stepRequireCompleteUpload, UploadIncompleteError } from "./step-uploads-complete.ts";
export { stepWriteUpload, type WriteUploadOptions } from "./step-uploads-write.ts";
export { stepWebhookUrl } from "./step-webhook.ts";
// What `size` and `ranges` say about a window — the same rule `stepReadUpload`
// clamps with, so a body's readiness test cannot disagree with the read.
export { uploadCovers, uploadMissingBytes, uploadStoredBytes } from "./upload-coverage.ts";
export { encodeWav, type PcmFormat, pcmDurationMs, WAV_HEADER_BYTES, wavHeader } from "./wav.ts";
export {
  blockAlign,
  bytesPerSecond,
  offsetToMs,
  parseWav,
  UnsupportedRecordingError,
  type WavFormat,
} from "./wav-parse.ts";
// What `stepPollUntil` resolves with — the same result `ctx.poll` has, reachable
// here because a public signature on this entry point names it.
export type { PollResult } from "./workflow-ctx-options.ts";

# @alexkroman1/aai

## 0.29.0

### Minor Changes

- cccdb13: `speech.announce()` can now tell you whether the caller actually heard the
  announcement. Pass `{ onOutcome }` and it is called once with `"told"`,
  `"interrupted"`, `"failed"` or `"dropped"`. `announce()` still returns `true` as
  soon as the turn is queued, so keep anything you hand over (such as a run's
  result you mark as told) until the outcome is `"told"`, then release it and
  retry on anything else.
  
  An injected turn (an announcement or a silence nudge) whose model call fails is
  now silent. The runtime no longer speaks `errorPhrase` ("Sorry, I had a
  problem…") for a turn the caller never asked for, and it rolls the instruction
  back out of history so a retry does not stack a second copy behind it. A
  caller's own failed turn still hears `errorPhrase`.
- 1c5711a: Add `agent({ workflowKey })`: one resolver for the key a session's runs are
  filed and found under. A tool's keyless `ctx.workflows.start` (and the
  `"session"` key literal) and the `workflow_status` / `workflow_progress` /
  `workflow_cancel` builtins now both resolve it, falling back to the session id,
  so a later phone call can find a run an earlier call started. Phone sessions now
  expose the caller's number as `SessionCall.remoteNumber` (from the carrier's
  signed webhook, carried as the reserved `aai_remote_number` stream parameter on
  both the self-hosted and platform `/phone` webhooks), so
  `workflowKey: (ctx) => sessionCall(ctx)?.remoteNumber` keys runs by caller. The
  `research-handoff-agent` template now does exactly that.
- d25636e: `ClientTranscript` gains `supported: boolean`. It is `false` when the host keeps
  no client log at all, so an empty `sessions` list no longer has to stand for
  both "no conversations yet" and "nothing is kept". `stubClientTranscript`'s
  reply leaves `supported` optional and defaults it to `true`
  (`StubClientTranscriptReply`). A `createRouteContext` override of
  `clientTranscript` must now return `supported`. `kitchen-coach-agent` says when
  history isn't kept.
- e707327: Type `webSearch` and `visitWebpage` (`@alexkroman1/aai/tools`) with their real
  results: `webSearch` answers `WebSearchHit[] | ToolFailure` (a top-level array
  of `{ title, url, description }`) and `visitWebpage` answers
  `WebPage | ToolFailure` (`{ url, content }`, plus `truncated`/`totalChars` when
  capped). Both types are exported from `@alexkroman1/aai/tools`. Breaking for
  types only: neither function takes a type parameter any more, so a caller
  passing one (e.g. `webSearch<{ results?: … }>`) must drop it, and reading
  `.results` off a search is now a compile error, as it was always `undefined` at
  run time. `fetchJson<T>` is unchanged. Fixes `research-planner-agent`, whose
  `search` tool answered "No results." for every successful search.
- d25636e: A delegated subagent that ends with a blank answer is now sent back for revision
  by default, through the same revision loop a guardrail uses, instead of handing
  an empty string to the caller. The complaint it hears can be set per speaker
  with `SpeakerDef.emptyAnswerComplaint`. A run that is still blank after its
  revisions returns `accepted: false` as before, and the log names it a "blank
  answer".
- d9c27a1: **Breaking:** removed the per-state `voice` field from `DialogStateSpec` and
  `DialogVoiceConfig` (`aai:dialog` epoch 2). No transport ever applied it,
  because the TTS voice is fixed when the provider stream opens. It also did harm:
  a child state that declared only `voice` became the deepest declaration and
  silently replaced its parent's live `interruption`/`toolChoice`/`temperature`.
  `dialog()` now throws at declaration when a state sets `voice`, in both the spec
  and machine forms. The error tells you to set the voice once on the TTS
  descriptor instead (`agent({ tts: assemblyAITts({ voice }) })`).
  `Dialog.voiceConfig` no longer reads `voice`, and the runtime's first-session
  "inert knob" warning is gone.
- d25636e: New test helper `expectToolFailure(result, { reason?, error? })` on `/testing`,
  the inverse of `expectToolOk`. It throws unless the result is a tool failure.
  Given `reason`, it requires a refusal with that reason and narrows to
  `ToolRefusal`. `error` matches the failure text with a string or `RegExp`.
  `isToolRefusal(value)` is exported from the root, beside `isToolFailure`.
- af5ec08: A scripted `describeEval` now refuses outbound requests nobody routed: a suite
  that declares no `network` gets an empty `evalNetwork()`, each refused host is
  announced against its case, and `network: "real"` restores live egress.
  `stubFetchRoutes` and an eval network now also answer `fetchJson`,
  `visitWebpage`, `webSearch` and the network builtins, behind the SSRF name
  check. The quickstart template's `get_weather` uses `fetchJson`, and the
  quickstart, medication-safety, research-planner and technical-support evals run
  on faked networks or scripted models.
- 18a3880: A `Dialog` now lists its states: `dialog.states` gives each state's path,
  whether it is a leaf or final, its effective instruction (its own or the deepest
  containing state's), and for a spec-form dialog the state's own declaration. It
  works for both the spec form and the machine form.
  
  A spec-form dialog that declares an instruction anywhere now throws at
  declaration if a non-final leaf state has no effective instruction, since a
  gated tool refused there gives the model no recovery text. Give the state an
  `instruction` (or give one to a state containing it), or mark it `final: true`.
  
  `expectDialogInstructed(dialog)` on `@alexkroman1/aai/testing` (and
  `@alexkroman1/aai-runtime/testing`) checks the same rule for either form, and
  also fails a dialog that declares no instruction at all.
  
  The emergency-dispatch and roadside-assistance templates audit their dialogs
  through `dialog.states` instead of walking the spec by hand.
- 18a3880: `@alexkroman1/aai/step` now exports
  `stepEndCall({ carrier: "twilio", callId })`. It hangs up a placed call: a call
  still queued or ringing is canceled, and a call in progress is completed. It
  resolves the status the call ended in. A call that is already over is left
  alone, so the step is safe to retry and replay. Failures are `PlaceCallError`,
  retryable for 429 and 5xx.
  
  `stubPlaceCall` now records hang-ups in `hangUps`, and sets `hungUp` on the
  call, so a spec can assert that a run hung up before it gave up.
  
  The `outbound-call-agent` template hangs up when the ring budget runs out while
  the phone still rings, and when the transcript window closes on a call that may
  still be live.
- a5a38d8: An MCP server can now be opt-in per deployment, decided from the agent env: a
  `url` resolver may answer `undefined`, meaning "not configured". The host skips
  that server with one info line — no connect attempt, no `unavailable` warning,
  and its `tokenEnv` is never checked — and reports it as `notConfigured: true` on
  `McpServerStatus`. `stepMcp` treats it the same way rather than rejecting. The
  new `McpServerUrl` type names the field. The `web-research-agent` template uses
  it for its archive, and the agent guide now says that `process.env` at
  `agent.ts` module scope is not the agent env on the platform.
- d25636e: `ctx.sayOnClient` gives each call its own default delivery id. The id is now
  `<runId>:<name>#<n>`, where `n` counts that name's earlier calls in the walk, so
  a loop that announces several times reaches the device on every call instead of
  the device dropping each repeat as a duplicate of the first. A replay counts the
  same way, so a re-delivered call keeps its id. `StepName<S>` (the literal-only
  step-name type every `ctx` method takes) is now exported from the root.
- 1c5711a: Add the `session.stopped` session event
  (`{ reason: "hangup" | "disconnect" | "ended" | "idle" }`, typed
  `SessionStopReason`), emitted first in a session's stop and offered to declared
  dialogs and `agent({ events })` handlers. A dialog transition on
  `"@session.stopped"` is committed and flushed before the session's state is kept
  for the resume window, so a `?sessionId=` resume finds the dialog where the stop
  left it; a resume takeover emits nothing.
  `fireEvent(agentDef, sessionEvent("session.stopped", { reason: "hangup" }), ctx)`
  drives it in a spec. The `DialogSessionEventName` and dialog-bridge docs no
  longer claim `session.timedOut` covers hang-ups, and `executive-inbox-agent` and
  `travel-concierge-agent` now close their confirmation gates on a real hang-up.
- 01919cf: `stubGenerate` and `stubDelegate` routes may answer a promise, which holds that
  call open until it settles, and both fakes report `peakInFlight` — the most
  calls in flight at once, counted from the call to its settling. A spec can now
  assert that a tool fans its runs out concurrently with
  `expect(desk.peakInFlight).toBe(3)` instead of wrapping the fake's `delegate` in
  a counter and casting it back to `DelegateFn`. A route function that throws now
  rejects the call on `stubGenerate` too, as it already did on `stubDelegate`.
- 4ac432c: Workflow test clients and `runWorkflow` crash points now behave like the real
  thing:
  
  - `installStubWorkflows` filters each read the way the real client does:
    `get(runId, def?)` by id (an unknown id is `undefined`), `find`/`latest`/
    `live`/`cancelAll` by workflow and key, `recent` by workflow, `findByKey` by
    key. A snapshot built without a `key` still matches any key, and one without a
    workflow name still matches any workflow, so existing specs keep passing. **A
    spec whose `get(id)` relied on getting the first run for ANY id must now give
    that run the id it asks for.**
  - `createRecordingWorkflows` answers `cancelAll(workflow, key)` (each id lands
    on `cancelled`, resolving the count it ended) and `findByKey(key, options)`
    instead of rejecting. `started(def)` returns `RecordedStart<Input>[]`, typed
    by the def's schema, and the new `startedInput(def)` returns the first start's
    typed input or throws naming what did start.
  - `isRunOf(run, def)` (`@alexkroman1/aai/workflow-api`) is a type guard that
    matches a run to a declared workflow by its def and types its `output`, so a
    renamed workflow key is a compile error rather than a string check that
    silently stops matching.
  - `runWorkflow`'s `crashAt` accepts a full journal key (`"reviseDraft#1"`) to
    crash that occurrence of a looped step; a bare name still means the first
    occurrence. A run that finishes without reaching its crash point now throws,
    naming the point and the step keys it reached.
- e3d117d: `@alexkroman1/aai/step` now exports `uploadCovers`, `uploadStoredBytes` and
  `uploadMissingBytes`: pure helpers over an upload's `size`, `complete` and
  `ranges` that answer whether a window is stored, how many bytes have landed, and
  how far a window is from being stored. `stepReadUpload`'s clamp and the parts
  uploader's resume use the same rule, so a readiness check written with
  `uploadCovers` cannot disagree with the read. The `transcription-workflow`
  template drops its own copies (`segmentStored`, `storedBytes`,
  `bytesUntilStored`) in favour of them.

### Patch Changes

- e707327: Add `stepTranscribeDelete(id)` to `@alexkroman1/aai/step`: deletes a transcript
  job with the transcription family's key and deadline, resolves
  `{ deleted: false }` on a 404 so a replayed undo is safe, and classifies every
  other refusal like submit and poll. `stubTranscribe` answers the new `delete`
  leg, and `meeting-recap-agent`'s compensation is now
  `orFail(stepTranscribeDelete)`. The studio prompt's copy of the authoring guide
  mentions it.
- 1c5711a: run_code: one shared program for every executor. The capture program
  (async-function wrapper, capturing console with String formatting, the
  100,000-character cap) and the answer formatting now live on
  @alexkroman1/aai/host-internal, and the guest's worker, the self-hosted
  AAI_RUN_CODE=deno executor and createVmRunCode all run it, held to one parity
  table. The Deno executor's answers now match the deployed guest's: objects print
  with String, console.error/warn are captured in call order, a static import or a
  TypeScript annotation is an error, and a thrown error answers its message. A
  snippet awaiting a promise that never settles now times out in the guest instead
  of answering 'ended without a result'. Ships to the platform through aai-server
  (aai-guest-core is bundled into the guest harness).
- d25636e: `expectDeployable` now checks that each declared stage's options (STT, LLM, TTS
  or S2S) survive into the deployed config unchanged, not just the stage's kind. A
  conversion that dropped or rewrote an option fails with both sides named.
- e707327: requireEnv and requireStepEnv now throw a typed MissingEnvError (carrying
  envName, same message), exported from @alexkroman1/aai and
  @alexkroman1/aai/step, so a tool's onError can make only a missing credential
  fatal. New fatalOnMissingEnv: a ready-made ToolErrorHandler that re-throws
  MissingEnvError and returns toolFailure(errorMessage(err)) for every other
  throw. topic-briefing-agent uses it instead of a blanket re-throw.
- 18a3880: Add `judgeAgentGuardrails(def, "input" | "output", text, { ctx })` to
  `@alexkroman1/aai/testing` (re-exported from
  `@alexkroman1/aai-runtime/testing`). It runs an agent's `inputGuardrails` or
  `outputGuardrails` list the way the runtime does: the first refusal wins, `""`
  counts as acceptance, and a guardrail that throws fails open and is reported in
  `errors`. It answers `{ verdict, blocked, by?, errors }`, and throws when the
  def declares no guardrails in that direction. `ctx` defaults to a fresh session
  context with an empty slot store; pass the context your tools wrote to when a
  guardrail reads slots.
- 18a3880: Every `tool.called` now gets exactly one `tool.completed`, on every transport.
  The pipeline transport used to skip the completion for an invalid call and for a
  call cut off by a barge-in.
  
  `tool.completed` gains three optional fields. `toolName` names the tool.
  `outcome` says how the call ended: `ok`, `failed`, `refused`, `invalid` or
  `cancelled`. `truncated` is `true` when the result was cut to fit the frame.
  They are optional because older servers and resumed logs omit them.
  
  The S2S step-limit refusal now reports the same failure the model received, with
  `outcome: "refused"`. Dialog and persona gate refusals are `refused` too.
  
  New `toolOutcomeOf(event)` reads a completion: the outcome, the parsed value
  with a dialog envelope removed, and the error text when the call did not
  succeed. The `retail-orders-agent` template uses it in place of hand parsing.
- 18a3880: The SDK's doc comments and the shipped templates now describe the replay engine
  as it is: durability is `ctx.step(...)`, and "the engine" retries a step. They
  no longer mention `"use step"` / `"use workflow"` directives, a builder that
  scans `workflows/`, or the removed Workflow DevKit. `publicWebhookUrl`'s doc
  names the webhook route it composes. The studio's coding agent is told the same
  rule: a workflow body lives in `workflows/*.ts`, and clocks, randomness and
  network calls go inside a `ctx.step(...)` callback.
- d25636e: The deploy preflight no longer requires the `tokenEnv` of an MCP server whose
  `url` is a resolver. Such a server may be opt-in (its resolver answers
  `undefined` when unconfigured), so its token is checked at connect time only. A
  server with a literal `url` is preflighted as before. `web-research-agent`'s
  archive server declares its token with `tokenEnv` again.
- e707327: Type `Dialog.timeout()` against the dialog's own event union: `DialogTimeout` is
  now generic (`DialogTimeout<E = { type: string }>`), so
  `flow.send(ctx, flow.timeout(ctx)!.event)` type-checks with no cast.
- e707327: Add `scriptedRandom(draws)` to `@alexkroman1/aai/testing` (re-exported from
  `@alexkroman1/aai-runtime/testing`): a `RandomSource` that yields chosen
  `{ of, is }` outcomes (die faces, list indices) or floats in order, producing
  the midpoint float `randomInt` floors back to the outcome. It throws when the
  script runs out, when an outcome is out of range, and when a `randomInt(n)`
  consumes a draw scripted for a different `of`; `.remaining` lets a spec assert
  every draw was used. `tabletop-rpg-agent`'s spec uses it in place of its
  hand-inverted `dice()` and `rolling()` helpers.
- e707327: `onSessionEnd` is told when the session opened and when it stopped:
  `SessionEndContext` gains `startedAt` and `endedAt` (epoch ms), read off the
  runtime's clock, and `runSessionEnd` defaults both to the test clock. The
  `outbound-call-agent` template now reports `duration_seconds` from the session's
  own span instead of the first and last transcript lines, so a voicemail call no
  longer reports 0.
- 79c00a0: `runSessionContext(def, overrides)` now takes `clientTimeZone`, `clientLocation`
  and `clientPhone`, recorded under the generated session id the way
  `createToolContext` records them, so the hook's real
  `sessionClientTimeZone`/`sessionClientLocation`/`sessionClientPhone` read them
  back — no more mocking the SDK's readers to test a `sessionContext` (#1740).
- aebf5d1: createCodingTools: edit_file's rewrite-to-write_file hint now counts misses per
  tool set and per absolute path, instead of in one process-wide map keyed by
  relative path. A miss in one workspace or conversation no longer escalates
  another's first miss; a successful delete_file, or any change to the file from
  outside the tools, starts the count over.
- e321ddf: Templates: `client.tsx` specs now run. The `pizza-ordering-agent` template moves
  its sidebar into `order-sidebar.tsx` and ships `order-sidebar.test.tsx`, a jsdom
  spec rendering it under `createTestSession()`. The scaffold gains `jsdom` and
  `@testing-library/react` devDependencies, so a new project can run the
  `render(<Page />, { wrapper: session.wrapper })` spec the agent guide describes,
  and the guide now says to keep the component outside `client.tsx` (importing
  that file runs `mountClient()`).
- 056861e: Four fixes from a review of the changes since the last release:
  
  - `run_code` now answers with an error when the code throws a value that cannot
    be turned into a string, such as `throw Object.create(null)`. Before, the Deno
    executor wrote no result and the guest's worker posted nothing, so the call
    failed differently on each backend. The answer is now `[object Object]` on
    every executor, and a parity row pins it.
  - Session-start database reads retry only a dropped connection
    (`CONNECTION_CLOSED`, `ECONNRESET`), not a timeout (`CONNECT_TIMEOUT`,
    `ETIMEDOUT`). A timed-out attempt has already used a whole connect timeout, so
    retrying it could hold a bind for about 90 s after a start that had already
    failed.
  - `fatalOnMissingEnv` also treats a `MissingEnvError` thrown by a second copy of
    the SDK as fatal, so the model no longer retries a tool on every step against
    a variable that is still unset.
  - A workflow announcement that the caller talks over is logged at info as
    `Session announcement interrupted` instead of as a warning. Dropped and failed
    announcements still warn.
- 79c00a0: The coding `bash` tool now follows its call's deadline and abort signal:
  `runCapped` takes a `signal` that kills the process group the way its own
  deadline does, `bash` clamps its limit to `ctx.deadlineAt` and says "killed at
  the tool deadline" when that clamp cut it off. A host `ToolDef` can declare its
  own per-call `timeoutMs` (carried into `ToolsetEntry.timeoutMs`, as `clientTool`
  already was), and `bash` declares one covering its advertised 300s maximum — so
  the coding-agent template drops its global `toolTimeoutMs`.
- aebf5d1: Merge the duplicated capped body readers into readBody/readStreamCapped on
  @alexkroman1/aai/host-internal. The studio chat and session-init surfaces now
  answer an over-cap body with 413 instead of a dropped connection, and the
  workflow API's reader settles when a client closes mid-upload instead of parking
  forever.

## 0.28.0

### Minor Changes

- e6ce3fb: Evals: set up what a case's session connects to, and leave no run behind.
  
  - `describeEval` and `openEvalSession` take a client `location` (per case too,
    `null` to clear), recorded where the socket's `?location=` is, so "near me"
    cases no longer reach for `setSessionLocation` on `host-internal`.
  - A case's `beforeSession` runs before the session opens, for the rows
    `sessionContext` reads at connect.
  - `describeEval({ settleRuns: true })` waits for every workflow run (the ones
    `onSessionEnd` starts included) when a case ends, pass or fail.
  - `aai eval` names the keys it loaded from `.env`, and `describeEval` hands the
    agent that env when the suite passes none — the env `aai dev` would build.
  - `installStubClientTranscript` (`@alexkroman1/aai/testing/vitest`, and the
    runtime's `/testing/vitest`) installs `stubClientTranscript` for one test.

## 0.27.0

### Minor Changes

- 44a3a6f: AssemblyAI STT now defaults to AssemblyAI-STT-3.7-Realtime-Agent
  (`assemblyai-stt-3-7-realtime-agent`), AssemblyAI's recommended streaming model
  for voice agents, instead of `universal-3-5-pro`. It joins the U3 Pro family, so
  unset `languages` still sends `["en"]` and `formatTurns` is still not sent;
  Universal-3.6 Pro and AssemblyAI-STT-3.7-Realtime join the family too. Pin
  `assemblyAIStt({ model: "universal-3-5-pro" })` to keep the old model.

## 0.26.1

### Patch Changes

- 634ab80: Speak the dead-air filler ("I'm checking on this.") later and less often: the
  default `deadAirCoverMs` rises from 2400 to 3200 ms, the window a tool call arms
  rises from 1200 to 2000 ms, and the opening filler now targets 6.0 s after the
  caller's last word instead of 4.6 s.
- 634ab80: Lower the default `minTurnSilenceMs` (`turnTaking.minSilenceMs`, AssemblyAI
  `min_turn_silence`) from 250 to 50 ms, so a finished utterance commits ~200 ms
  sooner. Agents that turn continuation off should still set 1600.

## 0.26.0

### Minor Changes

- b84ac92: StartOptions.client names which signed-in client a durable run works for;
  stepEnv, requireStepEnv and stepEnvContext read that client's provider keys in
  place of the published ones when the host supplies per-client credentials.

## 0.25.0

### Minor Changes

- 857dd64: Add `announce(instruction)` to `SessionSpeech`: have the MODEL take an
  unprompted, queued turn about something code learned outside a tool (a webhook
  route, a page handing over a finished job, a timer), on
  `RouteContext.speech(sid)`, an `events` handler's `ctx.speech` and a tool's
  `ctx.speech`. It is the verb `workflows.start(…, { notify })` already used, now
  public; returns `false` for an ended session, a blank instruction or an S2S
  transport. `createRecordingSpeech()` records each as `announced`.
- 527baa3: Three fixes found by reviewing a production agent built on the SDK:
  
  - **Long texts no longer fail through Textbelt.** The Textbelt channel (and so
    `text_me`, `stepTextOwner` and `sendToChannel`) now makes a model's typography
    plain (curly quotes, dashes, `…`, bullets, odd spaces) before sending, and
    caps a text that still needs Unicode at 450 characters instead of 1,000. A cut
    ends in an ASCII `...`. Before, one curly apostrophe (or the channel's own
    `…`) switched a whole text to UCS-2, and Textbelt refused a long UCS-2 text
    with "Invalid phone number or bad request".
  - **A client's saved transcript can be erased and searched** (on
    `@alexkroman1/aai/experimental`):
    `stepEraseFromClientTranscript(clientId, { contains })` replaces each phrase
    with `[forgotten]` in every stored event of that client's sessions (transcript
    lines, tool arguments and results, state frames), so a "forget that" reaches
    the log the next session is replayed from.
    `stepSearchClientTranscript(clientId, query)` returns the matching committed
    lines, newest first. `stubClientTranscriptEraser` fakes the eraser in a spec.
    Backed by a new optional `SessionStateBackend.rewriteEvents` on the memory and
    Postgres backends (an in-place update, no schema change); the platform backend
    keeps no client log and answers `supported: false`.
  - **`composio().readOnlyTools` no longer strands the model on a parked result.**
    When Composio saves a large result to its workbench, which the read-only cut
    drops, the result now comes back with a note telling the model to ask for less
    instead of reaching for a tool it does not have.

## 0.24.0

### Minor Changes

- 5be57fd: Default AssemblyAI TTS to the voice AssemblyAI's docs default to: `aai-kyla`
  (`ASSEMBLYAI_TTS_DEFAULT_VOICE`, was `aai-jane`). With `language` set and no
  `voice`, `assemblyAITts()` and `stepSpeak()` now pick the service's default for
  that language (`es` → `aai-antonioluis`, `de` → `aai-magdalena`, `it` →
  `aai-giada`, `fr` → `aai-donatien`, `pt` → `aai-nelson`).
  `ASSEMBLYAI_TTS_VOICES` is now the docs' current list of 34 starter voices (it
  listed 11 older ones), so a voice from the docs no longer warns as unknown.

## 0.23.0

### Minor Changes

- 0dc9f04: tool({ requiresClient: true | "sentence" }) refuses a session with no client id
  before execute runs (a ToolRefusal with reason "no_client") and passes {
  clientId } as execute's typed third argument; adds the ToolClient type.
- 0dc9f04: Workflow runs can carry readable metadata:
  `ctx.workflows.start(def, input, { meta })` keeps a small flat record
  (string/number/boolean/null values, at most 16 keys and 2 KB as JSON — anything
  else makes `start` reject) with the run and returns it as `meta` on every run
  snapshot (`get`, `find`, `recent`, `findByKey`, the workflow HTTP run routes and
  `clientRunsRoutes` rows), so a tool that lists or cancels runs reads structured
  data back instead of parsing its label. `find` and `recent` also accept
  `statuses` (as `findByKey` does) to keep only runs in the named statuses. The
  platform stores it in a new nullable `workflow_runs.meta` column and re-checks
  it from the guest.
- d477713: The `open_meteo` builtin now reports which hours of each forecast day have
  precipitation: every `daily` row carries `precipitationHours`, the local hours
  (`HH:MM`) with a forecast amount above zero or a chance of at least 50%, each
  with its conditions, chance and amount. A dry day carries an empty list.
- cedc74f: The `open_meteo` builtin now reports each forecast day's `sunrise` and `sunset`
  as local `HH:MM` (null on a polar day or night), its peak UV index
  (`uvIndexMax`) and strongest wind gust (`windGustsMax`), and the current
  `uvIndex` and `windGusts`. Gusts are in the result's wind unit.
- 0dc9f04: The user's time zone is part of the session. `createBrowserSession` and
  `mountClient` now send the browser's IANA zone
  (`Intl.DateTimeFormat().resolvedOptions().timeZone`) as `?tz=` on every
  connection attempt; the new `timeZone` option overrides it (a string or a
  per-attempt getter) or opts out (`false`). The server keeps it only if it is a
  zone it knows, canonicalized, per session, and a tool reads it with the new
  `sessionClientTimeZone(ctx)` (beside `sessionClientLocation`;
  `createToolContext({ clientTimeZone })` seeds it in specs). When a session has a
  zone, the system prompt gains one line rendered at session start from the
  runtime's clock — "It is now Wednesday, December 2, 2026 at 5:04 PM in the
  user's time zone (America/New_York)." — fixed for the session so the prompt
  cache holds; with no zone (a phone call, an opted-out page) the prompt is
  unchanged.

## 0.22.0

### Minor Changes

- f731152: Add `speakable(text)` to the root: text bound for a TTS voice with its web
  addresses taken out (a markdown link keeps its label). `stepSayOnClient`, and so
  `ctx.sayOnClient`, now applies it to what it says and sends as `data.said`, so a
  link a model slipped into an announcement is never read out character by
  character.
  
  Add reminder-time helpers to `@alexkroman1/aai/experimental`, beside the
  zoned-time conversions: `nextClockTime` (the next time the caller's clocks read
  `"HH:MM"`), `firstOccurrence`/`nextOccurrence` (a `Repeat` of `"daily"`,
  `"weekdays"` or `"weekly"`, kept at the same wall-clock time across DST) and
  `spokenWhen` (a due time said back: "in 20 minutes", "tomorrow at 7 AM").

### Patch Changes

- f731152: The default system prompt now says what to do when a tool hands work off to a
  run that answers later: one short line in the caller's terms ("Checking your
  calendar.", "Sending that to Sam."), never a bare "On it" and never "when it's
  done" for a question. Before, "report results, never intentions" left that turn
  with nothing to say, and apps scripted a one-size line that answered a question
  as though it were an errand.

## 0.21.0

### Minor Changes

- 70e2bd4: Breaking: `useEvent<T>(name, callback)` is gone. A type argument let a wrong
  payload compile even for a name `ClientEventMap` declares. To assert an
  undeclared event's payload, annotate the callback instead:
  `useEvent("name", (data: T) => …)`. A `useEvent` schema check is now hardened. A
  validator that throws or rejects drops that one event with a warning, instead of
  crashing the tree or leaving an unhandled rejection. Async checks deliver in
  arrival order and never after unmount or an `event` change. The warning fires
  once per event name. `stubDelegate` now reports an unaccepted run with the
  subagent's whole revision budget, as the runner does. `createTestSession()`'s
  `apiUrl` is the `ws://…/websocket` URL a real session derives from its
  `platformUrl`.
- 3df3ae0: Breaking: `TypedDelegateResult` (what `ctx.delegate` and `stepDelegate` return
  for a `schema` speaker) is now a union on `accepted`. `object` is guaranteed
  only when `accepted` is `true`; a run whose every reply missed the schema comes
  back `accepted: false` with no `object` and a `complaint`. Code that read
  `result.object` without checking `accepted` stops compiling, because that read
  threw a `TypeError` on exactly that run. `stubDelegate`/`stubStepDelegate` now
  resolve a mis-shaped scripted reply `accepted: false` (as the real runner does)
  instead of rejecting, so a spec can exercise that branch; both use the same
  shape check.
- 3df3ae0: Testing helpers that need no casts. `@alexkroman1/aai/testing` adds
  `createRecordingSpeech()` (a whole `SessionSpeech` that records what was said),
  `createTranscriptSession()` (a transcript session with `lastEventIndex` and
  `tools` filled in), and `runSessionContext()` / `runSessionEnd()` (run an
  agent's lifecycle hooks with inert defaults). `fireEvent` now completes a
  partial context. `@alexkroman1/aai/testing/vitest` adds
  `installStubFetchRoutes()`. The new `@alexkroman1/aai-ui/testing` subpath adds
  `createTestSession()`, a sealed `BrowserSession` with no socket whose `Provider`
  runs the real hooks over it. `useEvent` now reads `ClientEventMap`, the
  declaration that already types `ctx.send`: a declared event's `data` is typed
  with nothing restated, and a callback annotated with the wrong payload is a
  compile error. `useEvent(event, schema, callback)` validates `data` at runtime
  against any Standard Schema and types it as the schema's output.
  
  The studio coding agent's copy of the authoring guide
  (`aai-guest-studio/studio-prompts`) picks up the new testing and `useEvent`
  sections; `aai-server` carries it to the guest image.

## 0.20.0

### Minor Changes

- b0f4c1e: Default listening (STT) audio to 24 kHz, the same rate as speaking (TTS). 24 kHz
  is the only rate AssemblyAI's Voice Agent API accepts in either direction, so
  the default S2S config no longer has to be re-pinned. The browser's pre-connect
  capture now guesses 24 kHz too, and the mic backpressure threshold grows to keep
  about two seconds of audio.

### Patch Changes

- 2d58270: Type `stepDelegate`'s structured result: it is now overloaded like
  `ctx.delegate` (`DelegateFn`), so a subagent declared through
  `speaker({ schema })` answers with `object` typed as the schema's output instead
  of needing a cast.

## 0.19.2

### Patch Changes

- 3d11776: open_meteo: a "lat,lng" location — the session's browser geolocation fix, or one
  the model passes — is forecast at those coordinates instead of sent to the
  place-name geocoder, which read "41.88,-87.63" as "-87." and found nothing.
  Units the caller did not choose come from the time zone the forecast names.

## 0.19.1

### Patch Changes

- 195da8e: google_places: a session location that is a "lat,lng" pair (a browser
  geolocation fix) is used as the coordinates directly. It was sent to Places text
  search, which rejects coordinates with a 400, so located sessions got no
  location bias and no drive times or distances.

## 0.19.0

### Minor Changes

- 6307108: Experimental (`@alexkroman1/aai/experimental`), moved in from an app that had
  written them for itself:
  
  - **A Composio read-only gate.** `composio()` clients gain `action(ctx, slug)`
    (the catalog entry, cached for six hours), `isReadAction(ctx, slug)` and
    `readOnlyTools(ctx, tools)`. `readOnlyTools` cuts a Composio MCP tool map down
    for a job nobody confirmed a change for: search and schemas pass,
    `COMPOSIO_MULTI_EXECUTE_TOOL` runs only when every action in the call is a
    read, and the workbench is dropped. The rule is `composioActionOnlyReads`: a
    `readOnlyHint` with no change hint, no web toolkit and no input naming a
    destination. It fails closed.
  - **Time-zone conversions.** `isTimeZone`, `civilDateIn`, `clockTimeIn` and
    `zonedInstant` convert between an instant and the caller's `YYYY-MM-DD` /
    `HH:MM` in their IANA zone. They are DST-safe: a time the zone skips lands
    past the gap rather than an hour early.
- cad7bf8: The AssemblyAI STT's default maxTurnSilenceMs (the ceiling that force-ends a
  turn regardless of content) drops from 3500 to 1500 ms. A tau2-bench retail
  comparison found the semantic endpointer often not committing in noise: callers
  re-prompted 162 times, against 24 for a stack with a forced commit. Agents that
  relied on the longer pause tolerance for hesitant callers can restore it with
  turnTaking: { maxSilenceMs: 3500 }.
- 5ec6afc: AssemblyAI STT now defaults to English on Universal-3.5 Pro (the default model):
  an unset `assemblyAIStt({ languages })` on that family sends
  `language_codes=["en"]` (`ASSEMBLYAI_STT_DEFAULT_LANGUAGES`), turning its
  code-switching off. Unset used to mean code-switching across 18 languages, which
  on English calls turned backchannels ("mm-hm") into non-English text the
  pipeline treated as caller turns. Other streaming models are unchanged: unset
  still sends no `language_codes`. An explicit list is still sent exactly as
  given, on any model; pass `languages: []` to opt back into full code-switching,
  or several codes (`["en", "es"]`) to code-switch within a set.
  `assemblyAIS2s({ languages })` is unchanged.
- de5f82a: llm() takes an optional contextWindow (tokens). A pipeline session budgets each
  request against it, so a model off the AssemblyAI gateway catalog (a Cerebras
  model, say) is no longer trimmed as if it had the smallest known window (32,768
  tokens). A fallback([...]) is budgeted against its smallest member; a declared
  window is capped at the largest the catalog carries.

### Patch Changes

- ac622a2: Add experimental `assemblyAIExperimentalStt()` (on
  `@alexkroman1/aai/experimental`): runs a request/response transcription model on
  AssemblyAI's transcribe endpoint (`POST /v1/transcribe`, default
  `nemotron-3-5-transcribe`) as a pipeline STT stage, with host-side turn
  segmentation on a level gate.
- 2dbf3c0: A tool that keeps failing now tells the model to change strategy. The
  failed-call note already listed every failed attempt and refused an exact
  repeat, but a model that changed one character per call never tripped it: on a
  tau2-bench retail run one call sent ten email variants across three turns and
  never switched identifier. Once one tool has failed four times since the last
  success, the note now also says to stop varying the value and either look the
  caller up by a different identifier or read back what it has and ask them to
  spell it. Four, not three, because the prompt's own spelling-recovery ladder
  legitimately takes about four lookups. In an offline replay of that call,
  guessing another variant after the fourth failure fell from 7 of 20 samples to 1
  of 20.
  
  The default system prompt's TOOLS section also says that a choice from a fixed
  list (a reason, a category, a payment method) is the caller's to give: ask for
  it rather than sending the first or likeliest option. The same run's agent
  recorded every cancellation as "no longer needed" without asking.

## 0.18.2

No changes in this release.

## 0.18.1

No changes in this release.

## 0.18.0

### Minor Changes

- f1a994b: Simplify the agent authoring surface, and move every template onto it.
  
  Slots and dialogs: `slot.tool`/`slot.updateTool` take the dialog gate (`dialog`,
  `when`, `send`, `sendFrom`, `reset`) plus `require`, `prepare` and `report`;
  `slot.transact`; `after` runs on every store; `sessionSlot` accepts a plain
  default and `sync: true`, `empty`; `SlotValueOf`/`SlotDraftOf`; `when` is
  optional on `dialog.tool`; `sendFrom` has a field form and a second-argument
  form; `DialogStateSpec.onEnter`; `inputSchema` may be omitted or `undefined`.
  
  Agent definition: `listing` (the registry line; `description` is a deprecated
  alias), `promptContext` appended under `system-prompt.md`, `tool({ ui })`,
  `withInstruction`/`instructionOf`, `ctx.turn`/`ctx.now()`,
  `AgentSessionContext.turn`, `SessionEndContext.transcript`/`slots`,
  `apiKeyRoute`, call briefs on `stepPlaceCall` (`readCallBrief`), `agent()` and
  `workflowApp()` generic over their `workflows` map.
  
  Workflows: `workflows/<name>.ts` is discovered;
  `ctx.poll({ first, slowAfterMs })`, `ctx.report`, `ctx.key`,
  `ctx.waitForSignal`/`signalToken`, `workflows.signalRun`/`latest`/`live`, held
  signals, the `workflow_status`/ `workflow_progress`/`workflow_cancel` builtins
  with `describeRun`/`cancelNote`, `WorkflowInputOf<typeof schema>` and the
  two-phase `workflow({...}).body()`, `StepOptions.maxWaits`, run
  `startedAt`/`settledAt`, `transcribeUploadDurably`, `transcodeUpload`,
  `stepSpeakToUpload`, `fatalOn`/`orFatal`, `stepWebhookUrl({ optional })`,
  `UploadInfo.label`, `workflowApp()` defaulting `requiredEnv`.
  
  Client: `theme: { primary, mode }`, `mountClient({ css })`, tool icons from the
  def, `SessionStateDot` from the theme, hooks typed by the app def
  (`useWorkflowSubmit<typeof agentDef>("name")`), `submission.timing`/`scope`,
  `<WorkflowFields>` rendering `string[]` and `{ name, text }`, `routeFetch`
  headers, `useRoute` polling.
  
  Testing: typed `run(toolDef)`, `toolResultIn(calls, toolDef)`,
  `lastStateIn(events, slot.projected)`, `expectSlotContract`, `describeAgent`,
  `sessionEvent`/`fireEvent`, `installStubWorld`, `installStubGateway` seeding the
  key, `describeEval({ steps })`, `evalRunOf`, `runWorkflow(agentDef, name, …)`,
  `createRouteContext`.
  
  Breaks while on 0.x: `ToolRunner` is an overloaded interface, `ToolDef`'s schema
  parameter admits `undefined`, `WorkflowInputOf` reads a schema or a declaration,
  `stepTranscribeUpload` resolves `{ audioUrl, source, size }`,
  `eventsOf`/`isEvent` moved to the `testing-events` capability and the
  `WorkflowInputOf` family to `workflow-readings`,
  `RouteContext.sessionTranscript` is required, `installStubWorld` returns `files`
  and takes `uploads` as one object.
  
  Hardening from an adversarial pass over the new surface: a returned
  `ToolFailure` from an `updateTool` body, `report` or `transact` stores nothing;
  `reset: true` runs after `require`/`prepare` and its `send` is honoured;
  function-form `sendFrom` narrows on slot tools and `sendFrom: "field"` naming a
  non-event field is a compile error; nested `$instruction` keys are lifted;
  plain-value slot defaults are checked at declaration; `workflowApp()` takes no
  `workflows`, a def with none refuses every typed hook name, `isWorkflowDef`
  requires a `workflow()`-made def, nested `workflows/**` defs are refused and a
  def declared under a name is not re-registered under its file; `sync: true`
  projections are claimed by every agent form; signal holds need a live run,
  `maxWaits` counts only a NAMED delay, the builtins see live runs first, the text
  agent scopes `ctx.workflows` by session; `TranscribeDurablyOptions`/
  `PollOptions.maxWaits`; a missing upload or key is fatal; call briefs survive
  TwiML whitespace and surrogate pairs, `readCallBrief` refuses a multi-line id
  and trims the secret, `x-api-key` reaches a deployed route; `onSessionEnd` fires
  once; `useRoute` resets on a path change and refuses a negative `pollMs`;
  `routeFetch` headers are case-folded; an empty run `key` is refused on both
  ends; `<WorkflowFields>` reads nullable enums, literal unions and numeric
  selects; the theme forms are exclusive; `installStubGateway({ apiKey: false })`
  clears the env; `fireEvent` refuses an empty `events` map.
  
  The old forms each of these replaced are REMOVED, not deprecated: `agent()`
  takes no `description` (write `listing`), no `systemPrompt` (write
  `system-prompt.md` beside `agent.ts`, plus `promptContext` for computed text; a
  host sets a prompt on the lowered def with `withSystemPrompt`) and no
  `syncState` (declare the slot `sync: true`); `mountClient` takes no `name` or
  `tools` (both come from the agent's own client config); `runWorkflow`'s options
  carry no `name` (the agent form names the run); and every testing helper reaches
  a tool by its DEF, never a name string — `run`, `runTool`,
  `toolResultIn`/`lastToolResultIn`/`toolResultsIn`/`toolArgsIn`,
  `parseToolInput`/`toolInputIssues` (no agent argument either), `turnCalling`,
  `expectCalled`, and the claimed `expectToolOk<T>`/`expectDialogOk<T>` overloads.
  A roster tool is reached through its speaker's `tools` map, a builtin through
  `builtinTool("workflow_cancel")` on `@alexkroman1/aai/tools`. Epochs:
  `aai:agent` 2, `aai:testing` 2, `aai-runtime:testing` 2,
  `aai-runtime:eval-assert` 2, `aai-ui:client` 2, each with the previous epoch
  dropped.
- 1f6553d: New pipeline defaults, measured on tau2-bench retail: `minTurnSilenceMs` 1600 →
  800, `interruption.continuationWindowMs` 2500 → 3500, and `assemblyAIStt` now
  sends `vad_threshold` 0.02 (`DEFAULT_VAD_THRESHOLD`; it sent nothing before, so
  the service's 0.2 applied). The 800 ms floor relies on continuation re-joining a
  turn split mid-sentence — an agent that sets `continuationWindowMs: 0` should
  also set `minTurnSilenceMs: 1600`. At 0.02 a caller voice the service gate had
  dropped entirely is heard; watch background-speech leakage in noisy rooms.
- 5a7e065: A tool can declare `effect: "handoff"` (`ToolEffect` is now
  `"read" | "write" | "handoff"`) to mark a transfer that ends the agent's part of
  the call. In a voice pipeline such a tool runs only when one of the caller's
  last two turns asks for a person (an English phrase list), or when the model
  calls it again after a further caller turn. Otherwise the model is told the
  transfer was NOT made and how to keep helping. Agents that declare no handoff
  are unchanged. The roster's `handoff` speaker switch carries no effect and is
  not gated. On tau2-bench retail, sims that transferred passed 17% of the time
  against 69% for those that did not, and 20 of 24 transfers were in failed sims.
  Replayed at those 24 transfers, the gate ran 9 of 12 samples at the expected
  transfers. Unwanted transfers fell from 22 of 60 to 9, all after the caller had
  asked for a person.
- e7cc510: Voice input for the studio composer via AssemblyAI's dictation API, with every
  piece available to framework users. The SDK adds `transcribeDictation()`,
  `handleDictationRequest()` (a web-standard `Request → Response` dictation route:
  body cap, call, `{ text } | { error }` reply) and the `DICTATION_*` limits on
  `@alexkroman1/aai/experimental`; `stepTranscribeSync` now builds on
  `transcribeDictation`. aai-ui adds `useDictation` (record one clip, hand it to
  your `transcribe` callback, get the words back; `buttonProps` and `disabled` for
  the mic button), `dictationTranscriber` (the matching `transcribe`) and
  `appendDictation`. The studio gains `POST /studio/dictation` on the caller's own
  key and a mic button in the chat composer.
- 1f6553d: The default AssemblyAI `min_turn_silence` (`DEFAULT_MIN_TURN_SILENCE_MS`,
  `turnTaking.minSilenceMs`) is now 250 ms instead of 800. On `universal-3-5-pro`
  it is the end-of-turn completeness CHECK, not a force-end, so it is the latency
  floor on every finished utterance. An unfinished sentence still stays open until
  `maxTurnSilenceMs` (3500, unchanged). On Full-Duplex-Bench v1.5 (498 scenarios),
  the median wait from the caller's last word to the commit fell 1.52 → 0.94 s
  (800 → 250), and interruption response latency 2.71 → 2.04 s, with no rise in
  split turns. Not yet re-measured on tau2-bench, where spelled names and dictated
  IDs are what the earlier, higher values protected; continuation re-joins such a
  split once the caller resumes. An agent that dictates identifiers, or that turns
  continuation off, should set its own value.
- 1f6553d: `turnTaking.preemptiveGeneration` now starts its speculative reply once an
  interim transcript's text has held still for `PREEMPTIVE_QUIET_MS` (300 ms). It
  used to wait for an interim at 0.9 end-of-turn confidence, but the default
  pipeline STT (`universal-3-5-pro`) reports 0 on every interim and 1 only on the
  final. So the flag did nothing: 0 adoptions in 1370 LLM turns of a
  Full-Duplex-Bench v1.5 run with it on. With the quiet window, adopted
  speculations started 0.8-2.1s before the final. The window restarts only when
  the normalized text changes. The adoption checks (exact final match, history,
  system prompt, no tool call) are unchanged, and the flag stays off by default.
  `PREEMPTIVE_CONFIDENCE_THRESHOLD` is removed from `host-internal`.
- 1f6553d: `assemblyAIStt({ vadThreshold })`: set the streaming service's voice-activity
  threshold (`vad_threshold`). Unset sends nothing, so the service default still
  applies. Lower it when a caller's speech goes unheard entirely — no
  `speech.started`, no transcript — rather than mis-heard.
- 1f6553d: Continuation: when the caller starts speaking again within
  `interruption.continuationWindowMs` (default 2500ms, `0` disables) of a
  committed turn, that speech is treated as the rest of the turn — the reply
  already answering the first fragment is cut, and the agent answers once the
  caller finishes. Covers callers who pause mid-sentence (reading out a ZIP,
  recalling an email) and were split into two turns, where the agent used to reply
  to half the sentence first. Respects `interruption: "off"` and a held floor,
  goes through false-interruption recovery so noise resumes the reply, and is
  capped at two per ten seconds so re-prompting cannot starve a reply.
- 1f6553d: An authored tool can now declare what it does to the world:
  `tool({ ..., effect: "write" })` (`ToolEffect` is `"read" | "write"`) marks a
  write, and the pipeline then runs it only on a caller turn that did not start
  while the agent was talking. The field is carried from `ToolDef` to the wire
  `ToolSchema.effect` (through `tool()` and session-slot tools alike). The SDK's
  own coding tools `write_file`, `edit_file` and `delete_file` are marked.
- 1f6553d: Two pipeline safeguards for tool-using voice agents.
  
  A tool schema may declare `effect: "write"` to mark it as a write. The pipeline
  then runs it only on a caller turn that did not begin while agent audio was
  playing (filler included); otherwise the model is told to ask for confirmation
  and wait. On tau2 retail, three writes ran on a backchannel spoken over the
  agent's question. Tools without it are unchanged.
  
  The proper nouns in tool results (names, products, cities) are now pushed to the
  STT as keyterms for the rest of the call, through a new optional
  `SttSession.updateKeyterms`, which AssemblyAI implements with `keyterms_prompt`.
  On tau2 retail, "pet bed" was transcribed "MedBed" and "Rossi" as "Rafi" after
  the agent had already looked both up.

### Patch Changes

- 1f6553d: The pipeline's opening dead-air filler is now timed from the caller's last word
  instead of from the commit. AssemblyAI STT reports how long ago the last word
  ended (`SttTurnMeta.trailingSilenceMs`), and the turn's first filler window is
  `DEAD_AIR_OPENING_TARGET_MS` (4.6 s) minus that wait, floored at 0. The target
  is derived: it is the latest point a filler is still heard before tau2's
  simulated caller re-prompts at 5.0 s, given the measured playout latency. On 62
  tau2 retail turns, replaying the fixed 2.4 s window against the anchored one
  gave fillers fired 25 → 22, fillers made redundant by the answer 11 → 9, and
  caller re-prompts first 7 → 3. Without word timings, or on a typed or chained
  turn, the fixed window applies as before.
- 1f6553d: System prompt: a yes covers the action exactly as agreed — when a tool rejects a
  value and the only way forward changes what the caller agreed to, ask again
  before writing, and never promise an outcome the tool hasn't confirmed; when two
  requests would each lock the same record, say so before doing either; and a
  reply ending in `[interrupted]` was only partly heard, so say again what the
  caller missed.
- 1f6553d: The default prompt now says how to make a "cheapest" or "most expensive" choice:
  across every available variant the record lists, holding fixed only what the
  caller said must stay, never an unavailable variant, and priced from the chosen
  variant's own field. On tau2 retail the model kept the current item's options (a
  shoe's size rule applied to every item; a lamp matching the old colour taken
  over the cheapest), which was 9 of the 13 writes with wrong arguments in a
  114-task run. This is not yet measured by replay.
- ac38a37: Every doc example in the SDK now compiles: a fence whose point is another file
  (a tool reading a slot from shared.ts, a workflow body beside the agent.ts that
  declares it, a spec importing the tool it runs) carries that file as // file:
  sections, which the doc-example gate compiles at their paths. The workflow()
  docs imported WorkflowContext from a subpath that does not exist; they now
  import it from the root.
- 1f6553d: Templates: mark twelve more tools that commit an effect as writes
  (`effect: "write"`); the agent guide says what a declared write turns on.
- 6a967bc: Document the turn-taking end-of-turn window
  (turnTaking.minSilenceMs/maxSilenceMs and assemblyAIStt's
  minTurnSilenceMs/maxTurnSilenceMs) in the authoring guide, and correct the
  maxTurnSilenceMs doc comment's stated default to 3500.
- 1f6553d: The default prompt's confirmation rule no longer lets a request stand in for a
  yes when the agent's own instructions require an explicit confirmation, and it
  says what a yes is: an answer to a question the caller heard. A backchannel
  ("uh-huh") over the agent's speech is not agreement, and a yes after a reply
  that ended in `[interrupted]` cannot answer a question the cut removed, so the
  agent asks again before acting. On tau2 retail, three writes ran without a heard
  yes, one of them licensed by the old "the request is the authorization" line.
  This is not yet measured by replay.
- 1f6553d: The default prompt's lookup-recovery ladder now handles a spelling that is
  itself mis-heard. Once a spelled value has failed, the agent asks for each
  letter with a word ("S as in Sam, F as in Frank") and sends only the letters,
  because letter names like S/F and M/N sound alike over a voice line. The
  letter-confusion retry also swaps every copy of a confused letter at once. On a
  tau2 retail call the caller spelled S-S three times, was transcribed F-F each
  time, and the agent transferred after six failed lookups. This is not yet
  measured by replay.
- 1f6553d: System prompt: lookup recovery. Send each field only a value the caller gave for
  that field (digits inside an email are never a ZIP — look the caller up by email
  instead); treat a spoken correction ("Sofia with an F") as a spelling even when
  the transcript wrote the common form; try other romanizations of a name, and
  change something on every retry; when asking, have the caller spell the failed
  name one letter at a time; and never transfer over a failed lookup of the
  caller's own account before it has been spelled. On replayed tau2 retail
  recoveries through TTS and STT, authentication after a failed lookup rose from
  56% to 76%.
- 1f6553d: System prompt: on a blocked request, make every allowed change before any
  transfer, offer the allowed version as an action, and treat pushback as no new
  problem.
- 1f6553d: The default prompt's TOOLS section now carries the policy rules that two
  published tau2-bench prompt studies converged on (Migliaa's airline prompt, IBM
  ALTK-Evolve's retail playbook): check the policy against the fetched records
  rather than the caller's claims or a tool's acceptance, do only what was asked,
  treat a described choice as a search over every option, confirm the whole
  request ONCE (opening "Nothing's changed yet.") and then make every write that
  yes covered without asking again, and transfer a blocked request only after the
  caller has heard and answered the obstacle. The confirmation bullet exempts that
  one reply from SPEAKING's two-sentence cap and no-preface rule (stated in TOOLS,
  so a tool-less agent's prompt names no section it lacks), and the record and
  policy rules name the records generically rather than a retail profile. Every
  agent with tools gets them; an agent's own instructions still win on policy.
  Neither study ran on voice, and this is not yet measured here.
- 1d6304d: composio(): two calls that lose the same Composio session at once now share one
  remake, so neither fails with a 404 when the session store's delete is slower
  than its get
- fccf609: Bound three guest resource bypasses found by adversarial testing: the coding
  tools' `grep` runs a model-supplied regex in a terminable worker (a catastrophic
  pattern no longer wedges the whole process), `run_code` caps the console output
  it keeps, and the studio's `download_to_workspace` stops reading a response at
  the file cap instead of buffering it whole.
- 1f6553d: System prompt: a name, email address or lettered code the caller only said is
  spelled letter by letter and read back once — with a word for each letter that
  sounds like another — and confirmed before it reaches a tool. This replaces "try
  it before asking for it spelled": a homophone ("Mei" heard as "May") is a
  correct transcription, so only the caller's letters recover it. Digits said one
  by one need no spelling, and a value already confirmed is never asked again.
- 1f6553d: AssemblyAI TTS now sends a `KeepAlive` frame when its socket has been quiet for
  `TTS_KEEPALIVE_INTERVAL_MS` (30 s). The service closes a socket that receives
  nothing for 120 s, and the pipeline treats that close as fatal, so a long
  stretch with no agent speech used to end the call: on a tau2 retail run the
  session tore down and the agent answered none of the caller's next four
  utterances.

## 0.17.0

### Minor Changes

- b1d73be: Shrink the shapes on the SDK's contracted surface that keep producing breaking
  changes. Breaking:
  
  - **Every exported object type carries a direction**: options, config and
    declarations are `@input`; contexts, results, handles and testing records are
    `@sealed`.
  - **Toolsets are plumbing**: `Toolset`, `ToolsetEntry`, `ToolExecutor` and
    `ToolSource` moved to `@alexkroman1/aai/manifest`, and `AgentDef.toolsets` is
    gone from the public type (`ResolvedAgentDef` on `/manifest` carries it).
    `ToolBearingAgent` no longer names `toolsets`.
  - **Implementation budgets moved to `/internal`** (or `/host-internal`):
    `TRANSCRIBE_SYNC_ENDPOINT`, `TRANSCRIBE_*_TIMEOUT_MS`,
    `TRANSCRIBE_WINDOW_BYTES`, `STEP_SPEAK_TIMEOUT_MS`, `DEFAULT_CALL_*`,
    `DEFAULT_CLIENT_ACK_TIMEOUT_MS`, `DEFAULT_CLIENT_RETRY_MS`,
    `CHANNEL_POST_TIMEOUT_MS`, `DEEPGRAM_DEFAULT_ENDPOINTING_MS`,
    `MCP_TOOL_NAME_MAX`, and the coding tools' `BASH_TIMEOUT_*`, `GLOB_LIMIT`,
    `READ_LIMIT`, `CODING_TOOL_DESCRIPTIONS`. Constants that stay public are typed
    as their primitive.
  - **The session event vocabulary is declared, not inferred from zod**:
    `SessionEventMap` is written out; `SessionEventSchema` moved to
    `@alexkroman1/aai/protocol`, typed `z.ZodType<SessionEvent>`. A `"*"` handler
    receives the open `AnySessionEvent` envelope. `SessionErrorCode`,
    `AgentTranscriptRecovery` and an event's `stage`/`limit`/`direction` are open
    (`| (string & {})`). `EventMapOf` and `SessionEventTypeList` are removed;
    `SESSION_SOURCED_EVENT_TYPES` moved to `/internal`. `SessionEventMeta`,
    `RestoredToolCall` and `ClientConfigResponse` are declared types, and their
    schemas are typed `z.ZodType<T>`.
  - **Catalogs are plain arrays**: `ASSEMBLYAI_TTS_VOICES` is
    `readonly AssemblyAITtsVoice[]`, `TRANSCRIBE_MODELS` is `readonly string[]`.
  - **Closed unions an author receives are open**: `PlacedCallStatus`,
    `ToolRefusalReason`, `Message.role`, `ClientUnreachableReason`,
    `SpeechOutcome`, `ClientRunStatus`, `FfmpegFailureKind`,
    `ClientTranscriptMessage.role`, `StubTranscribeLeg`, `FetchRouteHit.outcome`
    and `.via`.
  - **`dialog()` no longer names XState types**: `Dialog<E>` is generic over its
    events only, `Dialog.machine` is `unknown`, and the machine overload takes the
    SDK-owned structural `DialogMachine`.
  - **`SlotStore.write(key, value, { durable })`** replaces the positional boolean
    (durable by default); `createSlotStore()` joins `/testing`.
  - **`MetricsSample` is its own `@input` interface** rather than an `Omit` of the
    event; `MetricsCollector.collect` takes the event or a sample.
  - **`routeResponse(status, body, { headers })`** can set response headers.
  - `RunSnapshotOverrides` is derived from `WorkflowRunSnapshot`;
    `ValidatedRouteRequest` is `RouteRequest<Body>`;
    `AssemblyAISttOptions.languages` is `readonly string[]`.
  - The `testing` and `agent` capabilities were split for size (`testing-steps`,
    `testing-network`, `testing-workflow`, `testing-client`, `testing-deploy`;
    `agent-routes`, `agent-mcp`, `agent-session`); the subpaths are unchanged.

### Patch Changes

- a8a37ac: Tag `PlaceCallOptions` `@input`: an author builds it and the SDK only reads it,
  so the API contract gate now treats a member becoming optional, or a union in it
  widening, as compatible. No signature changes.
- 8f93cca: Fix SDK response error propagation, partial file writes, stream cancellation,
  synchronous slot updates, callable schema conversion, fallback provider
  validation, and ownership claim isolation.
  
  Prevent canceled browser sessions from requesting microphone access after lazy
  audio loading completes.

## 0.16.0

### Minor Changes

- 06d09d5: AssemblyAI streaming TTS now follows the documented API
  (https://www.assemblyai.com/docs/tts): it dials
  wss://tts.us.assemblyai.com/v1/ws (or tts.eu.assemblyai.com, which
  assemblyAIPipeline({ region: "eu" }) now selects), sends voice_id instead of the
  retired voice param, and splits Generate text at the 2000-character per-frame
  cap, so a long stepSpeak no longer fails. Breaking: voices are voice_id slugs —
  assemblyAITts({ voice: "aai-jane" }), not "jane" — and ASSEMBLYAI_TTS_VOICES is
  now a tuple of the 11 library slugs, every one of which speaks all six
  languages; ttsVoiceIds, ttsVoiceInfo and AssemblyAITtsVoiceInfo are removed (use
  z.enum(ASSEMBLYAI_TTS_VOICES)), as is the voice/language mismatch check.

## 0.15.5

No changes in this release.

## 0.15.4

No changes in this release.

## 0.15.3

### Patch Changes

- 4a291dd: Studio packages reuse shared SDK helpers (runCapped, LogLine/formatLogTime,
  estimateMessageTokens, walkWorkspaceFiles, ai UI-message helpers) instead of
  hand-rolled copies; the studio adopt fetch now aborts on timeout.

## 0.15.2

No changes in this release.

## 0.15.1

No changes in this release.

## 0.15.0

### Minor Changes

- 851a4ab: Outbound calls connect on the managed platform: `stepPlaceCall` now dials Twilio
  with a webhook (`<agentUrl>/phone?…`) instead of inline TwiML, the platform's
  `/:slug/phone` and a self-hosted server's new HTTP `/phone` pass the call's
  parameters into the stream, and `agentUrl` defaults to the agent's own public
  URL. `stubPlaceCall` records `webhookUrl` (was `streamUrl`) and takes
  `publicUrl`. `outbound-call-agent` no longer needs `CALLER_AGENT_URL`.

## 0.14.4

### Patch Changes

- d266c27: Route `agent({ routes })` on the managed platform: `/:slug/api/*` now forwards
  to the agent's sandbox (per-IP rate limited), so a deployed page's
  `fetch("api/…")` no longer 404s.

## 0.14.3

### Patch Changes

- d648b81: Agents can press phone keys: `sendDtmf(ctx, keys)` (on
  `@alexkroman1/aai/experimental`) plays DTMF tones into the session's audio,
  which a `WS /phone` call carries to the carrier in-band, so an agent can answer
  an automated phone menu ("press 1 for…") or enter an extension.
  `sentDtmfCalls(ctx)` reads back what a `createToolContext` tool pressed. The
  outbound-call-agent template gains a `press_keys` tool and prompt guidance for
  phone menus.

## 0.14.2

### Patch Changes

- d66b0c3: Rewrite hand-rolled state machines as XState statecharts: the AssemblyAI TTS
  cancel/reconnect lifecycle, the platform socket reconnect loop, the pipeline
  session lifecycle and push-to-talk turn, the browser session connection
  lifecycle, the workflow form submission, and the `aai dev` restart supervisor.
  Share one backoff reconnect loop (`createBackoffLoop` in `/internal`) between
  the inbox and studio event stream.

## 0.14.1

No changes in this release.

## 0.14.0

### Minor Changes

- 99400e3: BREAKING (testing API): fold routeStepFetch, StepRoute and StepUnmatched into
  stubFetchRoutes — pass it the list of legs (a model's stubGatewayRoute().route
  first), with the new globalFetch: false option to route only the step fetch.
  Remove installFetchRoutes (use stubFetchRoutes plus onTestFinished(net.restore))
  and createProgressStream (use ReadableStream.from). commandedBuiltins is no
  longer exported; expectPromptBuiltinsDeclared returns the same list.

### Patch Changes

- 5fa348b: Pay down debt-report ledgers: share the cause-chain walk, the runtime-file copy
  and the tool-message list normalizer; drop four `as never` casts behind typed
  seams
- f6aa687: `defineAgentTestConfig()` now sets `restoreMocks`, `unstubEnvs` and
  `unstubGlobals`, so a scaffolded project's specs no longer leak a `vi.spyOn`,
  `vi.stubEnv` or `vi.stubGlobal` into the next test. Pass
  `test: { unstubGlobals: false }` (or any of the three) to opt out.
- 67f7354: `ProjectFiles.tools` (on `@alexkroman1/aai/testing`) spells out its type,
  `Readonly<Record<string, unknown>>`, instead of naming `ToolModules`, a type no
  testing capability owned. The type is the same, so nothing that compiled before
  stops compiling.
- 8820f2c: Replace truthiness-guarded conditional spreads with explicit presence checks
  (omitUndefined, != null, === true), so an empty-string body forwarded to a guest
  is no longer dropped; guard-invariants rule 22 is now enforced at zero.
- f869b6a: Use the shared isRecord guard in standard-schema issue paths and the eval
  partial matcher
- 5fa348b: Give every module a co-located test and remove every vi.mock: collaborators the
  specs used to mock by module are now optional injected seams that default to the
  real implementation
- 5ded42b: Test-only: the procedure spec's actor honours its abort signal; no runtime
  change.
- 99400e3: Internal: the /testing fakes share one scripted gateway, script router, schema
  check, step-fetch recorder and recording slot. No signature or behaviour change.

## 0.13.0

### Minor Changes

- The first `0.x` release. Versions 1.0.0 through 18.0.0 were pre-release history and are not carried forward; this line restarts at 0.13.0, the lowest `0.x` not already on the registry. During `0.x` a breaking change is a minor bump.
- Every deprecated API is removed: `createRuntimeServer` (use `createServerForRuntime`), `AgentInstructions` (`Exclude<AgentSystemPrompt, string>`), `StaticAgentParams` (`WorkflowAppAgentParams`), `scriptedToolContext` and its two types (`createToolContext` takes the `generate`/`delegate` scripts and exposes `ctx.model`/`ctx.desk`), `SessionSlot.projection(view)` (declare `sessionSlot(key, create, { view })` and pass `slot.projected`), the record form of `agent({ syncState })` (pass a projection or a list), and `aai test --all` (now a usage error).
- Every legacy fallback is removed: `session.configured.sessionId` is required and `?resume=1` is gone, the platform base URL is read only from `AAI_PLATFORM_BASE_URL`, and a configuration with no stages is S2S only with an explicit `s2s` descriptor.
- Every API contract epoch restarts at 1.

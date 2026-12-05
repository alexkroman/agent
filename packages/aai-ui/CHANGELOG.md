# @alexkroman1/aai-ui

## 0.29.0

### Minor Changes

- 79c00a0: `@alexkroman1/aai-ui/testing` now exports `stubGeolocation(permission)`, a fake
  `navigator.geolocation` and `navigator.permissions` for specs of a page that
  uses `browserLocation()`. The rest of `navigator` is left alone, so `userAgent`
  is still there for react-dom. The stub records each `getCurrentPosition` in
  `asks`. Each call waits in `pending` until the spec answers it with
  `pending[i].ok(lat, lng)` or `.fail(code)`. A spec can change the permission by
  assigning to `permission`, and `"unsupported"` removes the Permissions API.
  `restore()` puts back exactly what was there before.
- 18a3880: `createTestSession()` from `@alexkroman1/aai-ui/testing` now drives the real
  `useInbox()`. A `useInbox()` mounted over a test session holds `session.inbox`
  instead of opening a `WS /inbox` socket. `session.inbox.deliver(notice)` hands a
  notice to the hook through its real busy, playback and `onNotice` path, plus the
  same repeat rules as a socket. It returns `"ack"` or `"busy"`. Assign
  `session.inbox.connected` to drop or restore the inbox. `session.inbox.options`
  is the hook's last options. Specs no longer need to mock `useInbox`. Pass
  `inbox: false` to keep the real socket for a spec that stubs `WebSocket` itself.
- 18a3880: `useTapToTalk` takes `beforeConnect`, a promise a tap awaits before it dials.
  Pass `browserLocation().request` so the call carries the location it asks for.
  It is called inside the tap, a second tap while it is pending is ignored, and a
  hang-up abandons the attempt. If it rejects, the rejection is logged and the
  call still connects, because a missing location only means no `location` is
  sent.
  
  The hook also returns `look`: `"off"`, `"connecting"`, `"listening"`,
  `"thinking"`, `"speaking"` or `"error"`, one value for a light ring or a status
  line. The new `TapToTalkLook` type names it.
  
  `pinAudioSession: true` pins the iOS audio session to `"play-and-record"` at
  mount, so a start chime played before the mic opens is not cut off.
  
  The home-assistant template's ring now shows `look` instead of deriving its six
  states by hand.

### Patch Changes

- 18a3880: The SDK's doc comments and the shipped templates now describe the replay engine
  as it is: durability is `ctx.step(...)`, and "the engine" retries a step. They
  no longer mention `"use step"` / `"use workflow"` directives, a builder that
  scans `workflows/`, or the removed Workflow DevKit. `publicWebhookUrl`'s doc
  names the webhook route it composes. The studio's coding agent is told the same
  rule: a workflow body lives in `workflows/*.ts`, and clocks, randomness and
  network calls go inside a `ctx.step(...)` callback.
- 79c00a0: `useToolCallStart` and `useToolResult` keep firing after a reconnect whose
  `history.restored` carries fewer tool calls than the page had seen (for example
  after a reset). A restore no longer renumbers tool calls from 1: a call the page
  already holds keeps its `seq`, and any other call continues the session's
  counter, so `ToolCallInfo.seq` stays unique and ascending for the session's
  lifetime.
- Updated dependencies [cccdb13]
- Updated dependencies [e707327]
- Updated dependencies [1c5711a]
- Updated dependencies [d25636e]
- Updated dependencies [e707327]
- Updated dependencies [1c5711a]
- Updated dependencies [d25636e]
- Updated dependencies [d9c27a1]
- Updated dependencies [d25636e]
- Updated dependencies [d25636e]
- Updated dependencies [af5ec08]
- Updated dependencies [e707327]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [a5a38d8]
- Updated dependencies [d25636e]
- Updated dependencies [e707327]
- Updated dependencies [e707327]
- Updated dependencies [e707327]
- Updated dependencies [79c00a0]
- Updated dependencies [aebf5d1]
- Updated dependencies [e321ddf]
- Updated dependencies [056861e]
- Updated dependencies [d25636e]
- Updated dependencies [1c5711a]
- Updated dependencies [79c00a0]
- Updated dependencies [01919cf]
- Updated dependencies [4ac432c]
- Updated dependencies [e3d117d]
- Updated dependencies [aebf5d1]
  - @alexkroman1/aai@0.29.0

## 0.28.0

### Patch Changes

- Updated dependencies [e6ce3fb]
  - @alexkroman1/aai@0.28.0

## 0.27.0

### Patch Changes

- e5f1574: mountClient() and createBrowserSession() take `micProcessing`: echo
  cancellation, noise suppression, auto gain and voice isolation for the
  microphone, an object or a getter read each time the mic opens, laid over the
  defaults one field at a time.
- Updated dependencies [44a3a6f]
  - @alexkroman1/aai@0.27.0

## 0.26.1

### Patch Changes

- Updated dependencies [634ab80]
- Updated dependencies [634ab80]
  - @alexkroman1/aai@0.26.1

## 0.26.0

### Patch Changes

- Updated dependencies [b84ac92]
  - @alexkroman1/aai@0.26.0

## 0.25.0

### Patch Changes

- Updated dependencies [857dd64]
- Updated dependencies [527baa3]
  - @alexkroman1/aai@0.25.0

## 0.24.0

### Patch Changes

- Updated dependencies [5be57fd]
  - @alexkroman1/aai@0.24.0

## 0.23.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [0dc9f04]
- Updated dependencies [0dc9f04]
- Updated dependencies [d477713]
- Updated dependencies [cedc74f]
- Updated dependencies [0dc9f04]
  - @alexkroman1/aai@0.23.0

## 0.22.0

### Minor Changes

- f731152: Add `browserLocation()`: the browser's own position as the session's `location`,
  so `open_meteo` and `google_places` answer for where the person is. `refresh()`
  reads silently when permission is already granted, `request()` asks on the
  gesture that starts a conversation (never on page load), and `current` is the
  getter `mountClient({ location })` takes. `home-assistant-agent` uses it.

### Patch Changes

- f731152: Pin the page's audio session to `"play-and-record"` before the microphone opens
  (the Audio Session API, Safari 17+). iOS Safari otherwise switches the session
  as the mic opens and closes, which cuts and clicks the audio playing across the
  switch. Elsewhere it does nothing.
- Updated dependencies [f731152]
- Updated dependencies [f731152]
  - @alexkroman1/aai@0.22.0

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

### Patch Changes

- 1db54e0: The session state stays "speaking" until the reply's audio has finished playing
  in the browser. Before this, "reply.completed" switched it to "listening" while
  buffered audio was still audible, so the orb changed before the voice stopped.
- Updated dependencies [70e2bd4]
- Updated dependencies [3df3ae0]
- Updated dependencies [3df3ae0]
  - @alexkroman1/aai@0.21.0

## 0.20.0

### Patch Changes

- Updated dependencies [b0f4c1e]
- Updated dependencies [2d58270]
  - @alexkroman1/aai@0.20.0

## 0.19.2

### Patch Changes

- Updated dependencies [3d11776]
  - @alexkroman1/aai@0.19.2

## 0.19.1

### Patch Changes

- Updated dependencies [195da8e]
  - @alexkroman1/aai@0.19.1

## 0.19.0

### Patch Changes

- Updated dependencies [6307108]
- Updated dependencies [ac622a2]
- Updated dependencies [cad7bf8]
- Updated dependencies [5ec6afc]
- Updated dependencies [2dbf3c0]
- Updated dependencies [de5f82a]
  - @alexkroman1/aai@0.19.0

## 0.18.2

### Patch Changes

- @alexkroman1/aai@0.18.2

## 0.18.1

### Patch Changes

- @alexkroman1/aai@0.18.1

## 0.18.0

### Minor Changes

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

### Patch Changes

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
- f40ff5e: ThemeProvider restores the page from one shared snapshot when the last live
  provider unmounts, so two clients disposed in mount order no longer leave the
  first one's theme tokens on :root.
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [ac38a37]
- Updated dependencies [f1a994b]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [6a967bc]
- Updated dependencies [5a7e065]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [e7cc510]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1d6304d]
- Updated dependencies [1f6553d]
- Updated dependencies [fccf609]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
  - @alexkroman1/aai@0.18.0

## 0.17.0

### Minor Changes

- 1418d62: Give the browser client's published types a direction, so they can grow without
  breaking pages:
  
  - Every hook result, handle and snapshot is now `@sealed`, and every props and
    options type `@input`.
  - The literal sets a page receives are open (`| (string & {})`): `AgentState`,
    `ChatMessage.role`, `ToolCallInfo.status`, `WorkflowFieldKind`,
    `SessionControlAction` and `UseTapToTalkResult.phase`. A `switch` over one
    needs a `default`, and `AGENT_STATE_LABELS[state]` needs a fallback.
  - `ConversationItem` gains `{ kind: "other"; type }` (an item a newer page
    stored in the conversation log, kept rather than discarding its session) and
    `InboxEvent` gains `{ type: "other"; frameType }` (a frame type this version
    does not know).
  - `<SessionStateDot colors>` is an optional partial palette; unnamed states take
    the theme colour `ConsoleShell` uses, and an unknown state is labelled with
    its raw value.
  - `useTheme()` returns the new `ResolvedClientTheme` instead of
    `Required<ClientTheme>`.
  - `fetchClientConfig()` takes an options object `{ platformUrl, fetch, signal }`
    instead of positional arguments.
  - `UseWorkflowStreamOptions` is declared on its own rather than derived from
    `UseWorkflowSubmitOptions`.
  - The upload and download names move to a new `aai-ui:workflow-files`
    capability.

### Patch Changes

- 1262e21: Add `isFileValue(value)`, the guard a page narrows a `<FileField>`'s entry in
  `FormValues` with instead of casting it to `FileValue`. Tag `ControlsProps`,
  `MarkdownProps` and `MessageListProps` `@input`.
- Updated dependencies [a8a37ac]
- Updated dependencies [b1d73be]
- Updated dependencies [8f93cca]
  - @alexkroman1/aai@0.17.0

## 0.16.0

### Patch Changes

- Updated dependencies [06d09d5]
  - @alexkroman1/aai@0.16.0

## 0.15.5

### Patch Changes

- @alexkroman1/aai@0.15.5

## 0.15.4

### Patch Changes

- d6bf377: Change the default client theme to a neutral palette (near-white background,
  zinc borders, near-black primary) so an unthemed agent no longer looks like the
  studio's own cream-and-indigo chrome when previewed inside it. Pass
  `mountClient({ theme })` to keep the previous colors.
  
  The default fonts are now the platform's system UI and monospace faces instead
  of Monument Grotesk and JetBrains Mono, and the start-screen and console-shell
  titles are a semibold sans instead of a serif. The `font-aai-serif` token stays
  for clients that opt into it.
- effb401: `StartScreen`, `ConsoleShell` and `ChatView` no longer draw the AssemblyAI logo
  when no `icon` is passed, so an unthemed agent carries no vendor branding.
- @alexkroman1/aai@0.15.4

## 0.15.3

### Patch Changes

- Updated dependencies [4a291dd]
  - @alexkroman1/aai@0.15.3

## 0.15.2

### Patch Changes

- @alexkroman1/aai@0.15.2

## 0.15.1

### Patch Changes

- 9ed592e: First-run fixes from user feedback: the stock Controls row gains an End Call
  button (session.end()); an LLM Gateway 400 for a model the account cannot use,
  or one without tool calling, now names the fix; the scaffold .env.example and
  authoring guide explain when a database is needed and where to set the model.
- @alexkroman1/aai@0.15.1

## 0.15.0

### Patch Changes

- Updated dependencies [851a4ab]
  - @alexkroman1/aai@0.15.0

## 0.14.4

### Patch Changes

- Updated dependencies [d266c27]
  - @alexkroman1/aai@0.14.4

## 0.14.3

### Patch Changes

- Updated dependencies [d648b81]
  - @alexkroman1/aai@0.14.3

## 0.14.2

### Patch Changes

- Updated dependencies [d66b0c3]
  - @alexkroman1/aai@0.14.2

## 0.14.1

### Patch Changes

- 7554cd0: A session hung up before its pre-connect capture opened no longer opens the
  microphone at all, instead of opening it and closing it straight after
- @alexkroman1/aai@0.14.1

## 0.14.0

### Patch Changes

- Updated dependencies [5fa348b]
- Updated dependencies [f6aa687]
- Updated dependencies [67f7354]
- Updated dependencies [8820f2c]
- Updated dependencies [f869b6a]
- Updated dependencies [99400e3]
- Updated dependencies [5fa348b]
- Updated dependencies [5ded42b]
- Updated dependencies [99400e3]
  - @alexkroman1/aai@0.14.0

## 0.13.0

### Minor Changes

- The first `0.x` release. Versions 1.0.0 through 18.0.0 were pre-release history and are not carried forward; this line restarts at 0.13.0, the lowest `0.x` not already on the registry. During `0.x` a breaking change is a minor bump.
- Every deprecated API is removed: `createRuntimeServer` (use `createServerForRuntime`), `AgentInstructions` (`Exclude<AgentSystemPrompt, string>`), `StaticAgentParams` (`WorkflowAppAgentParams`), `scriptedToolContext` and its two types (`createToolContext` takes the `generate`/`delegate` scripts and exposes `ctx.model`/`ctx.desk`), `SessionSlot.projection(view)` (declare `sessionSlot(key, create, { view })` and pass `slot.projected`), the record form of `agent({ syncState })` (pass a projection or a list), and `aai test --all` (now a usage error).
- Every legacy fallback is removed: `session.configured.sessionId` is required and `?resume=1` is gone, the platform base URL is read only from `AAI_PLATFORM_BASE_URL`, and a configuration with no stages is S2S only with an explicit `s2s` descriptor.
- Every API contract epoch restarts at 1.

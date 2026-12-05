# @alexkroman1/aai-runtime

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
- 8353f69: Eval and testing helpers:
  
  - `evalAgentEnv()` (on `/eval`, `/eval/vitest` and `/testing/vitest`) returns
    the agent env `aai eval` declared for the run, or `undefined` outside it.
    `openEvalSession`, `openEvalTextAgent`, `evalSimulation`, `openEvalWorkflows`
    and `describeWorkflowEval` now default `env` to it, as `describeEval` already
    did.
  - `describeEval({ settleRuns: { timeoutMs } })` bounds the settle. A run still
    in flight past the deadline fails the case with each stuck run's workflow name
    and run id, instead of hanging until the test timeout. Each run's own
    `workflowOptions.timeoutMs` still applies.
  - `EvalCaseOptions<State = unknown>` is generic over the suite's network state,
    and a networked suite's `test` takes `EvalCaseOptions<State>`. A wrapper
    around a suite's `test` can now name its options without a cast.
- 79c00a0: Eval simulation defaults and a judge output budget:
  
  - The judge now sends an output-token budget on every request, so a long verdict
    is no longer cut off mid-JSON. It defaults to 8000;
    `judgeCall(input, { maxOutputTokens })` changes it.
  - `describeEval` and `describeTextEval` take
    `simulation: { callerLlm, judgeLlm, judgeMaxOutputTokens }`. Every
    `evalSimulation` built inside one of their cases starts from these.
  - `evalSimulation`'s `agent` is optional inside a running case:
    `evalSimulation({ mode, target: session })` takes the agent and the suite's
    `env`, `llm` and `providerEnv` from the suite. Anything the call passes wins.
    `evalSimulation` also takes `judgeMaxOutputTokens`. Called outside a case with
    no `agent`, it throws.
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
- 18a3880: A workflow eval now runs each `ctx.step` under the step's own retry policy, the
  same decision the replay engine makes. A thrown error is retried up to
  `maxAttempts`, a `FatalError` fails at once, and a `Retry-After` is waited out
  under `maxWaits` without spending an attempt. `stepInfo()` reports the real
  attempt, so a body is measured on its primary branch rather than always on its
  last-attempt one.
  
  `EvalWorkflowRun.steps` (type `EvalStepAttempts`) records each step's attempts
  and the failures it retried. `EvalWorkflowsOptions.retries: false` runs every
  step once, as before. `retryDelays` chooses whether a backoff is skipped
  (`"record"`) or really waited out (`"wait"`); `describeWorkflowEval` waits in a
  live run and skips in a scripted one.
  
  The workflow templates' eval headers drop the "no per-step retry" caveat, and
  `link-digest-workflow`'s eval no longer re-runs the whole workflow by hand on a
  malformed model reply.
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
- a5a38d8: An MCP server can now be opt-in per deployment, decided from the agent env: a
  `url` resolver may answer `undefined`, meaning "not configured". The host skips
  that server with one info line — no connect attempt, no `unavailable` warning,
  and its `tokenEnv` is never checked — and reports it as `notConfigured: true` on
  `McpServerStatus`. `stepMcp` treats it the same way rather than rejecting. The
  new `McpServerUrl` type names the field. The `web-research-agent` template uses
  it for its archive, and the agent guide now says that `process.env` at
  `agent.ts` module scope is not the agent env on the platform.
- 1c5711a: Self-hosted runtime tables are now private by default, and can live in their own
  schema.
  
  - **Every `aai_*` table the runtime creates gets row-level security, with no
    policies.** Previously they sat in `public` with no RLS, so on Supabase the
    anon key could read and write session transcripts and workflow runs through
    PostgREST. The table owner, which is the role the runtime connects as, is
    unaffected. A table owned by another role (one your own migration created) is
    left alone. **If you granted these tables to a role that does not own them,
    that role now sees no rows**; add a policy for it.
  - **`AAI_DB_SCHEMA=<name>`**, set beside `DATABASE_URL`, puts the tables in that
    schema. The boot creates the schema if it is missing, and every connection the
    runtime opens pins its `search_path` to it. `public` stays the default:
    setting the variable on a deployment that already has data starts from empty
    tables until you move the old ones (`alter table … set schema`). An invalid
    name stops the boot instead of falling back to `public`.
  - `ensureSessionStateSchema` and `ensureWorkflowJournalSchema` take an optional
    `schema`, and `createPostgresDb` takes an optional `searchPath`.
- b7835fd: `describeEval`'s `stubGenerate` also takes the testing package's
  `StubGenerateScript` — `{ reply }` or `{ routes }` keyed by system prompt, with
  function routes receiving a `StubGenerateCall` — and answers each scripted
  `ctx.generate` call by its `system`, the way `stubGenerate()` does. A tool that
  is several model roles (a grader per retrieved document, a rewriter, an
  answerer) can now be scripted without predicting the call count or order. A
  schema call's routed reply is checked against the call's schema, and an unrouted
  system prompt rejects, naming it. The positional `StubScript` form is unchanged.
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

### Patch Changes

- 0caa5fe: Log every provider failover as "Provider failed over" with the stage, both
  kinds, the reason and, for an LLM fallback, both model ids, so a switch between
  two models of one provider (the AssemblyAI gateway on two endpoints or two
  models) shows which model answered.
- d25636e: A `credentials` lookup no longer has to answer the same object to reuse provider
  clients. Provider keys are now memoized on their content, in a bounded cache, so
  a lookup that builds a fresh `{ keys }` on every call reuses the models built
  for an unchanged key across sessions and workflow walks.
- 0caa5fe: judgeCall now retries the judge once when its verdict omits a criterion's
  ruling, and if a ruling is still missing reports the case as INCONCLUSIVE:
  explain() opens with a "judge error" line instead of reading as the agent
  failing every criterion.
- 79c00a0: A dialog state's `timeout` is now armed when a gated tool's `send`/`sendFrom`
  moves the dialog into it, with the window measured from the tool's send. Before,
  a state entered through a tool started its window only when the previous state's
  timer expired, and a state entered from one with no timer was never armed until
  some session event moved the dialog.
- 0caa5fe: Evals: `timeZone` on `EvalSessionOptions` and `EvalCaseOptions` (per case,
  `null` clears), the IANA zone a client reports as `?tz=`. It is recorded with
  the client id before the session is built, so `sessionContext` and the system
  prompt already see it: an opening built from the caller's zone is now testable
  without wrapping the hook and calling `setSessionTimeZone` from
  `@alexkroman1/aai/host-internal`. A zone the socket would drop throws, as an
  invalid `phone` or `location` does. (`location` already shipped in the previous
  release.)
- d25636e: `expectDeployable` now checks that each declared stage's options (STT, LLM, TTS
  or S2S) survive into the deployed config unchanged, not just the stage's kind. A
  conversion that dropped or rewrote an option fails with both sides named.
- 18a3880: Add `judgeAgentGuardrails(def, "input" | "output", text, { ctx })` to
  `@alexkroman1/aai/testing` (re-exported from
  `@alexkroman1/aai-runtime/testing`). It runs an agent's `inputGuardrails` or
  `outputGuardrails` list the way the runtime does: the first refusal wins, `""`
  counts as acceptance, and a guardrail that throws fails open and is reported in
  `errors`. It answers `{ verdict, blocked, by?, errors }`, and throws when the
  def declares no guardrails in that direction. `ctx` defaults to a fresh session
  context with an empty slot store; pass the context your tools wrote to when a
  guardrail reads slots.
- 18a3880: A scripted `describeEval` run's refused requests now name the tool that made
  them. The announcement reads "get_weather tried wttr.in", and the failure
  transcript lists each refused request with `from <tool>`. `EvalRequest` gains an
  optional `tool` field for this.
  
  A single case can now write `network: "real"` to reach the real network inside a
  suite on the harness's default (fail-closed) network. A suite that declared its
  own network refuses it, because its cases' `ctx.network` is typed as that
  network.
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
- 9727c63: A LIVE `describeWorkflowEval` suite now publishes the real AssemblyAI speech
  synthesizer when it is given no `speech`, so a workflow whose step calls
  `stepSpeak` really speaks in a live eval (a wrong voice id now fails there). It
  is loaded lazily, keeping `ws` out of the `/eval/vitest` module graph. A suite's
  own `speech` and a case's `installStubSpeech` still replace it, and a SCRIPTED
  suite keeps the fail-by-name default. `spoken-summary-workflow`'s live case now
  checks for audible audio. Closes #1874.
- 79c00a0: createVmRunCode now runs a snippet with the guest run_code semantics: top-level
  await, every console level captured, String-formatted arguments, trimmed output
  capped at 100,000 characters, "Code ran successfully (no output)" (exported as
  RUN_CODE_NO_OUTPUT) for a silent snippet, and a 5000 ms default timeout. The
  guest and the Deno executor now share the same constants from the SDK.
- e707327: `onSessionEnd` is told when the session opened and when it stopped:
  `SessionEndContext` gains `startedAt` and `endedAt` (epoch ms), read off the
  runtime's clock, and `runSessionEnd` defaults both to the test clock. The
  `outbound-call-agent` template now reports `duration_seconds` from the session's
  own span instead of the first and last transcript lines, so a voicemail call no
  longer reports 0.
- 0caa5fe: metrics.collected: add `llm.maxStepInputTokens`, the input tokens of the reply's
  largest single model request, and document that `llm.inputTokens` is summed over
  every step (a one-tool reply reads as about twice its prompt).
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
- 0caa5fe: Session start retries the client bind (and the resume-owner read) on a transient
  Postgres connection error — CONNECTION_CLOSED, ECONNRESET, ETIMEDOUT,
  CONNECT_TIMEOUT — twice with a short backoff, and a bind that still fails now
  fails the start naming the backend's error, attached as its `cause`.
- 0caa5fe: describeEval: each AAI_EVAL_REPEAT repeat after the first loads no client
  history written before it started, so a repeat no longer opens on the previous
  repeat's conversation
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

### Patch Changes

- Updated dependencies [e6ce3fb]
  - @alexkroman1/aai@0.28.0

## 0.27.0

### Patch Changes

- Updated dependencies [44a3a6f]
  - @alexkroman1/aai@0.27.0

## 0.26.1

### Patch Changes

- 634ab80: Speak the dead-air filler ("I'm checking on this.") later and less often: the
  default `deadAirCoverMs` rises from 2400 to 3200 ms, the window a tool call arms
  rises from 1200 to 2000 ms, and the opening filler now targets 6.0 s after the
  caller's last word instead of 4.6 s.
- 634ab80: Lower the default `minTurnSilenceMs` (`turnTaking.minSilenceMs`, AssemblyAI
  `min_turn_silence`) from 250 to 50 ms, so a finished utterance commits ~200 ms
  sooner. Agents that turn continuation off should still set 1600.
- Updated dependencies [634ab80]
- Updated dependencies [634ab80]
  - @alexkroman1/aai@0.26.1

## 0.26.0

### Minor Changes

- b84ac92: Per-client provider credentials: createRuntime/createAgentServer take
  credentials: (client) => { keys } | { refuse } | undefined, which requires a
  gate. `{ keys }` replace the server's provider keys for that client's sessions
  (STT, LLM, TTS, S2S, ctx.generate, ctx.delegate) and its runs' steps;
  `{ refuse }` refuses its sessions with the reason; `undefined` uses the server's
  own keys. Durable runs record the client that started them (StartOptions.client,
  defaulting to the session's or gated route's client and inherited by child
  runs); with credentials set, a run with no client reads no provider key. The
  keys never reach ctx.env. cookieSignIn gains onSignOut.

### Patch Changes

- b84ac92: The pipeline LLM now takes its API key on every open, as STT and TTS do:
  resolved once per runtime without a key, opened per session on that session's
  key. A missing LLM key is no longer a throw at createRuntime (the CLI preflight
  still warns at boot); a session that cannot open its LLM reports a fatal llm
  error naming the variable, as a missing STT or TTS key does.
- Updated dependencies [b84ac92]
  - @alexkroman1/aai@0.26.0

## 0.25.0

### Minor Changes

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

- 0dc9f04: Self-hosted `/phone` now verifies carrier signatures: with `TWILIO_AUTH_TOKEN`
  (or `TELNYX_PUBLIC_KEY`) in the agent env, `createAgentServer` (so `aai start`
  and `server.mjs`) refuses an unsigned or mis-signed call-answering webhook and
  Twilio Media Streams handshake with 403. Signatures are checked against
  `publicUrl` (set `PUBLIC_URL` behind a proxy), then the request's Host.
  `AAI_PHONE_SIGNATURE=log` logs failures instead of refusing. New
  `RuntimeServerOptions.telephonySignatures` turns the check on for
  `createServerForRuntime`.
- 0dc9f04: Add an access gate to the self-hosted server. `createServerForRuntime`,
  `createAgentServer`, `createHostServer`, `createProjectServer` and
  `executeStart` take `gate: { identify, public?, handle?, anonymous? }` and
  `expose: "all" | ServerRouteFamily[]`. Behind a gate every HTTP request and
  WebSocket upgrade is parsed once and refused (400) when its path is not
  canonical (an encoded `/`, `\` or `.`, a dot or empty segment), any
  caller-supplied `?client=` is replaced by the identity `identify` returns (or
  stripped on a `public` path), sign-in routes go to `handle`, anonymous callers
  are redirected (with `next=` the page they asked for) or answered 401, and a
  throw is that request's 500. Workflow webhook deliveries, and `/phone` when the
  agent env holds a carrier secret, verify themselves and so are public behind a
  gate; an unverified exposed `/phone` warns at boot. `expose` narrows a
  deployable to the route families it lists — `["phone"]` for a carrier-only
  server — and, behind a gate, defaults to every family but `workflows` and
  `sessionEvents`. `executeStart` refuses `gate` together with `workers > 1`.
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
- 0dc9f04: Add `cookieSignIn` to `@alexkroman1/aai-runtime/auth`: a cookie sign-in kit for
  self-hosted apps — `/login`, `/auth/start`, `/auth/callback` and `/logout`
  routes, a PKCE (S256) OAuth round trip against your own provider with state
  bound to a short-lived signed cookie, a signed HttpOnly SameSite=Lax session
  cookie read back by `user(req)`, open-redirect-safe `next`, same-origin checks
  on sign-out and on the opt-in loopback-only dev login, and a flow cookie kept
  under a browser's 4 KB limit.

### Patch Changes

- Updated dependencies [0dc9f04]
- Updated dependencies [0dc9f04]
- Updated dependencies [d477713]
- Updated dependencies [cedc74f]
- Updated dependencies [0dc9f04]
  - @alexkroman1/aai@0.23.0

## 0.22.0

### Minor Changes

- 8a6701d: Add `runSubagent` to `@alexkroman1/aai-runtime/testing`: delegate a task to a
  `speaker()` exactly as `ctx.delegate` does — the real subagent runner, the
  subagent's real tools through the real executor — with a scripted model, and
  read back every tool call WITH its result. A subagent's own tools (a read-only
  gate, a guard) can now be tested in the unit tier instead of through a
  live-model text-agent eval.

### Patch Changes

- 295c305: `runTextAgent` and `runSubagent` now report a tool call the AI SDK refused
  itself — a name no tool declares, as when a gate drops one — with the error text
  the model was sent, instead of `undefined`.
- Updated dependencies [f731152]
- Updated dependencies [f731152]
  - @alexkroman1/aai@0.22.0

## 0.21.0

### Minor Changes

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

### Patch Changes

- f37609a: Security: a WebSocket resume (`?sessionId=`) of a session bound to ANOTHER
  client (`?client=`) now starts a new session instead of taking it over. The
  first client to bind a session owns it; a resume by any other client gets a
  fresh session id, replays nothing, and leaves the original session, its live
  connection and its client history untouched. Previously such a resume replayed
  the owner's whole conversation into the new connection, evicted the owner's
  socket, and moved the session into the resumer's client transcript.
  
  A session that names a client whose binding cannot be written now fails its
  start (retryably) instead of running unbound, so it can never be resumed as an
  anonymous session.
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

### Minor Changes

- 5ae3655: Update dependencies. Tracing now runs on OpenTelemetry 3: install
  `@opentelemetry/sdk-trace` (it replaces `@opentelemetry/sdk-trace-base`) at ^3,
  with the other OTel peers at their 3.x / 0.301 lines. Formatting moves to Biome
  2.6 and Prettier 3.10. Also fixes `isPrivateIp`: a malformed address could leave
  the bogon screen's shared state poisoned, so the next check failed open.
  Unparseable addresses are now refused.

### Patch Changes

- efaadfb: AssemblyAI TTS: keep Flush/Cancel/KeepAlive frames under the service's
  control-frame rate limit by merging sentence segments when a fast LLM bursts
  them, and recover from a 3010 pacing close by reconnecting instead of ending the
  session.
- c849604: A barge-in or a failed turn no longer erases a tool call that already ran. When
  a turn ended after a tool had executed but before its LLM step finished, the
  pipeline kept only COMPLETED steps, so the call and its result vanished from the
  model's history and the next turn re-sent it — including writes, which then
  failed because the first one had succeeded (tau2 retail: 22 aborted turns had
  already run a write, and 3 re-sent it). The pipeline now records every call the
  unfinished step ran and persists it as a well-formed call/result pair: a call
  that finished keeps its real result, a call still running at the cut is recorded
  as interrupted with an "outcome unknown, check before repeating" result, and a
  call that never ran is not recorded. This covers a barge-in and a turn that
  fails mid-step (a fatal sibling tool, a stream error, a stall). `ctx.messages`
  now reads the same verdict, so a tool never sees a cancellation for a write that
  may have happened, and a call cut mid-run is no longer remembered as a failed
  call that refuses its own re-check.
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
- fa16f3d: Pipeline: bound a stalled or rate-limited LLM. Retries of a failed call now wait
  at most 4 s in total (a 429 asking for 60 s fails the turn at once instead of
  waiting it out, and a fallback primary still moves on immediately); the stall
  clock also covers opening the request; the dead-air cover gives up after four
  unanswered fillers and the turn speaks errorPhrase instead of looping; and
  caller turns queued behind a turn that has not started are answered once, as one
  message.
- 41a74f5: Make workflow progress durable: stepReport()/stepEmit() chunks, lastLine and the
  run stream route now persist beside the journal — in Postgres for a self-hosted
  deployment with a DATABASE_URL, and on the platform (new /workflow-progress
  route and aai_platform.workflow_progress tables) for a deployed agent — so a run
  resumed in another process keeps its progress log.
- Updated dependencies [6307108]
- Updated dependencies [ac622a2]
- Updated dependencies [cad7bf8]
- Updated dependencies [5ec6afc]
- Updated dependencies [2dbf3c0]
- Updated dependencies [de5f82a]
  - @alexkroman1/aai@0.19.0

## 0.18.2

### Patch Changes

- 502507c: A short or acknowledgement-only final ("Yes.", "uh-huh") that began while the
  agent was speaking is now dropped only while the agent is STILL speaking when
  the final lands. A caller who answers over the closing words of a question ("…is
  that right?" / "Yes.") produces a final that arrives after the reply has
  finished playing, and it used to be dropped as a backchannel: the agent then
  waited for an answer it had already heard, and the call went silent for good
  (the hotel template's spelled-out read-backs hit it on the first early
  confirmation). Such a final now commits as the caller's turn. It is still
  flagged a backchannel for the confirmation gate — now by its words as well as
  its span — so a declared `effect: "write"` still asks once more before running.
- @alexkroman1/aai@0.18.2

## 0.18.1

### Patch Changes

- dea550d: The pipeline's opening dead-air filler ("I'm checking on this.") no longer fires
  early because the model called a tool. When the STT timed the caller's last
  word, the opening filler waits for its anchored target (4.6s after that word),
  and a tool call can no longer pull it in to the 1200ms tool window. The filler
  is about 1.7s of audio on the same TTS stream as the reply, so an answer that
  arrived while it played waited for it to finish. On tau2-bench retail, 184 of
  242 turns' first filler came from the tool window, and 60% of the answers that
  followed a filler waited behind it (median 1.13s). Replayed with this floor,
  opening fillers after a tool call fell from 156 to about 110 and delayed answers
  from 40 to 17. Gaps after the model has spoken, and turns without word timings,
  keep the tool window.
- @alexkroman1/aai@0.18.1

## 0.18.0

### Minor Changes

- 1f6553d: Speech made only of acknowledgement words ("mm-hmm", "yeah, right", "exactly"),
  when it starts while the agent is speaking, no longer cuts the reply and is not
  committed as a turn. The reply keeps playing. The same words after the agent has
  stopped still commit as an answer. On Full-Duplex-Bench v1.5, backchannels that
  cut the reply fell from 94 of 98 to 4 of 98, and the judged Resume rate rose
  0.67 → 0.94.
  
  The barge-in sustained-speech gate no longer reads `SttTurnMeta.spokenMs`. On
  `universal-3-5-pro` a turn's first word is timestamped from the start of the
  turn window, not from speech, so a one-word "Hmm." spoken over ~1s reported
  ~1.1s and passed the 500 ms gate at once. An interim now passes when the speech
  edge has been open for `interruptionMinDurationMs`, or when it already has 3 or
  more words. The `Pipeline barge-in` log line now carries the gate's inputs
  (`words`, `spokenMs`, `edgeMs`) and the interim's text.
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
- 1f6553d: Speech that begins while the agent is speaking now goes through the barge-in
  rules even when it falls inside the continuation window. Continuation is for the
  rest of a sentence the caller started before the reply was audible. It used to
  also take speech that began over the reply, and that path skipped every barge-in
  safeguard: one interim word cut the reply at once. On Full-Duplex-Bench v1.5 it
  decided 350 of 352 such overlaps. A backchannel cut the answer ~0.3s in, was
  committed onto the question, and the answer restarted from the top.
  
  The barge-in sustained-speech gate (`interruptionMinDurationMs`) now also
  accepts the interim's own word span (`SttTurnMeta.spokenMs`). Before, it timed
  only from the first interim's arrival. AssemblyAI's first interim can come ~1.3s
  into an interruption already five words long, so the cut waited for a second
  interim, ~1.8s after the caller started. It now lands ~0.4-0.6s in. A provider
  without word timings keeps the old clock.
- 1f6553d: A committed transcript that began over agent speech and whose words span less
  than `interruptionMinDurationMs` is now an acknowledgement: it no longer cuts
  the reply, and it is not committed as a turn. Finals used to skip that gate, so
  with `minBargeInWords` at 1 every one-beat "uh-huh" cut the agent off (334 of
  367 on six tau2 retail runs). The model then read it as the caller's answer:
  "Shall I request the return?" / "Uh-huh." ran a write tool 11 times with no
  consent given. AssemblyAI STT now reports the words' span as
  `SttTurnMeta.spokenMs`. A provider without word timings keeps the old behaviour.
- 1f6553d: New pipeline defaults, measured on tau2-bench retail: `minTurnSilenceMs` 1600 →
  800, `interruption.continuationWindowMs` 2500 → 3500, and `assemblyAIStt` now
  sends `vad_threshold` 0.02 (`DEFAULT_VAD_THRESHOLD`; it sent nothing before, so
  the service's 0.2 applied). The 800 ms floor relies on continuation re-joining a
  turn split mid-sentence — an agent that sets `continuationWindowMs: 0` should
  also set `minTurnSilenceMs: 1600`. At 0.02 a caller voice the service gate had
  dropped entirely is heard; watch background-speech leakage in noisy rooms.
- 5a7e065: AssemblyAI STT now reopens a socket that has gone deaf: open and taking audio,
  but sending no partial or final while the caller talks. Two signs trigger it.
  The first is 2.5 s of voiced audio (15 dB over the line's noise floor and above
  -45 dBFS) with no turn event. The second is a partial left open longer than
  `maxTurnSilenceMs` + 1.5 s. The new socket is sent the last 3 s of audio first,
  then the session's live `min_turn_silence` and keyterms. The old socket's final
  flush is still accepted while it drains. On tau2-bench retail
  (`universal-3-5-pro`), 4 of 5 sims flagged unresponsive sat in a 42–90 s window
  with no STT events. A raw websocket client reproduces it, and a fresh socket
  hears again. On recorded calls, reopening and replaying heard 54 of 58 caller
  utterances against 5 without. Each reopen logs `AssemblyAI STT reopened`.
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
- 1f6553d: MCP tools now carry an `effect`, taken from the server's `readOnlyHint` by MCP's
  own default: a tool is a write unless its server marks it read-only, so an
  unannotated third-party tool gets the write confirmation gate.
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
- af9fb16: aai start --workers N serves one build from N processes: client-affinity routing
  (no database required; DATABASE_URL adds crash survival), primary-owned
  lifecycle with drain (--drain-timeout), SIGHUP rolling restart and per-worker
  admission (--max-calls-per-worker). Runtime: per-frame hot paths memoized,
  provider frames sent in one TLS write per tick, model-provider connections kept
  alive 30 s across turns, pooled event-id randomness and a TTS audio fast path.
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

- 1f6553d: A required string argument sent empty or as whitespace is now refused before the
  call runs, like a missing one, unless the parameter says empty is a real answer
  (its `enum` holds `""`, or its description names an empty value, as tau2's
  `address2` does with "such as 'Apt 1' or ''"). On tau2 retail,
  `find_user_id_by_email({ email: " " })` and `last_name: ""` went to the client
  and came back "User not found".
- 1f6553d: A tool result's record table now tallies each boolean column in its header —
  `12 records (key column: item_id; available: 10 true, 2 false)`. The header used
  to give only the row count, and a model asked how many items were available
  answered with it ("twelve t-shirt options" for a 12-row table with two
  unavailable, twice in one tau2 retail run). Only columns whose every cell is a
  JSON boolean are tallied.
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
- f1a994b: installStubFfmpeg on @alexkroman1/aai-runtime/testing/vitest scripts the child
  the SDK's ffmpeg runners spawn, so a step that shells out to ffmpeg runs end to
  end in a unit test with no binary; the SDK's ffmpegProcess seam is on
  /host-internal for it
- 1f6553d: When the caller's speech cuts a reply and then commits a turn, the model's copy
  of that turn now says where the reply stopped being heard and asks it to finish
  what was cut unless the caller's words answer, redirect or stop it. Previously
  such a turn held only `… [interrupted]`, and an acknowledgement ("uh-huh") — 17%
  of barge-ins on a tau2 retail run — lost the rest of the reply, including any
  question in it. The model decides; nothing reads the caller's words in code. The
  client transcript and the conversation record are unchanged.
- 1f6553d: Tool calls that already failed with the same arguments are no longer run again.
  The session remembers failed calls and answers an identical repeat with a
  `repeated_failure` result telling the model to change something, before the tool
  runs — so no tool speech, and in host mode no relayed call. A failure's model
  copy also lists every failed call so far. Any success, or a reset, forgets them.
  This replaces the tool-error budget's rule that let an identical repeat run and
  then ended the turn; on replayed tau2 retail recoveries it halved identical
  resends (44 → 18).
- 1f6553d: A tool argument written in a different shape from every value the conversation's
  records have shown for the same field is refused once, naming the records' form
  — a state the agent just said aloud as "New York" where the user record holds
  `"CO"`, or a ten-digit id sent truncated. Only tight shapes qualify (2-3
  capitals, fixed-length digits, `#W`+digits), only an argument of the same kind
  is refused (a capitalized name for a capitals field, never `"delivered"` where
  one record said `"OK"`), and re-sending the identical value after the refusal
  runs it. Each settled result is read whole, so a record too large for the
  history's capped copy still counts. On tau2-bench retail it fired 18 times in
  6,799 tool calls, all on malformed arguments; at the six leaked address writes
  the model's next call used the two-letter form 17 of 24 times on replay.
- 1f6553d: A client's `playback_progress` report now has the audio the session's pacer is
  still holding added before it reaches the heard cursor. A client can only report
  what it has received, so a client playing slower than real time left the held
  audio uncounted — and a barge-in then discarded it unsent — putting the heard
  cursor ahead of the caller's ear and making resumes skip words they never heard
  ("one thousand four hundred ninety-seven dollars" resumed as "four hundred
  ninety-seven dollars"). Instrumented on tau2-bench retail, the cursor went from
  a median 3 (max 11) words past the audio actually played to 0 (max 1).
- 1f6553d: A host-mode (relay) session now logs `Host builtin tool` for every builtin the
  host runs itself, with the tool name and, for `think`, the thought (a character
  count in production). The client only receives a `tool.called` for a tool it has
  to run, so a relay harness such as tau2 had no record of whether the model used
  `think` before a write.
- 1f6553d: A pipeline LLM response that goes silent is abandoned after 15 s (before its
  first chunk, or between chunks) instead of hanging until undici's 300 s body
  timeout, and one that stalled before the model said or did anything (and before
  any error reached the client) is re-sent once, silently. The between-chunks
  clock times the model's own stream only, so a tool that runs longer than 15 s is
  never aborted by it. A stall after output is never re-sent (a completed step may
  have run a write tool) and fails the turn with the recovery phrase. Measured on
  tau2-bench retail: a gateway `200` with a stalled body held one call for 5 min
  while the filler looped over ~20 unanswered caller turns; no healthy turn in two
  114-task runs came within 12.3 s of the deadline.
- 1f6553d: Raise the per-turn tool-error budget from 3 to 6. Three failed lookups forced an
  answer halfway through the lookup-recovery ladder the system prompt asks for
  (earlier hearings, letter confusions, other spellings of a name), so homophone
  names (Sofia/Sophia, Yusuf/Yusef) failed authentication and the call was
  transferred.
- 90f9990: Two abort idioms in the runtime brought in line with the rest of the package. A
  speculative LLM stream adopted by a turn now forwards the turn's abort REASON
  into its own controller instead of aborting with none, so a reader of the
  request's `signal.reason` sees the barge-in's, as it already does for a tool's
  per-call controller. The header-WebSocket connect race is a plain
  `Promise.withResolvers()` deferred rather than a private `EventEmitter` driven
  through `p-event`; behaviour is unchanged.
- 1f6553d: Tool arguments are checked against the tool's declared parameters before the
  call runs: a missing required parameter, a placeholder (`"unknown"`, `"?"`,
  `"n/a"`) standing in for a value, or an undeclared parameter where the schema
  sets `additionalProperties: false` is answered with an `invalid_arguments`
  result instead of being sent. Host and MCP tool schemas were never enforced, so
  these calls reached the tool. A failed call that sent a required string empty is
  told so in the model's copy of its result (an empty string is not refused, since
  it can be a real answer).
- 1f6553d: AssemblyAI TTS now sends a `KeepAlive` frame when its socket has been quiet for
  `TTS_KEEPALIVE_INTERVAL_MS` (30 s). The service closes a socket that receives
  nothing for 120 s, and the pipeline treats that close as fatal, so a long
  stretch with no agent speech used to end the call: on a tau2 retail run the
  session tore down and the agent answered none of the caller's next four
  utterances.
- 1f6553d: Every refusal a tool call gets before it runs now says whether the identical
  call will run if sent again: an argument precheck or a repeated failure is
  refused again; a format-mirror refusal runs on the re-send.
- 1f6553d: The pipeline's write confirmation gate now refuses a declared write only when
  the caller turn behind it was a backchannel: begun over agent audio AND shorter
  than `interruptionMinDurationMs` of speech. Overlap alone refused real answers:
  on tau2 retail a caller twice began "Yeah, cancel that charger order" over the
  last ~1.4 s of the question and the task failed. The refusal now tells the model
  to ask once more and wait, rather than reading as a failed action. Without word
  timings, overlap still refuses.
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

- eb14ffe: Reshape `@alexkroman1/aai-runtime`'s published surface so it stops producing
  breaking changes. Breaking (0.x minor):
  
  - `RuntimeOptions.journal`, `AgentServerOptions.journal` and
    `RunWorkflowOptions.journal` take an opaque `WorkflowJournal`; build one with
    the new `createMemoryJournal()`. `JournalStore`, its records,
    `JournalConflictError` and `DeterminismKind` are no longer published. A
    `runWorkflow` handle now reports its journaled waits (`waits`) and whether a
    boot sweep would pick it up (`resumable`).
  - `CarrierCodec` implements one `encode(out: CarrierOutbound)` (answer
    `undefined` for a kind it has no frame for) in place of `media`/`clear`.
    `CarrierInbound`'s `ignore` became `other { type }`, and a key press decodes
    as `dtmf { digit }`.
  - `TextTurnResult` is a declared slice (`textStream`, `text`, `response`,
    `consumeStream`) instead of the whole AI SDK `streamText` result, and
    `TextAgentTestRun.steps` is gone.
  - `SessionEventStream` is a sealed reader (`tail`, `read`, `durable`).
  - `createToolCallRepair` takes one `ToolCallRepairOptions` bag.
  - `SimulatedCall.endedBy`, `PhoneTreeWalk.stopped`, `EvalRequest.outcome`,
    `WorkflowTestStep.status` and `SttError`/`TtsError.code` are open string
    unions.
  - Removed: the `keys` capability (`createMemoryKeyStore`,
    `createPostgresKeyStore`, `resolveKeyStore`, `WorkflowKeyStore`),
    `WORKFLOW_API_PREFIX`, `ExecuteTool`, `ExecuteToolOptions`,
    `SkipGreetingOption`, `S2sConfig`, `McpCallResult`, `McpInputSchema`,
    `McpTrust`, `UploadMeta`, `UploadPart`, `HostGenerateFn`, `StepUsage`,
    `StepFetch` and `EvalWorkflowEngineOptions`.
  
  `Db` and `RunCodeExecutor` are now declared by this package, options and result
  types carry `@input`/`@sealed`, and the eval readers and the
  `EvalTurn`/`EvalToolCall` records moved to the `eval-assert` capability. The
  studio's coding agent takes the full AI SDK turn from the internal
  `createHostTextAgent`.

### Patch Changes

- 130bc0c: Transcript logging is off in production. A contained guest
  (`AAI_SANDBOX_CONTAINED=1`) or a process under `NODE_ENV=production` no longer
  writes what was said to its log, whatever `AAI_DEBUG` says: the STT turn trace,
  the committed-turn trace, the quiet-final and barge-in-veto lines, a tool's
  spoken line and the S2S `tool.call` payload carry a character count
  (`textChars`, `transcriptChars`) in place of the text. Under `aai dev` and in
  tests the verbatim trace is unchanged.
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

- 89737d1: Test phone trees: eval sessions now carry sendDtmf presses (they answered "call
  ended" on every press, so a phone-menu tool told a live model the call was over)
  and report them as `turn.dtmf`; new `walkPhoneTree(session, tree)` plays an
  automated menu declared as data and follows the keys the agent actually pressed.
  The outbound-call-agent template gains phone-tree evals, a same-reply hang-up
  rule, and a `scripts/phone-tree-call.mjs` harness that has a deployed agent dial
  a real Twilio menu.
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

- f7c51dc: Drop stale provider frames found by new concurrency property tests. OpenAI
  Realtime no longer delivers a cancelled or barged-in reply's trailing audio,
  transcript or tool call, no longer commits a transcript fragment to history
  after a barge-in, and reports nothing after `stop()`. Cartesia TTS no longer
  emits `done` or sends a wire cancel when barge-in fires before any text.
- Updated dependencies [d66b0c3]
  - @alexkroman1/aai@0.14.2

## 0.14.1

### Patch Changes

- @alexkroman1/aai@0.14.1

## 0.14.0

### Patch Changes

- 3c0d0dd: Fix three cancel races found by new property tests. A client `reset` no longer
  lets an aborted tool call's result settle into the fresh conversation (its
  history and the `tool.completed` log). In the AssemblyAI TTS adapter, a barge-in
  after a reply had finished no longer drops the is_final/FlushDone pairing, which
  let the old turn's trailing FlushDone end the next reply before its last segment
  played; and a turn begun under an unanswered `Cancel` now ends when the
  acknowledgement deadline drops the socket, instead of never emitting `done`.
- b77171d: Studio idle reaping binds the sandbox with `await using`, so it is terminated
  even if a release step throws; the remaining hand-rolled waits use the shared
  primitives.
- 66953d5: An MCP connect that times out now aborts its in-flight fetches instead of
  leaving them to the SDK's own request timeout. The orchestrator exposes
  `stopSweeps` so a test-built one stops its queue sweep.
- dd2e1db: Make `EgressPool.close()` idempotent as documented: a second call now returns
  the first call's settlement instead of rejecting with undici's
  `ClientClosedError`
- a9267f2: Model-provider fetch wrappers now take their delegate as a required argument,
  named once by the LLM registry (still the ambient fetch, read per call); agent
  boot artifacts in a contained guest are written under the guest scratch dir
  (/var/tmp) instead of a hardcoded /tmp.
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

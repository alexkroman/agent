# @alexkroman1/aai-cli

## 0.29.0

### Minor Changes

- af5ec08: A scripted `describeEval` now refuses outbound requests nobody routed: a suite
  that declares no `network` gets an empty `evalNetwork()`, each refused host is
  announced against its case, and `network: "real"` restores live egress.
  `stubFetchRoutes` and an eval network now also answer `fetchJson`,
  `visitWebpage`, `webSearch` and the network builtins, behind the SSRF name
  check. The quickstart template's `get_weather` uses `fetchJson`, and the
  quickstart, medication-safety, research-planner and technical-support evals run
  on faked networks or scripted models.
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

### Patch Changes

- 0caa5fe: `aai eval` takes `--only <pattern>` (run only the cases whose name contains it,
  case-insensitively) and `--repeat <n>` (run each case n times and report the
  spread), so iterating on a few failing cases no longer means bypassing the CLI.
  They set `AAI_EVAL_ONLY` and `AAI_EVAL_REPEAT` for the eval run, which
  `describeEval` already honours; a `--repeat` that is not a whole number from 1
  to 100 fails as `bad_repeat` before anything runs.
- 79c00a0: `aai build` and `aai dev` warn (never fail) when the project's own modules read
  `process.env` at module scope, naming file:line and pointing at `ctx.env`, a
  resolver's `env` or `stepEnv` — a deployed agent's env never reaches
  `process.env`. `process.env.NODE_ENV` is exempt.
- 1c5711a: `aai init --skip-install` scaffolds a project without installing its
  dependencies, for a caller that installs them itself. The e2e suite uses it, so
  it no longer runs an install against the real registry before installing from
  its mock one.
- 79c00a0: The last user-facing errors that surfaced as a hint-less `command_failed` now
  carry a code: an unknown `aai build --target` and a bad `--workers`,
  `--drain-timeout` or `--max-calls-per-worker` (or their env vars) fail `usage`
  with a hint naming what is accepted; a `tools/` or `workflows/` file where the
  directory belongs and a `system-prompt/` directory fail `invalid_agent`; a
  client build with no output or an unwritable temporary `index.html` fail
  `build_failed`. Errors from the published `/start`, `/worker-bundler` and
  `/client-bundler` subpaths keep their guidance in the message, unchanged.
- 8be71db: Every `--json` failure now reports a `code` from one catalogue
  (`CLI_ERROR_CODES` in `_output.ts`, which `fail()` and `CliError` are typed
  against). User-facing errors that used to surface as a hint-less
  `command_failed` now carry their own code and a recovery hint: `no_agent`,
  `no_deployment` (now the same code on every path), `project_exists` from
  `aai init`, `nothing_to_push`, `invalid_dir`, `invalid_project_config`,
  `untrusted_server`, `unknown_template`, `templates_missing`, `invalid_agent`,
  `invalid_json` and `not_built`.
- d25636e: `ClientTranscript` gains `supported: boolean`. It is `false` when the host keeps
  no client log at all, so an empty `sessions` list no longer has to stand for
  both "no conversations yet" and "nothing is kept". `stubClientTranscript`'s
  reply leaves `supported` optional and defaults it to `true`
  (`StubClientTranscriptReply`). A `createRouteContext` override of
  `clientTranscript` must now return `supported`. `kitchen-coach-agent` says when
  history isn't kept.
- 80236a7: Templates: fix thirty per-template issues — race-safe applicant screening and
  retail confirm gate, live call status in outbound-call, client time zone in
  home-assistant, research-planner's one-step-per-turn rule, SDK helpers in place
  of hand-rolled code, and durable specs for call-audit and transcription.
- aebf5d1: travel-concierge-agent: say the gate's `abandoned` state is reached on an idle
  timeout only, and document the known gap — a real disconnect leaves the staged
  change in place, and a resumed session can confirm it.
- c770aeb: Templates: front-door-agent dedupes a redelivered ring by webhook-id and its
  digest quotes only messages that were passed on; medication-safety-agent's
  shared label cache no longer lets one session's abort answer another's lookup
  null, evicts by ownership and is capped.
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
- e321ddf: Templates: `client.tsx` specs now run. The `pizza-ordering-agent` template moves
  its sidebar into `order-sidebar.tsx` and ships `order-sidebar.test.tsx`, a jsdom
  spec rendering it under `createTestSession()`. The scaffold gains `jsdom` and
  `@testing-library/react` devDependencies, so a new project can run the
  `render(<Page />, { wrapper: session.wrapper })` spec the agent guide describes,
  and the guide now says to keep the component outside `client.tsx` (importing
  that file runs `mountClient()`).
- d25636e: `ctx.sayOnClient` gives each call its own default delivery id. The id is now
  `<runId>:<name>#<n>`, where `n` counts that name's earlier calls in the walk, so
  a loop that announces several times reaches the device on every call instead of
  the device dropping each repeat as a duplicate of the first. A replay counts the
  same way, so a re-delivered call keeps its id. `StepName<S>` (the literal-only
  step-name type every `ctx` method takes) is now exported from the root.
- aebf5d1: `web-research-agent` template: the archive MCP server now resolves its URL and
  token from the agent env the host passes (`url`/`headers` resolvers) instead of
  reading `process.env` at module scope, which a deployed guest never populates.
  Its citation eval now derives public-suffix-aware outlet labels (`bbc` for
  `bbc.co.uk`) and matches them as whole words.
- 1f82720: Templates: correct stale comments and prompt text so the shipped examples
  describe the current SDK — `deskGate`, `sessionSlot({ sync, view })`,
  `agent({ roster })`/`speaker()`, the runtime replay engine instead of the
  Workflow DevKit, idle timeouts rather than hang-ups, and the real reason
  applicant-screening locks its re-scores. The spoken-summary eval drops its
  `duplex` workaround and reads WAV facts through the SDK helpers, the link-digest
  eval asserts which `summarize` prompt it grades, the code-interpreter prompt
  stops asking the agent to explain its code aloud, and the text-adventure prompt
  stops promising a command history the game never records.
- d25636e: Template cleanups. Stale `syncState` wording now names
  `sessionSlot(…, { sync: true })`. travel-concierge drops its `FrozenTripState`
  alias. medication-safety-agent inlines its ownership-checked cache eviction, and
  the authoring guide's TOOLS.md explains why a module-scope cache needs it.
- e3cd85a: Template tool and workflow schemas now refuse bad input instead of accepting it:
  
  - `document-redline-workflow`: `brief` and `source.text` trim before they count
    (`brief` uses `MIN_BRIEF_CHARS`), so a whitespace-only brief or draft is a 400
    at `start()`, not a run that is created and then failed. The step guards stay
    as defense in depth.
  - `pizza-ordering-agent`: `add_pizza` and `update_pizza` refuse an off-menu
    topping with the real topping list and leave the cart unchanged. The invented
    $1.00 fallback price is gone.
  - `push-to-talk-agent`: `save_note` trims before it counts, so a blank note is
    refused instead of saved as "".
  - `text-adventure-agent`: `game_state_score` takes only a whole, positive number
    of points.
  - `kitchen-coach-agent`: `scale_amount`'s `say` makes the unit agree with the
    amount ("1 and a quarter cups", "half a cup", "three quarters of a teaspoon",
    "450 g"). The unit is now passed in the singular.
- 2e57b73: Template specs use the SDK's test helpers instead of hand-written copies:
  `expectDialogOk`/`expectToolOk` in place of local `landed()` and `isToolFailure`
  throws, `toolArgsIn`/`toolResultsIn` in place of name filters, and
  `installStubFetchRoutes`/`installStubWorld` in place of
  `vi.stubGlobal("fetch")`/`vi.stubEnv`. No behaviour change.
- bb32096: The `transcription-workflow` template's doc comments no longer describe the
  removed Workflow DevKit compile-time transform: the `node:vm` and directive
  sections in `normalize.ts`, `downsample.ts`, `stitch.ts` and `sync-api.ts` now
  state only the current reasons, and "the DevKit" reads "the engine".
- aebf5d1: `word-game-agent` template: the round now closes when the dialog reaches `over`.
  `over`'s `onEnter` stamps `endedAt` and folds the score into `best`, so the
  scoreboard stops showing the word and the countdown as soon as time is up, and
  no longer waits for the model to call `final_score`. The "Time's up!" line no
  longer depends on `endedAt`, so the deadline's move cannot silence it.
- Updated dependencies [79c00a0]
- Updated dependencies [cccdb13]
- Updated dependencies [e707327]
- Updated dependencies [1c5711a]
- Updated dependencies [d25636e]
- Updated dependencies [0caa5fe]
- Updated dependencies [e707327]
- Updated dependencies [d25636e]
- Updated dependencies [0caa5fe]
- Updated dependencies [1c5711a]
- Updated dependencies [d25636e]
- Updated dependencies [d9c27a1]
- Updated dependencies [79c00a0]
- Updated dependencies [8353f69]
- Updated dependencies [0caa5fe]
- Updated dependencies [79c00a0]
- Updated dependencies [d25636e]
- Updated dependencies [d25636e]
- Updated dependencies [af5ec08]
- Updated dependencies [e707327]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [18a3880]
- Updated dependencies [9727c63]
- Updated dependencies [79c00a0]
- Updated dependencies [a5a38d8]
- Updated dependencies [d25636e]
- Updated dependencies [e707327]
- Updated dependencies [e707327]
- Updated dependencies [e707327]
- Updated dependencies [79c00a0]
- Updated dependencies [aebf5d1]
- Updated dependencies [0caa5fe]
- Updated dependencies [e321ddf]
- Updated dependencies [1c5711a]
- Updated dependencies [056861e]
- Updated dependencies [b7835fd]
- Updated dependencies [0caa5fe]
- Updated dependencies [d25636e]
- Updated dependencies [1c5711a]
- Updated dependencies [79c00a0]
- Updated dependencies [01919cf]
- Updated dependencies [4ac432c]
- Updated dependencies [79c00a0]
- Updated dependencies [e3d117d]
- Updated dependencies [0caa5fe]
- Updated dependencies [aebf5d1]
  - @alexkroman1/aai-ui@0.29.0
  - @alexkroman1/aai@0.29.0
  - @alexkroman1/aai-runtime@0.29.0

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
  - @alexkroman1/aai-runtime@0.28.0
  - @alexkroman1/aai@0.28.0
  - @alexkroman1/aai-ui@0.28.0

## 0.27.0

### Patch Changes

- Updated dependencies [e5f1574]
- Updated dependencies [44a3a6f]
  - @alexkroman1/aai-ui@0.27.0
  - @alexkroman1/aai@0.27.0
  - @alexkroman1/aai-runtime@0.27.0

## 0.26.1

### Patch Changes

- Updated dependencies [634ab80]
- Updated dependencies [634ab80]
  - @alexkroman1/aai@0.26.1
  - @alexkroman1/aai-runtime@0.26.1
  - @alexkroman1/aai-ui@0.26.1

## 0.26.0

### Minor Changes

- b84ac92: executeStart and createProjectServer forward credentials, the per-client
  provider key lookup (requires gate).

### Patch Changes

- Updated dependencies [b84ac92]
- Updated dependencies [b84ac92]
- Updated dependencies [b84ac92]
  - @alexkroman1/aai-runtime@0.26.0
  - @alexkroman1/aai@0.26.0
  - @alexkroman1/aai-ui@0.26.0

## 0.25.0

### Patch Changes

- Updated dependencies [857dd64]
- Updated dependencies [527baa3]
  - @alexkroman1/aai@0.25.0
  - @alexkroman1/aai-runtime@0.25.0
  - @alexkroman1/aai-ui@0.25.0

## 0.24.0

### Patch Changes

- Updated dependencies [5be57fd]
  - @alexkroman1/aai@0.24.0
  - @alexkroman1/aai-runtime@0.24.0
  - @alexkroman1/aai-ui@0.24.0

## 0.23.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [0dc9f04]
- Updated dependencies [0dc9f04]
- Updated dependencies [d477713]
- Updated dependencies [cedc74f]
- Updated dependencies [0dc9f04]
- Updated dependencies [0dc9f04]
- Updated dependencies [0dc9f04]
- Updated dependencies [0dc9f04]
  - @alexkroman1/aai@0.23.0
  - @alexkroman1/aai-runtime@0.23.0
  - @alexkroman1/aai-ui@0.23.0

## 0.22.0

### Patch Changes

- Updated dependencies [f731152]
- Updated dependencies [295c305]
- Updated dependencies [f731152]
- Updated dependencies [f731152]
- Updated dependencies [8a6701d]
- Updated dependencies [f731152]
  - @alexkroman1/aai-ui@0.22.0
  - @alexkroman1/aai-runtime@0.22.0
  - @alexkroman1/aai@0.22.0

## 0.21.0

### Patch Changes

- Updated dependencies [70e2bd4]
- Updated dependencies [3df3ae0]
- Updated dependencies [3df3ae0]
- Updated dependencies [1db54e0]
- Updated dependencies [f37609a]
  - @alexkroman1/aai-ui@0.21.0
  - @alexkroman1/aai@0.21.0
  - @alexkroman1/aai-runtime@0.21.0

## 0.20.0

### Patch Changes

- Updated dependencies [b0f4c1e]
- Updated dependencies [2d58270]
  - @alexkroman1/aai@0.20.0
  - @alexkroman1/aai-runtime@0.20.0
  - @alexkroman1/aai-ui@0.20.0

## 0.19.2

### Patch Changes

- Updated dependencies [3d11776]
  - @alexkroman1/aai@0.19.2
  - @alexkroman1/aai-runtime@0.19.2
  - @alexkroman1/aai-ui@0.19.2

## 0.19.1

### Patch Changes

- Updated dependencies [195da8e]
  - @alexkroman1/aai@0.19.1
  - @alexkroman1/aai-runtime@0.19.1
  - @alexkroman1/aai-ui@0.19.1

## 0.19.0

### Patch Changes

- Updated dependencies [6307108]
- Updated dependencies [efaadfb]
- Updated dependencies [ac622a2]
- Updated dependencies [c849604]
- Updated dependencies [5ae3655]
- Updated dependencies [cad7bf8]
- Updated dependencies [5ec6afc]
- Updated dependencies [2dbf3c0]
- Updated dependencies [fa16f3d]
- Updated dependencies [de5f82a]
- Updated dependencies [41a74f5]
  - @alexkroman1/aai@0.19.0
  - @alexkroman1/aai-runtime@0.19.0
  - @alexkroman1/aai-ui@0.19.0

## 0.18.2

### Patch Changes

- Updated dependencies [502507c]
  - @alexkroman1/aai-runtime@0.18.2
  - @alexkroman1/aai@0.18.2
  - @alexkroman1/aai-ui@0.18.2

## 0.18.1

### Patch Changes

- Updated dependencies [dea550d]
  - @alexkroman1/aai-runtime@0.18.1
  - @alexkroman1/aai@0.18.1
  - @alexkroman1/aai-ui@0.18.1

## 0.18.0

### Minor Changes

- c6ae3fd: Harden the `aai` CLI against hostile servers, cloned repos and odd argv, after
  an adversarial test pass.
  
  - `aai publish` now syncs only the values written in the project's dotenv files.
    It no longer fills declared keys from your shell, and it refuses a symlinked
    `.env` that points outside the project.
  - `aai pull` no longer writes `.git/`, `.aai/`, `.env`, lockfiles or
    `node_modules/`. It never writes through a symlink and checks the whole file
    map before writing anything.
  - API requests no longer follow redirects. They also have a timeout and a
    response size cap.
  - Text from the server or agent can no longer send terminal escape sequences.
  - `aai delete` asks for confirmation at a terminal and needs `--yes` otherwise.
  - Bare `aai` with piped stdout no longer publishes.
  - `--server` must be a non-empty http(s) URL.
  - `-v` after a subcommand prints the version instead of running the command.
  - Extra positional arguments and non-decimal numbers are now refused.
  - In JSON mode, `aai dev`, `aai test`, `aai eval` and `aai build` keep their
    logs off stdout.
  - A broken pipe no longer turns a failure into exit code 0.
- af9fb16: aai start --workers N serves one build from N processes: client-affinity routing
  (no database required; DATABASE_URL adds crash survival), primary-owned
  lifecycle with drain (--drain-timeout), SIGHUP rolling restart and per-worker
  admission (--max-calls-per-worker). Runtime: per-frame hot paths memoized,
  provider frames sent in one TLS write per tick, model-provider connections kept
  alive 30 s across turns, pooled event-id randomness and a TTS audio fast path.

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
- afc85c6: Templates: a new `front-door-agent` template — a smart door and the owner's
  phone on one page. A phone links by a spoken code (`mintDigitCode`, `hashCode`,
  `createLinkedClient`, `useRouteMutation`), visitors' messages and a signed
  hardware ring (`webhookRoute`) reach it through `stepNotifyClient`, it watches
  the door live with `useInbox` + `inboxEventToItem`, and a daily digest reads the
  door's log with `stepClientTranscript`.
- afc85c6: Templates: a new `kitchen-coach-agent` template (client tools the page answers
  with `useClientTool`, a kitchen form of `aai-ui` fields remembered with
  `useStoredValue`, `StartScreen` + `SidebarLayout` + `ChatView`, and a history
  route over `ctx.clientTranscript`); `home-assistant-agent` gains a "Coming up"
  panel over `clientRunsRoutes` + `useClientRuns`; `outbound-call-agent`'s page
  uses `TextField`, `TextAreaField`, `useStoredValue` and `phoneE164`.
- ac38a37: A deployed worker carries only the speech SDKs its agent declares. The worker is
  one file, so every vendor STT/TTS opener the runtime loads lazily was inlined
  regardless: the quickstart's worker was 9.8 MB, 42% of it the ElevenLabs SDK,
  for an agent on the default AssemblyAI pipeline. aai build and aai deploy now
  read the agent's own config and leave out the vendors it cannot reach; a stub
  throws, naming what was left out, only if a runtime is handed such a provider
  anyway.
- 1f6553d: The starter templates now mark their 34 write tools — bookings, orders,
  cancellations, dispatches, sent messages, incident and ticket records — with
  `effect: "write"`, so a caller's "uh-huh" spoken over the agent's confirmation
  question cannot trigger one. Lookups, cart and draft steps that a later tool
  commits, and internal notes stay unmarked.
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [ac38a37]
- Updated dependencies [1f6553d]
- Updated dependencies [f1a994b]
- Updated dependencies [1f6553d]
- Updated dependencies [f1a994b]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [5a7e065]
- Updated dependencies [1f6553d]
- Updated dependencies [f40ff5e]
- Updated dependencies [1f6553d]
- Updated dependencies [6a967bc]
- Updated dependencies [5a7e065]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [e7cc510]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1d6304d]
- Updated dependencies [90f9990]
- Updated dependencies [1f6553d]
- Updated dependencies [fccf609]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [af9fb16]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
- Updated dependencies [1f6553d]
  - @alexkroman1/aai-runtime@0.18.0
  - @alexkroman1/aai@0.18.0
  - @alexkroman1/aai-ui@0.18.0

## 0.17.0

### Patch Changes

- Updated dependencies [a8a37ac]
- Updated dependencies [eb14ffe]
- Updated dependencies [1418d62]
- Updated dependencies [b1d73be]
- Updated dependencies [1262e21]
- Updated dependencies [8f93cca]
- Updated dependencies [130bc0c]
  - @alexkroman1/aai@0.17.0
  - @alexkroman1/aai-runtime@0.17.0
  - @alexkroman1/aai-ui@0.17.0

## 0.16.0

### Patch Changes

- Updated dependencies [06d09d5]
  - @alexkroman1/aai@0.16.0
  - @alexkroman1/aai-runtime@0.16.0
  - @alexkroman1/aai-ui@0.16.0

## 0.15.5

### Patch Changes

- 3bada25: Template fixes from a live eval run: `meeting-recap-agent` no longer cancels and
  restarts a running recap (which paid for a second transcription),
  `executive-inbox-agent` says `edit` sends and keeps it for real changes to the
  draft, and the pizza, quickstart, topic-briefing and tabletop RPG prompts cover
  cases they left ambiguous.
- @alexkroman1/aai@0.15.5
  - @alexkroman1/aai-runtime@0.15.5
  - @alexkroman1/aai-ui@0.15.5

## 0.15.4

### Patch Changes

- Updated dependencies [d6bf377]
- Updated dependencies [effb401]
  - @alexkroman1/aai-ui@0.15.4
  - @alexkroman1/aai@0.15.4
  - @alexkroman1/aai-runtime@0.15.4

## 0.15.3

### Patch Changes

- Updated dependencies [4a291dd]
  - @alexkroman1/aai@0.15.3
  - @alexkroman1/aai-runtime@0.15.3
  - @alexkroman1/aai-ui@0.15.3

## 0.15.2

### Patch Changes

- d02864f: Outbound Caller template: keep the API key label on one line instead of stacking
  the `CALLS_API_KEY` code and closing parenthesis as separate column items.
- @alexkroman1/aai@0.15.2
  - @alexkroman1/aai-runtime@0.15.2
  - @alexkroman1/aai-ui@0.15.2

## 0.15.1

### Patch Changes

- Updated dependencies [89737d1]
- Updated dependencies [9ed592e]
  - @alexkroman1/aai-runtime@0.15.1
  - @alexkroman1/aai-ui@0.15.1
  - @alexkroman1/aai@0.15.1

## 0.15.0

### Patch Changes

- Updated dependencies [851a4ab]
  - @alexkroman1/aai@0.15.0
  - @alexkroman1/aai-runtime@0.15.0
  - @alexkroman1/aai-ui@0.15.0

## 0.14.4

### Patch Changes

- Updated dependencies [d266c27]
  - @alexkroman1/aai@0.14.4
  - @alexkroman1/aai-runtime@0.14.4
  - @alexkroman1/aai-ui@0.14.4

## 0.14.3

### Patch Changes

- f02133e: Add the outbound-call-agent template: an HTTP API (POST /api/v1/calls) and
  console page that place phone calls with stepPlaceCall, carry out a task on
  each, and return the transcript, summary and outcome.
- f02133e: `aai dev --tunnel` now works for agents with a `client.tsx`: the tunnel's
  hostname is added to Vite's `server.allowedHosts`, so requests through it (the
  page, the API, and webhooks such as Twilio's) are no longer refused with
  "Blocked request. This host is not allowed."
- Updated dependencies [d648b81]
  - @alexkroman1/aai@0.14.3
  - @alexkroman1/aai-runtime@0.14.3
  - @alexkroman1/aai-ui@0.14.3

## 0.14.2

### Patch Changes

- Updated dependencies [d66b0c3]
- Updated dependencies [f7c51dc]
  - @alexkroman1/aai@0.14.2
  - @alexkroman1/aai-runtime@0.14.2
  - @alexkroman1/aai-ui@0.14.2

## 0.14.1

### Patch Changes

- Updated dependencies [7554cd0]
  - @alexkroman1/aai-ui@0.14.1
  - @alexkroman1/aai@0.14.1
  - @alexkroman1/aai-runtime@0.14.1

## 0.14.0

### Patch Changes

- 382c1de: Template example tests read their fetch stubs from `vi.fn` call records and
  narrow with `assert`.
- Updated dependencies [5fa348b]
- Updated dependencies [f6aa687]
- Updated dependencies [3c0d0dd]
- Updated dependencies [67f7354]
- Updated dependencies [8820f2c]
- Updated dependencies [f869b6a]
- Updated dependencies [b77171d]
- Updated dependencies [66953d5]
- Updated dependencies [dd2e1db]
- Updated dependencies [99400e3]
- Updated dependencies [5fa348b]
- Updated dependencies [5ded42b]
- Updated dependencies [a9267f2]
- Updated dependencies [99400e3]
  - @alexkroman1/aai@0.14.0
  - @alexkroman1/aai-runtime@0.14.0
  - @alexkroman1/aai-ui@0.14.0

## 0.13.0

### Minor Changes

- The first `0.x` release. Versions 1.0.0 through 18.0.0 were pre-release history and are not carried forward; this line restarts at 0.13.0, the lowest `0.x` not already on the registry. During `0.x` a breaking change is a minor bump.
- Every deprecated API is removed: `createRuntimeServer` (use `createServerForRuntime`), `AgentInstructions` (`Exclude<AgentSystemPrompt, string>`), `StaticAgentParams` (`WorkflowAppAgentParams`), `scriptedToolContext` and its two types (`createToolContext` takes the `generate`/`delegate` scripts and exposes `ctx.model`/`ctx.desk`), `SessionSlot.projection(view)` (declare `sessionSlot(key, create, { view })` and pass `slot.projected`), the record form of `agent({ syncState })` (pass a projection or a list), and `aai test --all` (now a usage error).
- Every legacy fallback is removed: `session.configured.sessionId` is required and `?resume=1` is gone, the platform base URL is read only from `AAI_PLATFORM_BASE_URL`, and a configuration with no stages is S2S only with an explicit `s2s` descriptor.
- Every API contract epoch restarts at 1.

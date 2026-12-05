---
summary: >-
  Text mode
read_when: >-
  working on text mode or the `/eval` surface
---

# TEXT-AGENT-CLAUDE.md — driving an agent from text, and the eval surface

Reference: which subpath an eval imports, what a keyless run gets, and how text
mode drives an agent.

## Driving an agent from text is a published surface

`@alexkroman1/aai-runtime/eval` and `/eval/vitest` are how an agent is measured
rather than merely tested: `openEvalSession` stands up a REAL session — this
runtime, the pipeline transport, the LLM on a live key, the tool executor, `ctx`
and its slots, history trimming, the step budget, the event stream — with the
two speech stages replaced by fakes, and hands back a `say()` that returns the
TURN it provoked.

**It is published so a user's project (and every template, which IS one) can ask
"given this utterance, did the agent do the right thing".** `aai-evals` imports
the same surface, so there is one copy of the two harness rules
`eval/stub-speech.ts` and `eval/session.ts` record in place: a fake TTS that
forwards silence turns every case after the greeting into a barge-in, and a
`say()` that waits for "a reply" settles on the PREVIOUS one.

Four decisions worth not relitigating:

- **`say()` returns an `EvalTurn`, not void.** "On that turn" is most of the
  meaning of almost every claim an eval makes, and the run-wide view has a trap
  in it: `agent()` injects a default GREETING, which is a real turn, so `said()`
  already has an entry before a case has spoken. The first draft's own unit test
  caught that.
- **The assertion VOCABULARY is not published, and the READERS are.** `saidIn`,
  `toolCallsInEvents` and `TURN_ENDS` are facts about an event list;
  `aai-evals`' matcher surface (`calledTool`, `toolOrder`, `saidSomething`, the
  recording runner behind them) is a promise about a NOISY instrument and stays
  private until the variance work in that package's guide exists to measure it
  with. A vitest `expect` over a turn is what a template needs, and it is what a
  template gets.
- **`TURN_ENDS` crossed the boundary with the session**, because the two must
  agree by construction: it is what `say()` waits for AND what partitions a run
  into turns for the assertions. It was written out twice once, and a third
  terminator added to one copy makes `say()` return mid-reply while the
  assertions still think the turn is open — the agent reads as misbehaving.
- **An S2S agent is REFUSED by name.** The vendor owns the whole turn there, so
  there is no text seam to drive, and silently running it as a pipeline agent
  would evaluate a configuration nobody deployed.

### The agent's system prompt is RESOLVED here, per turn

`AgentDef.systemPrompt` is `string | ((ctx: AgentSessionContext) => string)`
(`AgentSystemPrompt`, `sdk/agent-instructions.ts`), so `stream()` splits it with
`staticSystemPrompt` / `systemPromptResolver` and calls a resolver with this
agent's session context when it assembles the request. This path had been
reading the field BARE, which was correct while the field was a string and
became a silent defect the moment it was not: `streamText` takes whatever
`system` is and stringifies a function, so the model would have been instructed
with `text-agent.ts`'s own source, fluently and with nothing failing.

**Once per TURN here, not once per step.** This door assembles one request and
lets the AI SDK step it, where a voice session re-resolves at each
`startLlmStream`. A resolver that moves between two steps of the same reply
therefore does not move here.

A turn's own `TextTurnOptions.systemPrompt` stays a plain `string` and still
wins. It is written for one turn, so there is nothing left for a resolver to
answer later — and a caller that wants one calls the function itself.

### A text agent's turns are the SAME event stream, narrowed

`createTextAgent({ onEvent })` reports a turn as `SessionEvent`s — the union a
voice session emits — so `saidIn`, `toolCallsInEvents`, `toolArgsIn`,
`toolResultIn`, `customEventsIn`, `describeToolCalls` and `TURN_ENDS` all take a
text turn with no second implementation, and `runTextAgent` hands the recorded
list back as `TextAgentTestRun.events`.

**The argument, the emitted set, and the eleven refusals live in
`src/text-agent/events.ts`'s module doc** — this guide is REFERENCE and that
file is where the reasoning has to be read from. Four things worth knowing
before touching either:

- **It is one union, not two.** A `TextAgentEvent` vocabulary of its own would
  mean a second set of readers and a second set of assertions above them, and
  the one thing worse than an ungradeable agent is two vocabularies that
  disagree about what a tool call is. The measured cost of having neither is
  `aai-studio-server/src/studio-eval-target.ts`, which grades an
  `agent({ mode: "text" })` definition with five REGEXES over tool-output text.
- **`session.configured` is refused for want of an honest field**, and it is the
  only member refused on those grounds: it requires `audioFormat`, `sampleRate`
  and `ttsSampleRate`, `0` fails the schema, and any real number is a lie a
  client would negotiate against. A synthesized field is worse than an absent
  event, because an assertion will believe it.
- **The terminator is derived from the stream's own terminal part** — `finish`,
  `abort` or `error`, all through one `onChunk` — and guarded, first one wins.
  A/B'd: removing the guard fails seven specs, because the SDK's flush fires the
  backstop `onEnd` on an ordinary turn as well.
- **It is ADDITIVE.** A turn is still the vendor's own `StreamTextResult` at
  runtime (published as the `TextTurnResult` slice; the full type is
  `HostTextAgent`'s, internal), and a text agent with no `onEvent` installs no
  per-part callback at all.

### A TEXT agent is evaluated by `openEvalTextAgent`, its own harness

`@alexkroman1/aai-runtime/eval` carries both, and there are two because
`createRuntime` REFUSES `mode: "text"` by name: a text agent fills no pipeline
stages and resolves no transport, so there is nothing for the fake speech pair
to stand between and `openEvalSession` structurally cannot serve one. Everything
a case can SEE is the same — `send()` is `say()`, it hands back the same
`EvalTurn`, `events()`/`said()`/`toolCalls()` read the same, and every reader
and every `aai-evals` assertion above them applies unchanged, because a text
agent emits the same `SessionEvent` union (see the section above).

**The argument for every decision is in `src/eval/text-agent.ts`'s module doc**
— this guide is REFERENCE. Four things worth knowing before touching either
harness:

- **The turn wait is STRUCTURAL here, not a poll.** The voice harness polls the
  event list for a `TURN_ENDS` member anchored to its own
  `userTranscript.committed`, because the session runs on its own clock. This
  harness owns the stream, so `await result.consumeStream()` IS the wait: the
  terminator is a synchronous consequence of the stream's terminal part, so a
  turn with none is a HARNESS fault reported as such rather than waited out. A
  deadline (`turnTimeoutMs`, 90s as in the voice harness) is still armed for the
  one case the harness cannot resolve — a provider that never answers — and it
  is an `AbortSignal.timeout` handed to the turn, so it CANCELS rather than
  abandoning a stream that keeps spending tokens.
- **One agent per conversation, which `runTextAgent` deliberately is not.** That
  helper builds a fresh agent per call and mandates a script (right for a spec);
  an eval's `sendAll` is one conversation, so this builds ONE `createTextAgent`
  and streams each turn on it — which is what makes `ctx.state` slots and the
  model's own view of the history mean across turns what they mean in a session.
  The harness accumulates the `ModelMessage` list itself, so a case says lines.
- **The keyless fallback is `installStubLlm`, never `scriptedTextModel`.** The
  option is an `LlmProvider` DESCRIPTOR and it rides on the agent DEFINITION, so
  a scripted run resolves through `registerLlmKind` with a real env var exactly
  as a live one does — and `ctx.generate` is scripted with it. A
  `scriptedTextModel` passed as `createTextAgent({ model })` would leave
  `ctx.generate` resolving the agent's own descriptor and 401ing three layers
  down inside a tool, which is the hole `EvalCaseOptions.stubGenerate` exists to
  close; its answer-an-empty-step-past-the-end rule is also wrong for a harness
  that cannot know how many model calls a turn will make. The MODE decision and
  the announce stay with whoever owns the policy (`describeEval`, or
  `aai-evals`' `gate.ts`), as they do for `openEvalSession` — with no credential
  and no `llm` this throws from `resolveLlm` at open time naming the env var.
- **`evalCredentials` over-asks for a text agent, so there is a second gate.**
  It answers "can this machine run this AGENT", and its no-complete-pipeline
  branch adds the default AssemblyAI STT key — so a text agent declaring
  `anthropic()` was reported as needing `ASSEMBLYAI_API_KEY` it will never read,
  which SKIPS a suite the machine could have run live. `evalTextCredentials`
  (`/eval`) asks about the LLM alone, and about the DEFAULTED descriptor when
  the agent declares none, so the question is asked about the model the run
  would really use.

### And a text suite is `describeTextEval`, on `/eval/vitest`

Its own function rather than a flag on `describeEval`, for the reason there are
two harnesses at all: `openEvalSession` stands up `createRuntime`, which refuses
`mode: "text"` by name, so nothing about the two can be merged below the suite.
What IS shared is everything a case author sees — the two modes, the announce
line, the per-case `stubReply`, the `live`/`scripted` markers, the `EvalTurn`,
and every reader and assertion above it — so a case moved between the two files
changes one word. `modeFrom` is shared rather than copied, because
`AAI_EVAL_STUB` and `AAI_REQUIRE_EVAL` have to mean one thing across every eval
suite and a second copy of that three-branch decision is how one of them comes
to be honoured by two doors of three.

Two things differ, and both are properties of the MODE. The case context is
`{ agent }` rather than `{ session }` — there is no session, and naming it one
is the kind of sameness that costs a reader an hour when they go looking for the
transport. And no workflow engine is opened per case, where `describeEval` opens
one for an agent that declares `workflows`; a text agent may still be handed a
client through the options, and the automatic open is missing because nothing
has needed it rather than for a reason.

`templates/coding-agent` is the worked example, and it is what forced this: a
template's eval must import `@alexkroman1/aai-runtime/testing/vitest`
(konsistent's `template-eval-spec`), and before this the only thing there for a
text agent was a voice suite that would refuse it.

Two differences a case author meets, both properties of the MODE: there is no
greeting turn (`createTextAgent` drops the definition's `greeting`, which
`agent()` defaults for every agent), so `said()` opens empty rather than with a
line; and a text turn commits its reply ONCE, joined across steps, where a voice
session commits per utterance.

### The `run_code` readers import the REFUSAL, and never re-type it

`runCodeIn(calls)` and `runCodeOutput(calls)` (`eval/run-code.ts`) are the two
halves of the one builtin whose answer an eval could not otherwise read: the
code the agent wrote (through `toolArgsIn` with the builtin's own schema, so a
`code` argument the model renamed fails naming the field rather than reading as
`""`) and what it printed, verbatim. Four template evals had each declared the
same schema and the same `codeIn`, and each guarded the output with
`not.toMatch(/only available in the sandboxed runtime/)` — a regex over a
sentence `@alexkroman1/aai`'s `createRunCode` owns, so a rewording there would
have passed all four against a refusal, which is the state the assertion exists
to catch. The sentence is `RUN_CODE_REFUSAL` on `/host-internal` now, written by
the executor and imported by `runCodeOutput`, which THROWS on it naming the fix
(`runCode: createVmRunCode()`). Nothing re-spells it.

Two things this deliberately did NOT add. **No `runCode: "vm"` option on
`describeEval`**: a string alias for one exported factory is a second spelling
of the same thing, `vm-run-code.ts` argues that an executor is a capability
grant that should be visible at the call site, and keeping `DescribeEvalOptions`
structurally equal to `EvalSessionOptions` minus `agent` is what lets a case
move between the two doors without its options changing type. And **no
`expectBuiltinAnswered(turn, name, result)`**: the wiring claim three tutor
templates wrote in twenty lines — the refusal string satisfied `toBeDefined()` —
is `expect(toolNames(turn.toolCalls)).toEqual(["run_code"])` plus
`expect(runCodeOutput(turn.toolCalls)).toBe("2")`, which already throws on the
refusal. A new name for a claim two existing readers make is surface with no
reader. (A `callsNamed(calls, name)` was skipped on the same ground:
`toolArgsIn`'s doc records the `.filter((c) => c.name === …)` idiom as the thing
it exists to replace.)

**`EvalTurn.errors` and `errorsIn(events)`** are the runtime's own report of a
turn, typed as the narrowed `SessionEvent` member rather than under a new name.
Three evals wrote `events.some((e) => e.type === "error.reported")` and asserted
it `false`, which fails as "expected true to be false"; the list prints the code
and the message. A turn's list can only hold `code: "tool"` — the pipeline
faults are refused before a case sees the turn (`_turn-faults.ts`).

**`expectToolBeforeSpeech(turn)`** is the one per-turn CLAIM on the barrel, and
`eval-barrel.ts`'s doc carries why it is a throw rather than a reader: an
ordering has no value to hand back, and the two `findIndex`-and-`toBeLessThan`
copies it replaced failed as "expected 4 to be less than 2", naming neither the
sentence spoken too early nor the tool.

### A template eval imports from `/testing` and `/testing/vitest`, and NOWHERE else

**That is konsistent's `template-testing-doors`** (the SDK's `/testing`
subpaths, `/eval` and `/eval/vitest` refused in every template file) **plus
`template-eval-runtime-subpaths`** (the root barrel, `/auth`, `/metrics` and
`/tracing` refused for `templates/**/*.eval.test.ts`), with `/internal` already
refused by `template-authoring-boundary` — together a complete deny-list over
this package's export map minus the two doors. The descriptions carry the
argument, including why `/eval` re-exports `RunCodeExecutor` rather than letting
a template reach past it for a type.

### A workflow app is evaluated by RUNNING it

`describeWorkflowEval` / `openEvalWorkflows` are the other half, and they exist
because a `workflowApp()` template — six of the shipped ones — has no session
for `openEvalSession` to open, no microphone and no model in its config. Its
whole product is a durable run, and nothing in the SDK could evaluate one: a
page starts a run over HTTP against a DEPLOYED agent, and a spec drove the
exported steps one at a time. `app.run(def, input)` answers an `EvalWorkflowRun`
— status, output, error, plus what the run NARRATED (`reported`), emitted, and
slept.

**The engine is the real client over a real key store.**
`eval/workflow-engine.ts` implements the existing `WdkAdapter` seam in memory
and `openEvalWorkflows` hands it to `createWorkflowClient` over
`createMemoryKeyStore()` — so the schema validation, the def→name mapping, the
correlation-key index, the snapshot union and `lastLine`'s tail-first rule are
all production code rather than a fake's approximation of it.

**It is NOT a durability test, and that sentence is load-bearing.** A
`"use workflow"` body is durable only after the DevKit's builder has transformed
it, and an eval imports it through a test runner with no bundler in the path —
so the body runs as an ordinary async function. No journal, no replay, no
suspension, and a step's `maxRetries` is INERT, which has a measured
consequence: a provider 429 that a deployed run would ride out FAILS an eval run
(it happened, on a sixth live run inside three minutes). `sleep()` is RECORDED
rather than taken, which is what lets a case assert `podcast-digest-workflow`'s
schedule without waiting a day. Four `WorkflowClient` methods have no honest
answer here and say so. Do not describe a case written on this as covering
replay, resume or retry — `aai-cli`'s `dev-workflow.scenario.test.ts` is the
tier that does.

**Three things a workflow eval CANNOT reach, each costing a real case.**
`createHook()` throws untransformed and — unlike `sleep()`, whose slot the
engine publishes into — offers no seam to fill (`@workflow/core`'s hook creation
throws unconditionally), so `meeting-recap-agent`'s retention gate, its headline
port of Temporal's `expense`, is unevaluable and its eval says so rather than
asserting around it. `wakeUp` answers `0`, so a "send it now" tool can only ever
report that nothing was waiting. And because `sleep` is recorded rather than
taken, an in-flight run is observable only by HOLDING a provider response — a
`Promise.race` against a durable sleep resolves instantly here, so a case that
wants to see a run mid-flight scripts a slow step instead of sleeping. A
`vi.mock("workflow", …)` factory owned by this package, and an
`openEvalWorkflows({ sleeps: "block" })`, are the two shapes that would close
the first and third; neither is built.

**A workflow app's credential gate is a different question**, hence
`evalWorkflowCredentials`: `requiredProviderEnvVars` returns `[]` for a
`mode: "workflow-app"` agent, so asked alone it reports every workflow app
"ready" and a keyless run goes live and 401s three layers down inside a step. It
reads `requiredEnv` too, which is the only place a workflow app declares what it
needs.

**And in stub mode a declared key nobody has is a PLACEHOLDER, by both doors.**
A step reads its key with `requireStepEnv`, which throws by name, so a scripted
run with no key failed on the credential before reaching the fake a case had
installed. `describeWorkflowEval` fills every missing declared key with
`aai-eval-stub-credential` (`eval/_stubbed-env.ts`); `describeEval` does the
same for the engine it opens beside a voice agent that hands off to a run — it
used to hand that engine exactly the `env` the suite passed, so both templates
with that shape carried an `EVAL_ENV` of their own to say
`process.env.ASSEMBLYAI_API_KEY ?? "eval-scripted-key"`. In LIVE mode nothing is
filled: the mode was chosen because nothing was missing, and a placeholder would
turn a real call into a 401 that reads as the provider's fault.

### A keyless run gets a SCRIPTED model, not a skip

`describeEval` (on `/eval/vitest`, which is what pulls the optional `vitest`
peer) resolves one of two modes and ANNOUNCES it on every run:

|                          | model                         | what it proves                                                                                                            |
| ------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| credential present       | live                          | the agent's BEHAVIOUR — a noisy measurement (see `packages/aai-evals/CLAUDE.md`: identical code has scored 0.56 and 0.60) |
| none, or `AAI_EVAL_STUB` | scripted (`eval/stub-llm.ts`) | the WIRING — `agent.ts` boots, tools resolve, the session reaches a reply, the eval file drives something                 |

The third state is the interesting one, because the two obvious states leave a
skipped suite indistinguishable from a BROKEN one. A stub run is deterministic,
free, ~1s, and takes the same code path as a live run below the model — the
descriptor is the only thing swapped, and it goes in through `registerLlmKind`
like any provider. That is what makes it worth gating on, and CI does:
`check.yml`'s integration job runs the template evals with `AAI_EVAL_STUB=1`,
set EXPLICITLY so a key reaching that environment cannot turn a required check
into a paid, flaky one. The live eval tier still gates nothing.

`AAI_REQUIRE_EVAL` is the opposite instruction — a missing credential FAILS
rather than downgrading — for a pipeline that means to measure. A case whose
claim no script can honestly satisfy carries `{ live: true }` and is skipped in
stub mode; anything else carries a `stubReply` chosen so the case still passes,
because a case that fails against its own stub measures nothing.

What the stub gate CATCHES, stated because "wiring" is vague: a template whose
`agent.ts` stopped booting, whose `tools/` stopped resolving, whose provider
config no longer validates, or whose eval file stopped driving a session — every
one of which a suite that skips reports as green. `templates/quickstart-agent`
is the worked example (`packages/aai-templates/CLAUDE.md`), and the two things
that belong to a template rather than to this harness are there: the unit-tier
exclusion for the `.eval.` infix, and a template reading the ENVIRONMENT for a
credential and never a developer's CLI config.

**A template that ships an eval owes two things**, and both are config whose
absence is silent. Its package's unit-tier `exclude` needs the `.eval.` infix —
`aai-templates`' `include` is `templates/*/*.test.ts`, which MATCHES an eval
file, so without it `pnpm test` drives a live model on every developer's key
under a 5s budget it cannot meet. And a template's eval must read the
ENVIRONMENT for a credential and nothing else: no fallback to
`~/.config/aai/config.json`, which `aai-evals`' own gate has, because a template
ships to users and may not read a developer's CLI config — `aai eval` supplies
the key out of the project's `.env`, which is also why `ASSEMBLYAI_API_KEY` is
declared in `check:eval`'s `env` in `turbo.json` (strict env mode strips an
undeclared variable silently, leaving every case scripted with a key exported
right there in the shell).

**Four seams a case can fill, each one paid for by a template that could not be
evaluated without it.** `runCode` backs the `run_code` builtin, which otherwise
refuses exactly as it does off-platform — correct, and it meant the three tutor
templates' headline feature (the arithmetic the builtin owns) could be asserted
as a CALL and never as an answer. `fetch` keeps a case off the network, because
a scripted `visit_webpage` really visits. `toolTimeoutMs` reaches the session's
per-call deadline, which was unreachable from any caller: a graded retrieval
loop measured at 22-30s against ~10x gateway variance times out at 30s and the
case then measures the deadline instead of the agent. `workflows` supplies
`ctx.workflows`, without which a tool that starts a run cannot execute at all.

**Who is calling is recorded where a connection records it.** `clientId`,
`phone` and `call` (on `EvalSessionOptions`, so per suite, and on
`EvalCaseOptions` per case) go through `recordSessionIdentity` (the runtime's
one identity writer) under the session id before the session is built — the
point `session/ws-handler.ts` and `telephony-server.ts` record them — so
`sessionClientId`, `sessionCall`, `sessionContext`'s args, `onSessionEnd` and
the client binding all read the same values (`eval/_session-identity.ts`). A
downstream suite had wrapped `sessionContext` to hand it a fake `call`, which
reached the hook and nothing else. Two decisions:

- **A refusal is `session.refused`, not a throw.** The refusal is often the
  claim (a calling agent refusing a stream that names no call it placed), and a
  throw lands before `describeEval` hands the case a session. `say()` on a
  refused session rejects naming the reason, so an unexpected refusal still
  fails at the first line.
- **A non-E.164 `phone` THROWS**, where the socket drops it: a device's typo is
  a stranger's input, an eval's is the author's.
- **A case's `null` CLEARS the suite's field** (`clientId: null`, `call: null`),
  absent keeps it. `runCase` takes the three out of the suite's spread before
  applying the case's, because spreading them in and overriding could only
  replace, and a calling agent's "not a placed call" refusal sits in a suite
  whose other cases are all the one call.

The greeting wait reads `sessionContext`'s answered greeting by WATCHING the one
call the runtime makes (`observeSessionContext`), never by calling the hook
again: a calling agent's hook claims the call row.

**`endSession(ctx)` takes effect.** The session is built with
`runtime.createSession` directly, so no ender was registered and a tool's
`end_call` answered `false` while the session kept answering. `_session-end.ts`
claims one where `session/attach.ts` does and ends the session the way the paced
sink does, minus playback: `afterReply` (default) at the reply's own terminator,
so the goodbye is captured whole; `afterReply: false` at once. Either way it is
the session's ordinary stop, so `onSessionEnd` fires when the agent hangs up.
**The ending turn, and `close()`, AWAIT that hook** (`watchSessionEndHook`,
bounded at 10 s): the runtime calls it without awaiting, so its writes landed
after the turn returned and a downstream suite polled for them with
`vi.waitFor`. It watches the one call the runtime makes, as
`observeSessionContext` does, and hands the result back untouched so the runtime
still logs a rejection. The turn says so (`endedSession`, optional on `EvalTurn`
because a `SimulationTarget` builds its own turns), `session.ended` reads it
live, `say()` then rejects, and `sayAll` stops after the ending turn. The eval
session stops ONCE through one `stopSession`: the core's `stop()` is idempotent,
the runtime's wrappers around it are not, and a second call fired `onSessionEnd`
twice.

**`network` fails CLOSED, and the SUITE owns the global.** `evalNetwork`
(`eval/network.ts`, its own `eval-network` capability) answers a request by a
route, passes it to a `passthrough` host, or REFUSES it (a throw, or a 403) and
logs it. Every downstream fake it replaced failed OPEN — forwarding whatever it
did not recognize, because the live model's requests share the global — and
stubbed the three fetches (global, builtin, step) separately, so a hole in one
was invisible. The rules, each argued in `eval/_network-install.ts`:

- **A SCRIPTED suite that declares none still gets one** — an empty
  `evalNetwork()` (`suiteNetworkSource`): its model makes no request, so the
  only traffic is the agent's tools, and a keyless CI run reaching a third party
  was slow or flaky with nothing naming why. Each refusal is announced against
  its case (`announceRefusedByDefault`), naming the tool that tried each host
  ("get_weather tried wttr.in"): `executeToolCall` runs every body under
  `_tool-scope.ts`'s `AsyncLocalStorage`, and the network records it as
  `EvalRequest.tool`. `network: "real"` is the written-down escape hatch, on the
  suite or on ONE case (`SuiteNetwork.beginReal` passes that case through,
  unlogged; refused in a suite that DECLARED a network, whose `ctx.network` is
  typed non-`undefined`); LIVE mode, and a suite passing `fetch`, `steps` or
  `workflowOptions.stepFetch`, are left alone. Under the default the builtins
  are not handed the network as the session `fetch`, so they reach it through
  the published builtin fetch BEHIND the SSRF name check.
- **The builtin fetch is a FOURTH fetch**: `fetchJson`/`visitWebpage`/
  `webSearch` and the network builtins dial undici, never the global, so the
  dispatcher is also published as the builtin fetch (`publishBuiltinFetch`,
  `aai/src/sdk/_builtin-fetch-slot.ts`), and `stubFetchRoutes` does the same.
  `builtinFetch()` answers a published fetch behind the screen's DNS-free half
  (protocol, reserved names, literal private IPs).
- **One dispatcher per SUITE**, swapped in at `beforeAll`: `onSessionEnd` is
  fire-and-forget, so a per-case restore let a late write reach the real
  network. Between cases a request is refused into the last case's log.
- **The live model's hosts pass through unlogged, in LIVE mode only**, read off
  the agent's descriptors (`eval/_model-hosts.ts`): a hard-coded
  `assemblyai.com` is wrong the day an agent names another provider. Scripted, a
  provider host is a tool's request like any other.
- **Per case AND per repeat**: a factory is called afresh, an instance's log and
  `state` are reset. A downstream fake carried rows across `AAI_EVAL_REPEAT`
  repeats, so the second measured the first.
- **Routes share state through `state`**, not a module `let`:
  `evalNetwork({ state: () => ({ calls: new Map() }), routes })` hands it to
  each route as the third argument and exposes it as `network.state`, typed
  (`EvalNetwork<State>`), rebuilt by `reset()`. Both downstream suites kept
  their fake calls table in a `let` their network factory reassigned.
- **`ctx.network` is typed by what was passed.** `describeEval<Network>` and
  `EvalTest<Network>` read the suite's `network` (default `never` = none,
  tuple-wrapped so it does not distribute), and a case body's context is
  `EvalTestContext & { network: Network }` — no `undefined`, `state` typed. A
  case's own `network` must be of the suite's type so that stays true. The
  context itself stays non-generic and `@sealed`: a type parameter on it changed
  its arity, which the contract probe cannot mask, and the default `EvalTest` is
  then byte-for-byte the old one. The rejected alternative, a throwing accessor,
  throws on the destructure and the spread every case body does.
  `describe.test-d.ts` pins it. `network` beside `fetch` or
  `workflowOptions.stepFetch` throws: which one won would be spread order.
- The passthrough reads the AMBIENT fetch through one accessor
  (`evalPassthroughFetch`), not the pooled egress fetch `guard-invariants` rule
  29 asks for — it carries the model's traffic, whose client uses the global in
  production (the `_request-body-extras.ts` argument).

**`workflows` takes a FACTORY too, and the case gets the live client.**
`describeEval`'s `workflows` is a `WorkflowClient` or `() => WorkflowClient`,
called per case AND per repeat like `network`'s (the named
`DescribeEvalOptions.workflows` stays an instance: widening a published option
to a union breaks code that reads it, and the probe says so), and
`ctx.workflowClient` is the client the session's `ctx.workflows` is — the
suite's, else the engine's `workflows.client` — typed by the suite's
(`EvalTest<Network, Client>`, the same intersection). A downstream suite's
recording `createStubWorkflows` was one module object whose log every case reset
by hand. `ctx.workflows` stays the ENGINE (`EvalWorkflows`), which a
suite-supplied client replaces.

**`ctx.generate` answers from the script too**, and that was a hole rather than
a limit: `generateText` calls the fake model's `doGenerate`, which used to
throw, so every tool that reasons with a model — a grader, a planner, a
rewriter, i.e. the central tool of two shipped templates — answered "doGenerate
not implemented" in a scripted run and read as the agent being broken.

Two things in `describeEval`'s SIGNATURE are decided by a linter rather than by
taste, both A/B'd against Biome 2.5 and both invisible until a user's own
project reddens on a file this SDK told them to write: the callback parameter is
named `test` (`noMisplacedAssertion` matches the CALLEE IDENTIFIER, so an
`expect` inside `evalTest(…)` is an error), and a case body takes a DESTRUCTURED
context (`noDoneCallback` reads the first positional parameter of an async test
callback as jest's `done`, so `async (session) => …` is an error where
`async ({ session }) => …` is vitest's own fixture shape). Do not "tidy" either.

### A simulated caller, and a judge

`simulateCall(target, { caller, llm })` (`eval/simulate.ts`) has a SECOND model
play the user — a `persona` and a `goal` — against an `EvalSession` or an
`EvalTextAgent`, until it calls `end_call` or `maxTurns` runs out.
`judgeCall(input, { criteria, llm })` (`eval/judge.ts`) has a model rule on each
criterion over the result. Both are their own `eval-simulate` capability, on
`@alexkroman1/aai-runtime/eval/vitest` (re-exported by `/testing/vitest`, the
eval file's door) and the runner-free `/eval` — they once had a subpath of their
own — and a `describeEval`/`describeTextEval` case builds the pair with
`evalSimulation({ mode, target: session })` (`eval/simulation-context.ts`)
rather than finding it on its context. The `agent`, the suite's `env`, `llm` and
`providerEnv`, and its
`simulation: { callerLlm, judgeLlm, judgeMaxOutputTokens }` defaults come from
the RUNNING suite — an `AsyncLocalStorage` frame that `runCase` and
`describeTextEval` enter around the body (`eval/_suite-frame.ts`) — and anything
the call passes wins; outside a case, a call with no `agent` throws. They used
to be intersected into `EvalTestContext` and the suite/case options, which made
every change to a simulation an epoch of the harness a case runs in. Six
decisions worth not undoing:

- **The caller drives the same `say()`/`send()` a scripted case does.** A
  simulated call is a list of ordinary `EvalTurn`s, so `turnCalling`,
  `expectCalled` and the rest read it unchanged; there is no second harness.
- **`end_call` is the CALLER's tool, offered to the simulating model only.** It
  has no `execute`, so `generateText` stops on it. A call that hits `maxTurns`
  reports `endedBy: "max-turns"` rather than passing quietly, because "the
  caller never got what they came for" is the finding a simulation most often
  exists to surface. The AGENT hanging up (`endSession(ctx)`) is the third
  ending, `endedBy: "agent"`: the loop stops on the turn whose `endedSession` is
  true, since `say()` into a dead line rejects.
- **The judge is never asked "did it pass".** It returns a ruling per criterion,
  matched by NUMBER, and `pass` is `every` over them; a criterion it skipped
  fails with that said. A skipped ruling is the judge's failure, so the call is
  retried once; still missing, the verdict fails INCONCLUSIVE (`explain()` opens
  with "judge error"). An empty criteria list throws.
- **The judge reads BOTH sides.** Handed turns it rendered tool calls and
  replies only, so "only 9 PM was offered" had no evidence and failed by the
  judge's own rule; each turn now opens with its `userTranscript.committed`
  line. It also takes a session (`Pick<EvalSession, "events">`) and reads the
  whole conversation, uncut (`conversationOf` in `transcript.ts`), which is what
  retired a downstream suite's own transcript function for the judge.
- **Keyless, both are SCRIPTED**, like the agent's own model: `stubCaller` is
  the caller's lines (ending on `{ tool: "end_call" }`), `stubJudge` the rulings
  — both `evalSimulation` options, driven by the case's own `mode` — and a stub
  verdict carries `scripted: true`. `runJudge`'s flag is in-package so nothing
  else can label a verdict.
- **Live, both default to the model the agent is evaluated on**, overridable
  with `callerLlm`/`judgeLlm` per call or per suite. One key, one bill; a
  stronger judge is one option away.
- **The judge always sends an output-token budget** —
  `JudgeCallOptions.maxOutputTokens`, default 8000
  (`DEFAULT_JUDGE_MAX_OUTPUT_TOKENS`), `judgeMaxOutputTokens` on
  `evalSimulation` and the suite — because a provider's own small default cut
  long verdicts off mid-JSON, which reads as the judge skipping criteria.

Text only, like everything on this subpath: `latencyMs` is committed utterance
to first reply text, i.e. model and tool time, never endpointing or synthesis.
Audio simulation (a TTS caller paced into `ServerSession.onAudio`) is level 2
and not built. `quickstart-agent`'s eval is the worked example.

## Telling a DEFECT from the instrument, and the five things that were missing

The live tier is a noisy instrument by construction, so the reading that matters
is never one case's boolean — it is which cases moved between runs. Measured
over one afternoon of eight full live passes of the 28 template suites: **15
failures became 10 while the MEMBERSHIP churned by five suites**, four of which
nobody had touched. Two of the failures in the first run were gone by the second
with no change at all (a 90-second gateway timeout, a one-off malformed JSON),
and two of them reproduced every single run and were real (a chain the model
does not make, a rule the prompt had inverted).

Everything below exists because that judgement was made by hand — running the
whole suite repeatedly and diffing the failure lists — while the harness had the
pieces to make it for free.

- **`AAI_EVAL_REPEAT` and `AAI_EVAL_ONLY` were SILENT NO-OPS here.** Declared in
  `check:eval`'s `env`, forwarded by `scripts/run-evals.mjs` as `--repeat` and
  `--only`, documented in its header, and read only by `aai-evals` — so for all
  28 template suites both did nothing. Measured: `AAI_EVAL_REPEAT=3` on a
  two-case suite ran two tests, not six. `eval/_env.ts` reads them now and
  carries the argument, including why the duplication with `aai-evals`' own
  `_env.ts` is deliberate rather than sloppy.

- **A spread REPORT, not more failures.** With repeats on, a case that failed
  some and passed others is reported `UNSTABLE: <name> (2/4)` and PASSES; a case
  that failed every repeat throws its FIRST failure and fails. `SuiteSpread` in
  `describe.ts` argues why that is safe rather than a loophole — it is opt-in,
  CI gates the scripted run where a repeat cannot disagree with itself, and the
  live tier reports without gating anyway.

  **The summary prints the WHOLE failure** (`failureExcerpt` in `_spread.ts`):
  the full assertion message, bounded, then the failing try's transcript — each
  line said, each reply, each tool call with its args and result, and what the
  network refused, a retried request once with its count (`transcript.ts`,
  bounded per field and to the last 40 lines). It printed only the message's
  first line, and a case that passed overall shows nothing else, so two
  downstream suites appended their own transcript to every error.

  **Every failure vitest reports carries it too.** `runCase` notes the
  transcript in a side table keyed by the error; `runRepeats` appends it to the
  message of the failure it RETHROWS (`withTranscript`), original message first
  — a single run, or a case failing every repeat, used to reach vitest with the
  bare assertion. Mutated rather than wrapped, so the class, the stack and an
  assertion's `expected`/`actual` (the diff) survive. The same view is public as
  `transcriptOf(session, network?)` on `/eval`.

  Two rules for the filter: a filtered case is NOT a mode skip (the coverage
  line must not call an unmarked case "live-only"), and a filter matching
  nothing WARNS rather than tripping `registerEmptySuiteFailure`, which would
  fail every other suite for a filter aimed at one (`aai-evals/register.ts`
  warns for the same reason).

- **`expectCalled(turn, ...defs)`** names the tier's most common finding. A live
  model calls a median of ONE tool per reply (`DEFAULT_MAX_STEPS`) and then
  speaks, so "it announced and stopped" is how most cases fail — and it arrived
  as four different sentences (`expected [] to deeply equal [ 'recommend' ]`,
  `expected undefined to be defined`,
  `expected -1 to be greater than or equal to 0`,
  `expected [ 'open_email' ] to include 'draft_reply'`), none naming the
  sentence said in place of the tool. It is the sibling of
  `expectToolBeforeSpeech`, which reads the ORDER of a turn that did both.

- **`lastToolResultIn`** is `toolResultIn` without the exactly-once refusal.
  That refusal is right within a turn and wrong across turns, where a repeated
  call is ordinary — and its absence pushed cases back onto single-turn scopes,
  which is precisely the wrong direction given the p50 above. One template eval
  was restructured to give a tool its own turn purely to dodge it.

- **`EvalWorkflowEngineOptions.stepAttempt`.** The engine has no retry and
  cannot have one (nothing sits between an untransformed body and its step), so
  it answers `stepInfo()` a first-and-only attempt — which makes `isLastAttempt`
  always TRUE, so a body with a last-chance branch is measured on it by EVERY
  eval and on its primary path by NONE. `link-digest-workflow` is the worked
  case: its digest step asks for six attempts and swaps in a blunter prompt on
  the last, so the prompt five runs out of six use had no coverage at all.

**And the rule that would have prevented three of the defects outright is on
`EvalTestContext.mode`**: a value a SCRIPT determined may only be asserted under
`mode === "stub"`. That doc carries the three shipped cases that got it wrong
and what to assert instead.

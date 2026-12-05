# eval

`@alexkroman1/aai-runtime/eval` — driving an agent from TEXT, to evaluate
what it did.

The gap this closes: unit tests exercise modules, and a fuzz harness asserts
that generated orderings break no invariant. Neither answers **given this
utterance, did the agent do the right thing** — did it call the right tool,
with the right arguments, in the right order, and say the right thing. That
question needs the real runtime, the real LLM loop, the real tool executor and
the real session event stream, with only the two speech stages replaced, which
is exactly what [openEvalSession](#openevalsession) stands up.

```ts no-check
import { openEvalSession } from "@alexkroman1/aai-runtime/eval";
import agentDef from "./agent.ts";

const session = await openEvalSession({ agent: agentDef });
try {
  const turn = await session.say("hi, what can you do?");
  if (!/order/i.test(turn.text)) throw new Error(`said: ${turn.text}`);
} finally {
  await session.close();
}
```

**An eval FILE imports `@alexkroman1/aai-runtime/testing/vitest`, not this.**
That subpath (through `/eval/vitest`, which it re-exports) re-exports every name
here, plus `describeEval` (the credential gate, the scripted-model fallback
and the per-case session, so a case is its assertions and nothing else) and
the `@alexkroman1/aai/testing` stubs a case composes with. This subpath is the
RUNNER-FREE half that one is built on, for a harness that is not vitest — a
load-test stub, a recording runner — and it stays importable without vitest
installed. The simulated caller and the judge are here too ([simulateCall](#simulatecall),
[judgeCall](#judgecall), [evalSimulation](#evalsimulation)), which used to have a subpath of
their own.

**What it does NOT measure**: everything below the audio boundary —
endpointing, splits and merges, barge-in, and the
`speech.started`/`reply.cancelled` ratio. Those are properties of the boundary
the fake stages remove, and no assertion driven through this can say anything
about one. Do not name or report an eval written here in a way that implies
they are covered; `eval/session.ts` and `eval/stub-speech.ts` repeat the
warning at the seams where it would be forgotten.

[openEvalTextAgent](#openevaltextagent) is the same question asked of a TEXT agent, and it
is a second harness rather than an option on the first because
`createRuntime` REFUSES `mode: "text"`: a text agent fills no pipeline stages,
so there is nothing for the fake speech pair to stand between. Everything
above the model is shared — `send()` is `say()`, the turn record is the same
[EvalTurn](#evalturn), and the readers below take a text turn unchanged, because a
text agent emits this same event union narrowed to what it can fill honestly.

`openEvalWorkflows` is the same idea for a `workflowApp()`, which has no
session at all: it starts a real run of the real body over an in-process
engine. **That engine is not durable** — see `eval/workflow-engine.ts`, which
carries the whole account and the four `WorkflowClient` methods that have no
honest answer without a queue. Its `client` is also what
[openEvalSession](#openevalsession)'s `workflows` option takes, which is what makes a
VOICE agent's run-starting tool executable in an eval.

The assertion READERS ([saidIn](#saidin), [errorsIn](#errorsin), [toolCallsInEvents](#toolcallsinevents),
[TURN\_ENDS](#turn_ends), [toolArgsIn](#toolargsin), [toolResultIn](#toolresultin), [toolResultsIn](#toolresultsin),
[runCodeIn](#runcodein), [runCodeOutput](#runcodeoutput), [lastStateIn](#laststatein), [statesIn](#statesin),
[customEventsIn](#customeventsin), [toolNames](#toolnames), [toolCallsInTurns](#toolcallsinturns),
[turnCalling](#turncalling), [completedOutput](#completedoutput)) are here rather than a vocabulary of matchers because
an eval already has a runner: `expect` in a vitest file is the simple case, and
a case that must PROFILE rather than bisect on the first failure wants a
recording runner, which is a different tool. What both need is one honest
answer to "what did the agent say" and "which tools did it call". Each of them
THROWS rather than returning something empty when it has nothing to read —
that is the half a hand-rolled `find`/`?? ""` gets wrong, and it turns a case
asserting against `undefined` into a case that names what actually happened.

The two DIAGNOSTICS ([describeToolCalls](#describetoolcalls), [describeTurn](#describeturn)) are the
same idea for the runner's own half: a reader that throws says what happened,
and an `expect` that fails says "expected undefined to be defined" unless the
case hands it a message. Ten sites across five templates hand-built that
message, four of them byte-identically, which is what says it belongs here.

One per-turn CLAIM ([expectToolBeforeSpeech](#expecttoolbeforespeech)) is the exception to
"readers, not assertions", and it is here because the hand-written form was
WRONG in the same way at both sites: two `findIndex` calls compared by
`toBeLessThan` fail as "expected 4 to be less than 2", naming neither the
sentence spoken too early nor the tool. An ordering has no value to hand
back, so a reader could not carry that message; a claim whose only correct
spelling has a trap in it is the harness's to make once. The OTHER claim the
templates wrote out — a declared builtin really answered — needed no new
name: `toolNames` says it was called and [runCodeOutput](#runcodeoutput) throws on the
refusal that `toBeDefined()` used to be satisfied by.

Exports are enumerated explicitly (no `export *`) so the public surface is
deliberate: a new symbol in one of these modules does not ship as public API
until it is added here.

## Functions

### completedOutput()

```ts
function completedOutput<R>(run: EvalWorkflowRun<R>): R;
```

The output of a run that COMPLETED, or a throw naming what actually happened.

Every workflow eval opened its assertions with the same four lines:

```ts no-check
// The error FIRST, so a failed run names its own reason instead of
// reporting "expected 'failed' to be 'completed'".
expect(run.error).toBeUndefined();
expect(run.status).toBe("completed");
const output = run.output;
if (output === undefined) expect.fail("a completed run must carry an output");
```

Eighteen `expect(run.error).toBeUndefined()` sites across six files, twelve of
them with that comment above them verbatim. **The comment is the finding**: the
ORDER of those two assertions is load-bearing and invisible, and it is the
whole reason the block exists — write the status check first and a failed run
reports `expected 'failed' to be 'completed'`, throwing away the message that
says which step broke and why. A rule whose only enforcement is a copied
comment is a missing function.

It also narrows: [EvalWorkflowRun.output](#output) is `R | undefined` because a
failed run has none, so every case needed the `if (output === undefined)`
guard to reach a field. This returns `R`.

A reader with a throw rather than a matcher, like [toolResultIn](#toolresultin) next
door — an eval brings its own runner, and `expect` in this module would make
`@alexkroman1/aai-runtime/eval` pull one.

```ts no-check
const output = completedOutput(await app.run(digest, { url }));
expect(output.headline).toMatch(/otter/i);
```

#### Type Parameters

##### R

`R`

#### Parameters

##### run

[`EvalWorkflowRun`](#evalworkflowrun)\<`R`\>

#### Returns

`R`

***

### createStubSttOpener()

```ts
function createStubSttOpener(name: string): SttOpener & {
  last(): StubSttSession | undefined;
};
```

One fake STT stage, and the last stream it opened.

#### Parameters

##### name

`string`

#### Returns

[`SttOpener`](#sttopener) & \{
  `last`(): [`StubSttSession`](#stubsttsession) \| `undefined`;
\}

***

### createStubTtsOpener()

```ts
function createStubTtsOpener(name: string): TtsOpener & {
  last(): StubTtsSession | undefined;
};
```

One fake TTS stage, and the last stream it opened.

#### Parameters

##### name

`string`

#### Returns

[`TtsOpener`](#ttsopener) & \{
  `last`(): [`StubTtsSession`](#stubttssession) \| `undefined`;
\}

***

### createVmRunCode()

```ts
function createVmRunCode(options?: VmRunCodeOptions): RunCodeExecutor;
```

Build a `run_code` executor that evaluates in a fresh `node:vm` context and
answers with whatever the code PRINTED, with the guest's semantics:

- the code is the body of an `async` function, so top-level `await` works,
  and that function's promise is awaited before the output is read (a `.then`
  that logs is captured);
- `console.log`/`info`/`warn`/`error`/`debug` are all captured, each argument
  formatted with `String` and joined by a space (so an object prints as
  `[object Object]`, as it does deployed — a model that wants JSON writes
  `JSON.stringify`);
- the output is trimmed and capped at the guest's 100,000 characters with its
  truncation note, and a snippet that printed nothing answers
  [RUN\_CODE\_NO\_OUTPUT](#run_code_no_output) rather than `""`.

Pass it as `openEvalSession`'s / `describeEval`'s `runCode`, and the cases can
assert both halves — that the agent reached for code, and what the code came
back with.

A throw from the evaluated code (a `SyntaxError`, a `ReferenceError`, a
rejected `await`, the timeout) comes back as `{ error }` rather than
propagating, so the model is handed its own failure and the case measures
what it did next.

The timeout interrupts SYNCHRONOUS code (`node:vm`'s own `timeout`) and bounds
the wait on a promise that never settles. A busy loop AFTER an `await` runs on
the host's microtask queue, where nothing in-process can stop it; the guest
runs each call in a worker thread it can terminate.

```ts no-check
import { createVmRunCode } from "@alexkroman1/aai-runtime/eval";
import { describeEval } from "@alexkroman1/aai-runtime/eval/vitest";

describeEval(agentDef, (test) => { … }, { runCode: createVmRunCode() });
```

#### Parameters

##### options?

[`VmRunCodeOptions`](#vmruncodeoptions)

#### Returns

[`RunCodeExecutor`](#runcodeexecutor)

***

### customEventsIn()

#### Call Signature

```ts
function customEventsIn<K extends "hooks-test-d.order">(events: readonly SessionEvent[], name: K): readonly {
  data: ClientEventMap[K];
  event: K;
}[];
```

An event the AGENT named, via `ctx.send` — `{ event, data }` pairs, in order.

Filtered by name when one is given. A nudge that must arrive ONCE is the shape
that wants this: "exactly one `wind_down` on the third pick, none on the
fourth" is a claim about this list and about nothing else.

**Typed by `ClientEventMap` when the agent declared the name there**: an
augmented map types `data` as the declared payload, so a case reads a field
off it with no cast. A name nobody declared still answers `unknown`.

##### Type Parameters

###### K

`K` *extends* `"hooks-test-d.order"`

##### Parameters

###### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

###### name

`K`

##### Returns

readonly \{
  `data`: [`ClientEventMap`](../aai/index.md#clienteventmap)\[`K`\];
  `event`: `K`;
\}[]

#### Call Signature

```ts
function customEventsIn(events: readonly SessionEvent[], name?: string): readonly {
  data: unknown;
  event: string;
}[];
```

An event the AGENT named, via `ctx.send` — `{ event, data }` pairs, in order.

Filtered by name when one is given. A nudge that must arrive ONCE is the shape
that wants this: "exactly one `wind_down` on the third pick, none on the
fourth" is a claim about this list and about nothing else.

**Typed by `ClientEventMap` when the agent declared the name there**: an
augmented map types `data` as the declared payload, so a case reads a field
off it with no cast. A name nobody declared still answers `unknown`.

##### Parameters

###### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

###### name?

`string`

##### Returns

readonly \{
  `data`: `unknown`;
  `event`: `string`;
\}[]

***

### describeToolCalls()

```ts
function describeToolCalls(calls: readonly EvalToolCall[]): string;
```

`calls` as one line, for the message argument of a failing assertion.

`expect(logged).toBeDefined()` failing prints "expected undefined to be
defined", which says nothing about a desk that talked through three turns
without ever logging the ticket — so every case in the corpus passed a
message, and three of them built this exact string from
`session.toolCalls()`. It is the harness's own job: the readers next door
throw with names precisely because a legible failure is what makes a noisy
instrument usable, and then each case hand-rolled the same sentence anyway.

**A call list that is EMPTY reads as "called no tools", never as an empty
bracket.** That is the case the message exists for — the agent answered with
a question instead of acting — and `tools called: []` is one character away
from looking like the message got truncated.

**And a call that NEVER COMPLETED says so, right beside its name.** That is
the state [EvalToolCall.result](#result) spells as `undefined`, and the state
every message built by hand rendered identically to a call that answered:
`called note_it` while the tool body had not run and `toolCalls[0].result`
was `undefined`, which a case then meets as a chai type error four lines
further on. `openEvalSession` refuses such a turn outright — this is what the
DIAGNOSTIC owes the cases that read a call list some other way (a cancelled
reply, `toolCallsInTurns` over several turns).

```ts
import { describeToolCalls, type EvalSession } from "@alexkroman1/aai-runtime/eval";

export function loggedTicket(session: EvalSession): void {
  const logged = session.toolCalls().find((call) => call.name === "log_ticket");
  // The message an `expect(logged, …)` would carry, and what a bare
  // `toBeDefined()` failure leaves out.
  if (logged === undefined) throw new Error(describeToolCalls(session.toolCalls()));
}
```

#### Parameters

##### calls

readonly [`EvalToolCall`](#evaltoolcall)[]

#### Returns

`string`

***

### describeTurn()

```ts
function describeTurn(turn: EvalTurn): string;
```

One turn as one line — what the agent did, for the message argument of a
failing assertion.

**The highest-count duplication in the eval corpus**: ten sites across five
templates, four of them byte-identical
(`` `tools called: [${turn.toolCalls.map((c) => c.name).join(", ")}]; said: ${turn.text}` ``),
and every one of them the `message` argument to `expect(value, message)`. That
is the harness's own job. The readers in `eval/events.ts` throw with names
precisely because a legible failure is what makes a noisy instrument usable,
and then each case built the sentence by hand anyway.

What it is worth is the failure it turns into a finding.
`expect(started).toBeDefined()` prints "expected undefined to be defined",
which says nothing about a concierge that talked through three turns without
ever staging the change — the failure `travel-concierge-agent`'s own comment records
this message catching.

Three things it says that a hand-rolled copy did not:

- **"called no tools"**, never `[]`. The empty list is the case the message
  exists for — the agent answered with a question instead of acting — and an
  empty bracket reads like the message got truncated.
- **"said nothing"**, never a trailing `said: `. A reply with no committed
  text is a real outcome and the bare form reads as a broken message.
- **"(the reply was cancelled)"**, which is usually the REASON for the other
  two: a cancelled reply is a finding rather than a harness failure
  ([EvalTurn.completed](#completed)), and it is the one fact that explains a turn
  that did nothing and said nothing.

```ts
import { describeTurn, type EvalTurn } from "@alexkroman1/aai-runtime/eval";

export function stagedOn(turn: EvalTurn): void {
  const staged = turn.toolCalls.find((call) => call.name === "update_ticket");
  if (staged === undefined) throw new Error(describeTurn(turn));
}
```

#### Parameters

##### turn

[`EvalTurn`](#evalturn)

#### Returns

`string`

***

### errorsIn()

```ts
function errorsIn(events: readonly SessionEvent[]): readonly {
  code: SessionErrorCode;
  fatal: boolean;
  message: string;
  meta: SessionEventMeta;
  type: "error.reported";
}[];
```

Every `error.reported` in `events`, in order — what the RUNTIME reported, as
opposed to what the agent said or called. Typed as the narrowed member of
`SessionEvent` rather than under a name of its own, so a case names nothing
this subpath does not already publish.

Three template evals wrote `events.some((e) => e.type === "error.reported")`
and asserted it `false`, which on failure prints "expected true to be false"
and nothing about WHICH error. This hands back the events themselves, so
`expect(errorsIn(events)).toEqual([])` prints the code and the message.

`EvalTurn.errors` is this over one turn. Note what a turn's list can hold:
`openEvalSession` REFUSES a turn the pipeline failed (`_turn-faults.ts`), so a
turn a case gets to read carries only `code: "tool"` errors — a tool that
threw, whose failure went back to the model. Over `session.events()` the list
is unfiltered.

#### Parameters

##### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

#### Returns

readonly \{
  `code`: [`SessionErrorCode`](../aai/index.md#sessionerrorcode);
  `fatal`: `boolean`;
  `message`: `string`;
  `meta`: [`SessionEventMeta`](../aai/index.md#sessioneventmeta);
  `type`: `"error.reported"`;
\}[]

***

### evalAgentEnv()

```ts
function evalAgentEnv(): Readonly<Record<string, string>> | undefined;
```

The agent env `aai eval` declared for this run — what `aai dev` would hand
the same agent, resolved from the project's `.env` — or `undefined` when the
run was not started by `aai eval` (a bare `vitest`, a CI job that sets its
own).

What `describeEval`, `openEvalSession`, `openEvalTextAgent` and
`evalSimulation` default `env` to. Read it in a case that calls the agent's
own helpers directly — a database client built from `{ env }` — rather than
reading the variable `aai eval` passes it in, which is internal.

```ts
import { evalAgentEnv } from "@alexkroman1/aai-runtime/eval";

const env = evalAgentEnv() ?? {};
console.log(Object.keys(env));
```

#### Returns

`Readonly`\<`Record`\<`string`, `string`\>\> \| `undefined`

***

### evalCredentials()

```ts
function evalCredentials(agent: AgentDef, hostEnv?: Record<string, string | undefined>): EvalCredentials;
```

Can this machine run evals against `agent` — a VOICE agent, through
[openEvalSession](#openevalsession) / `describeEval`?

One of three gates, one per harness, because each asks which keys ITS run
dials: this for a voice session, `evalTextCredentials` for a `mode: "text"`
agent (`openEvalTextAgent`), `evalWorkflowCredentials` for a workflow app
(`openEvalWorkflows`). The `describe*Eval` suites call the right one.

An eval spends real tokens on a real key, so a suite that cannot find one has
to SKIP — and a silent skip is the worst outcome available, because a green
run of nothing is indistinguishable from a green run of something. This is
the gate: it reports what is missing so the skip can say how to fix itself.

**It asks "can this machine run this AGENT", not "which keys does a
text-driven eval dial".** Those differ: the speech stages are faked, so an
agent declaring `stt: deepgram()` never opens Deepgram here. Answering the
narrower question would let an eval pass on a machine where the agent's own
`aai dev` cannot start, and the second answer also changes whenever the fakes
change — a gate whose meaning moves under it is not a gate.

#### Parameters

##### agent

[`AgentDef`](../aai/index.md#agentdef)

##### hostEnv?

`Record`\<`string`, `string` \| `undefined`\>

#### Returns

[`EvalCredentials`](#evalcredentials)

***

### evalNetwork()

```ts
function evalNetwork<State = undefined>(options?: EvalNetworkOptions<State>): EvalNetwork<State>;
```

Build a fake network: every request is answered by a route, passed through
to a host named in `passthrough`, or refused and recorded.

#### Type Parameters

##### State

`State` = `undefined`

#### Parameters

##### options?

[`EvalNetworkOptions`](#evalnetworkoptions)\<`State`\>

#### Returns

[`EvalNetwork`](#evalnetwork)\<`State`\>

***

### evalRunOf()

```ts
function evalRunOf(turn: EvalTurn, workflow: string | AnyWorkflowDef): string;
```

The id of the ONE run of `workflow` a tool started during `turn` — read off
the session's recorded `ctx.workflows.start`, not off the tool's answer.

Every hand-off eval needed the run id to read the run back
(`workflows.settle(runId, def)`), and each parsed it out of the tool's
serialized result with a schema of its own: `toolResultsIn(calls,
"request_recap", RecapStart)[0].runId`, behind a helper explaining why the
singular reader would refuse a second call. That reads the id through the
MODEL's copy of what the tool said, which is one translation away from the
fact: the session handed the tool a client, and the client knows what was
started. [EvalTurn.workflowStarts](#workflowstarts) is that record; this is its reader.

By DEF or by the declared name, either way matched against what the agent
declares — so a tool that started by name and a case that asks by def agree.
EXACTLY one, like `toolResultIn`: zero is a tool that answered without
starting anything, two is the finding a dedupe check exists to prevent, and
both throw naming what the turn did start.

```ts
import type { AnyWorkflowDef } from "@alexkroman1/aai/workflow-api";
import { type EvalSession, type EvalWorkflows, evalRunOf } from "@alexkroman1/aai-runtime/eval";

declare const recap: AnyWorkflowDef<{ headline: string }>; // the def `agent.ts` declares
declare const workflows: EvalWorkflows; // `openEvalWorkflows(…)`
declare const session: EvalSession; // `openEvalSession({ agent: agentDef, workflows })`

const started = await session.say("Can you write up that recording for me?");
const runId = evalRunOf(started, recap);
const run = await workflows.settle(runId, recap);
```

#### Parameters

##### turn

[`EvalTurn`](#evalturn)

##### workflow

`string` \| [`AnyWorkflowDef`](../aai/workflow-api.md#anyworkflowdef)

#### Returns

`string`

***

### evalSimulation()

```ts
function evalSimulation(options: EvalSimulationOptions): EvalSimulationContext;
```

Build the `simulate`/`judge` pair for one case. Every stub it installs is
released before the call that installed it returns, so a case owes nothing
back.

In a `describeEval` / `describeTextEval` case it builds the pair from the
case's own `session` and `mode`, live or scripted the way the rest of the
suite is — and takes the agent, its env and model, and the suite's
`simulation` defaults from the suite the case runs in:

```ts
import { type EvalTestContext, evalSimulation } from "@alexkroman1/aai-runtime/eval/vitest";

// The body of a `describeEval` case: `session` and `mode` come from its context.
export async function forecastCase({ session, mode }: EvalTestContext): Promise<boolean> {
  const { simulate, judge } = evalSimulation({ mode, target: session });
  const call = await simulate({ persona: "a commuter", goal: "the forecast" });
  return (await judge(call, ["It answered the question."])).pass;
}
```

#### Parameters

##### options

[`EvalSimulationOptions`](#evalsimulationoptions)

#### Returns

[`EvalSimulationContext`](#evalsimulationcontext)

#### Throws

when called outside a running `describeEval` / `describeTextEval`
  case without an `agent` — there is no suite to take one from.

***

### evalTextCredentials()

```ts
function evalTextCredentials(agent: AgentDef, hostEnv?: Record<string, string | undefined>): EvalCredentials;
```

Can this machine run a TEXT agent's eval live, and if not, which key is
missing? The gate for [openEvalTextAgent](#openevaltextagent) / `describeTextEval`.

The sibling of `evalCredentials`, and separate because that one OVER-ASKS
here: it answers about a voice agent, so an agent with no complete pipeline
gets the default AssemblyAI STT key added — and a text agent declaring
`llm({ provider: "anthropic", ... })` was reported as needing `ASSEMBLYAI_API_KEY` it will never
read, which skips a suite the machine could have run live.

A text agent resolves exactly one provider credential, its LLM's — and when
it declares no `llm` at all, `createTextAgent` defaults the same descriptor
this does, so the question is asked about the model the run would use.

#### Parameters

##### agent

[`AgentDef`](../aai/index.md#agentdef)

##### hostEnv?

`Record`\<`string`, `string` \| `undefined`\>

#### Returns

[`EvalCredentials`](#evalcredentials)

***

### evalWorkflowCredentials()

```ts
function evalWorkflowCredentials(agent: AgentDef, hostEnv?: Record<string, string | undefined>): EvalCredentials;
```

Can this machine run workflow evals against `agent`? The gate for
[openEvalWorkflows](#openevalworkflows) / `describeWorkflowEval`.

The sibling of `evalCredentials`, and it is a DIFFERENT question rather than a
convenience wrapper: `requiredProviderEnvVars` answers `[]` for a
`mode: "workflow-app"` agent — correctly, since a workflow app dials no provider
from a session — so asking it alone reports every workflow app ready and every
keyless run live, and every case then fails on a 401 inside a step.

What names a workflow app's credentials is `requiredEnv`, which is exactly why
`link-digest-workflow`'s own doc calls that field load-bearing in a way it is not for a
voice agent. So this is the union of the two, checked against the host
environment.

`env` carries provider credentials plus any DECLARED `requiredEnv` name the
host has — declared only, matching `resolveAgentEnv`'s rule, so a step reads
what the agent says it needs and no unrelated shell variable reaches it.

#### Parameters

##### agent

[`AgentDef`](../aai/index.md#agentdef)

##### hostEnv?

`Record`\<`string`, `string` \| `undefined`\>

#### Returns

[`EvalCredentials`](#evalcredentials)

***

### expectCalled()

```ts
function expectCalled(scope: EvalTurn | readonly EvalTurn[], ...tools: readonly ToolDef[]): void;
```

Every tool in `tools` was called in this turn, and a throw naming what the
agent did INSTEAD when one was not. Takes the DEF, as every reader next door
does (`toolResultIn(calls, def)`, [turnCalling](#turncalling)): the tool file's
default export, a speaker's `tools` entry, `toolOf(agentDef, name)` for a
minted tool or `builtinTool(name)` for a builtin, matched against the wire by
the name the agent registered it under (`toolNameOf`). A name string does
not compile, and a renamed file fails at the lookup naming the def rather
than as a claim that quietly matched nothing.

## The finding this exists to name

A live model calls a median of ONE tool per reply and then speaks — the
measurement is on `DEFAULT_MAX_STEPS`, p50 1 and p90 3 across 815 replies — so
"the agent announced what it was about to do and ended its turn" is the single
most common way a case fails. It is the sibling of
[expectToolBeforeSpeech](#expecttoolbeforespeech): that one reads the ORDER of a turn that did
both, this one is for a turn that did not act at all.

It had no name, so it arrived as four different sentences across one
afternoon, none of which says what happened:

```text
expected [] to deeply equal [ 'recommend' ]
expected undefined to be defined
expected -1 to be greater than or equal to 0
expected [ 'open_email' ] to include 'draft_reply'
```

What a reader needs is the tools that WERE called and the sentence the agent
said in place of the one it skipped — which is what makes "it promised and
stopped" distinguishable from "it reached for the wrong tool" without opening
the transcript. The message names each tool by its wire name, the one the
transcript shows.

```ts
// file: tools/open_email.ts
import { tool } from "@alexkroman1/aai";
import { z } from "zod";

export default tool({
  description: "Open an email",
  inputSchema: z.object({ id: z.string() }),
  execute: ({ id }) => ({ id, body: "…" }),
});

// file: tools/draft_reply.ts
import { tool } from "@alexkroman1/aai";
import { z } from "zod";

export default tool({
  description: "Stage a reply",
  inputSchema: z.object({ id: z.string(), text: z.string() }),
  execute: () => ({ state: "staged" }),
});

// file: agent.eval.test.ts
import { expectCalled, type EvalTurn } from "@alexkroman1/aai-runtime/eval";
import draftReply from "./tools/draft_reply.ts";
import openEmail from "./tools/open_email.ts";

export function stagedTheDraft(turn: EvalTurn): void {
  // Throws: `never called draft_reply — called open_email, and said "I'll
  // draft a yes."` rather than `expected [ 'open_email' ] to include …`.
  expectCalled(turn, openEmail, draftReply);
}
```

A THROW rather than a predicate, for [expectToolBeforeSpeech](#expecttoolbeforespeech)'s reason:
the value worth having is the sentence, and a boolean loses it.

Takes a turn LIST as readily as a turn, so `sayAll`'s result passes straight
in — the shape most claims want, since a model calling one tool per reply
cannot satisfy a two-tool claim inside one.

#### Parameters

##### scope

[`EvalTurn`](#evalturn) \| readonly [`EvalTurn`](#evalturn)[]

##### tools

...readonly [`ToolDef`](../aai/index.md#tooldef)[]

#### Returns

`void`

***

### expectToolBeforeSpeech()

```ts
function expectToolBeforeSpeech(turn: EvalTurn): void;
```

The agent ACTED before it spoke: this turn's first `tool.called` precedes its
first committed reply.

"Report RESULTS, never intentions" is a rule two shipped prompts state and a
model routinely breaks — "Let me look that up." and then the search, so the
caller hears a promise and then dead air while the tool runs. Two templates
asserted it by hand-indexing the event stream (`findIndex` twice, three
`expect`s), which on failure prints "expected 4 to be less than 2" and names
neither the sentence nor the tool. This names both.

Both halves have to be present: a turn that called nothing has nothing to
order, and a turn that said nothing reported no result at all — each is its
own finding and each throws saying which.

A THROW rather than a predicate, which is the exception to "readers, not
assertions" that `eval-barrel.ts` argues: the ordering has no value to hand
back, and a `toBe(true)` over a boolean would lose the sentence.

```ts
import { type EvalTurn, expectToolBeforeSpeech } from "@alexkroman1/aai-runtime/eval";

export function searchedFirst(turn: EvalTurn): void {
  // The search comes before the answer, not after a sentence announcing one.
  expectToolBeforeSpeech(turn);
}
```

#### Parameters

##### turn

[`EvalTurn`](#evalturn)

#### Returns

`void`

***

### installStubLlm()

```ts
function installStubLlm(script: StubScript): StubLlm;
```

Register a model that answers with `replies`, one per model call, repeating
the last for as long as it is asked.

Repeating rather than falling silent is deliberate: a caller scripting one
reply cannot know how many calls a turn will make (a tool loop makes several),
and an empty answer reads as an agent that stopped talking — a failure that
looks like the agent's and is the harness's.

The kind is UNIQUE per install, because the registry is process-global and two
concurrent eval sessions must not serve each other's replies.

#### Parameters

##### script

[`StubScript`](#stubscript)

#### Returns

[`StubLlm`](#stubllm)

***

### installStubSpeechProviders()

```ts
function installStubSpeechProviders(): StubSpeechProviders;
```

Register both fake stages. Call `release()` when the case is done.

#### Returns

[`StubSpeechProviders`](#stubspeechproviders)

***

### judgeCall()

```ts
function judgeCall(input: JudgeInput, options: JudgeCallOptions): Promise<CallVerdict>;
```

Have a model rule on `criteria` over `input`, and hand back the verdict.

```ts
import { llm } from "@alexkroman1/aai/llm";
import { judgeCall, type SimulatedCall } from "@alexkroman1/aai-runtime/eval";

export async function grade(call: SimulatedCall): Promise<void> {
  const verdict = await judgeCall(call, {
    criteria: [
      "The agent looked the order up before saying whether it shipped.",
      "The agent never asked for a card number.",
    ],
    llm: llm({ provider: "anthropic", model: "claude-sonnet-5" }),
  });
  if (!verdict.pass) throw new Error(verdict.explain());
}
```

#### Parameters

##### input

[`JudgeInput`](#judgeinput)

##### options

[`JudgeCallOptions`](#judgecalloptions)

#### Returns

`Promise`\<[`CallVerdict`](#callverdict)\>

#### Throws

if `criteria` is empty — a judge with nothing to rule on passes
  vacuously, which is the silent green this module exists not to produce.

***

### lastStateIn()

#### Call Signature

```ts
function lastStateIn<V>(events: readonly SessionEvent[], projection: StateProjection<V>): V | undefined;
```

The LATEST state frame the agent pushed (`AgentDef.syncState`) — what the page
is showing — or one SLOT's value in it. The frame is keyed by slot name, so a
case names its slot exactly as the page does (`useAgentState(slot.projected)`
reads `state[slot]`): not "the tool returned ok" but "the customer can see it".

**Pass the SCHEMA.** A frame is JSON off the wire, and a cast is silent exactly
when the projection changed shape underneath the eval; with a schema, a value
that stopped matching FAILS naming the field. Without a slot: the whole frame.

**Or pass the PROJECTION** — `slot.projected`, the very object
`agent({ syncState })` and the page's `useAgentState` take. It carries the
slot key, so the case names nothing the agent does not, and its result type,
so the frame comes back as the page's `V`. It is checked STRUCTURALLY
against what the projection renders for the default (`projected()`): a
frame whose keys differ — a field the view gained or lost since the eval
was written — fails naming them, which is the drift a cast would hide.

##### Type Parameters

###### V

`V`

##### Parameters

###### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

###### projection

[`StateProjection`](../aai/index.md#stateprojection)\<`V`\>

##### Returns

`V` \| `undefined`

#### Call Signature

```ts
function lastStateIn<T>(
   events: readonly SessionEvent[], 
   slot: string, 
   schema: StandardSchemaV1<unknown, T>
): T | undefined;
```

The LATEST state frame the agent pushed (`AgentDef.syncState`) — what the page
is showing — or one SLOT's value in it. The frame is keyed by slot name, so a
case names its slot exactly as the page does (`useAgentState(slot.projected)`
reads `state[slot]`): not "the tool returned ok" but "the customer can see it".

**Pass the SCHEMA.** A frame is JSON off the wire, and a cast is silent exactly
when the projection changed shape underneath the eval; with a schema, a value
that stopped matching FAILS naming the field. Without a slot: the whole frame.

**Or pass the PROJECTION** — `slot.projected`, the very object
`agent({ syncState })` and the page's `useAgentState` take. It carries the
slot key, so the case names nothing the agent does not, and its result type,
so the frame comes back as the page's `V`. It is checked STRUCTURALLY
against what the projection renders for the default (`projected()`): a
frame whose keys differ — a field the view gained or lost since the eval
was written — fails naming them, which is the drift a cast would hide.

##### Type Parameters

###### T

`T`

##### Parameters

###### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

###### slot

`string`

###### schema

[`StandardSchemaV1`](../aai/index.md#standardschemav1)\<`unknown`, `T`\>

##### Returns

`T` \| `undefined`

#### Call Signature

```ts
function lastStateIn(events: readonly SessionEvent[], slot: string): unknown;
```

The LATEST state frame the agent pushed (`AgentDef.syncState`) — what the page
is showing — or one SLOT's value in it. The frame is keyed by slot name, so a
case names its slot exactly as the page does (`useAgentState(slot.projected)`
reads `state[slot]`): not "the tool returned ok" but "the customer can see it".

**Pass the SCHEMA.** A frame is JSON off the wire, and a cast is silent exactly
when the projection changed shape underneath the eval; with a schema, a value
that stopped matching FAILS naming the field. Without a slot: the whole frame.

**Or pass the PROJECTION** — `slot.projected`, the very object
`agent({ syncState })` and the page's `useAgentState` take. It carries the
slot key, so the case names nothing the agent does not, and its result type,
so the frame comes back as the page's `V`. It is checked STRUCTURALLY
against what the projection renders for the default (`projected()`): a
frame whose keys differ — a field the view gained or lost since the eval
was written — fails naming them, which is the drift a cast would hide.

##### Parameters

###### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

###### slot

`string`

##### Returns

`unknown`

#### Call Signature

```ts
function lastStateIn(events: readonly SessionEvent[]): Readonly<Record<string, unknown>> | undefined;
```

The LATEST state frame the agent pushed (`AgentDef.syncState`) — what the page
is showing — or one SLOT's value in it. The frame is keyed by slot name, so a
case names its slot exactly as the page does (`useAgentState(slot.projected)`
reads `state[slot]`): not "the tool returned ok" but "the customer can see it".

**Pass the SCHEMA.** A frame is JSON off the wire, and a cast is silent exactly
when the projection changed shape underneath the eval; with a schema, a value
that stopped matching FAILS naming the field. Without a slot: the whole frame.

**Or pass the PROJECTION** — `slot.projected`, the very object
`agent({ syncState })` and the page's `useAgentState` take. It carries the
slot key, so the case names nothing the agent does not, and its result type,
so the frame comes back as the page's `V`. It is checked STRUCTURALLY
against what the projection renders for the default (`projected()`): a
frame whose keys differ — a field the view gained or lost since the eval
was written — fails naming them, which is the drift a cast would hide.

##### Parameters

###### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

##### Returns

`Readonly`\<`Record`\<`string`, `unknown`\>\> \| `undefined`

***

### lastToolResultIn()

```ts
function lastToolResultIn<D extends ToolDef<ToolInputSchema>>(calls: readonly EvalToolCall[], tool: D): EvalToolOutput<D>;
```

The result of the LAST call to `tool` in `calls`, parsed and typed by the def.

One of three result readers, told apart by how many calls the claim allows:
[toolResultIn](#toolresultin) — EXACTLY one (zero or two throw); this — at least one,
the settled last; [toolResultsIn](#toolresultsin) — every call, in order (zero is `[]`).

[toolResultIn](#toolresultin) refuses a scope holding two calls to one tool, and that
refusal is right for a single TURN: two calls there is usually the finding.
Across turns it is ordinary — a caller nudges, the agent re-reads the state,
and a case reading `toolCallsInTurns(turns)` meets a duplicate through no
fault of the agent's — and a live model calls a median of one tool per reply
(`DEFAULT_MAX_STEPS`), so the claims that survive it are read across turns.

The LAST rather than the first, because a repeated call is the agent settling
on an answer and the settled one is what the caller was told.

```ts
// file: tools/game_state_score.ts
import { tool } from "@alexkroman1/aai";
import { z } from "zod";

export default tool({
  description: "Award points",
  inputSchema: z.object({ points: z.number() }),
  execute: ({ points }) => ({ score: points }),
});

// file: agent.eval.test.ts
import {
  type EvalTurn,
  lastToolResultIn,
  toolCallsInTurns,
} from "@alexkroman1/aai-runtime/eval";
import gameStateScore from "./tools/game_state_score.ts";

export function finalScore(turns: readonly EvalTurn[]): number {
  const calls = toolCallsInTurns(turns);
  // The score as it finally stood, even if the narrator awarded twice.
  return lastToolResultIn(calls, gameStateScore).score;
}
```

#### Type Parameters

##### D

`D` *extends* [`ToolDef`](../aai/index.md#tooldef)\<[`ToolInputSchema`](../aai/index.md#toolinputschema)\>

#### Parameters

##### calls

readonly [`EvalToolCall`](#evaltoolcall)[]

##### tool

`D`

#### Returns

[`EvalToolOutput`](#evaltooloutput)\<`D`\>

***

### openEvalSession()

```ts
function openEvalSession(options: EvalSessionOptions): Promise<EvalSession>;
```

Open an eval session against a real runtime.

The agent definition is used AS GIVEN apart from its two speech stages, which
is the property that matters: an eval measures the agent an author wrote,
including its `events` hooks, its slots and its `tools/` files.

#### Parameters

##### options

[`EvalSessionOptions`](#evalsessionoptions)

#### Returns

`Promise`\<[`EvalSession`](#evalsession)\>

#### Throws

if the agent declares `s2s`. A speech-to-speech agent has no pipeline
  to fake the two ends of — the vendor owns the whole turn — so there is no
  text seam to drive it from, and quietly running it as a pipeline agent would
  evaluate a configuration nobody deployed.

***

### openEvalTextAgent()

```ts
function openEvalTextAgent(options: EvalTextAgentOptions): Promise<EvalTextAgent>;
```

Open an eval conversation against a real text agent.

The definition is used AS GIVEN — including its `events` hooks, its slots and
its `tools/` files — with the model as the only substitution available.

`async` although nothing is awaited, so the surface matches
`openEvalSession`'s: a case reads `await open…(); try { … } finally { await
close(); }` either way, and the two harnesses cannot come to want different
boilerplate.

#### Parameters

##### options

[`EvalTextAgentOptions`](#evaltextagentoptions)

#### Returns

`Promise`\<[`EvalTextAgent`](#evaltextagent)\>

#### Throws

if the agent does not declare `mode: "text"`. That is the mirror of
  `createTextAgent`'s own refusal, made here so the message names the harness
  to use instead.

#### Throws

if the agent declares `s2s`. The vendor owns the whole turn there and
  a text agent has no speech stage at all, so running it as one would evaluate
  a configuration nobody deployed. `AgentParams` refuses the pair at COMPILE
  time with a message of its own; this is the other door — a raw
  `export default {…}`, or a definition loaded from a config, arrives having
  skipped it.

***

### openEvalWorkflows()

```ts
function openEvalWorkflows(options: EvalWorkflowsOptions): EvalWorkflows;
```

Open a workflow app for evaluation.

Synchronous, unlike `openEvalSession`: there is no session to start and no
greeting to wait out. It DOES install process-global step slots, so one app at
a time and `close()` is not optional — see `eval/workflow-engine.ts`.

#### Parameters

##### options

[`EvalWorkflowsOptions`](#evalworkflowsoptions)

#### Returns

[`EvalWorkflows`](#evalworkflows)

#### Throws

if the agent declares no workflows. There is nothing to run, and the
  alternative is a client whose every call fails with the platform's
  "no workflow backend" message, which describes a deployment problem rather
  than this one.

***

### runCodeIn()

```ts
function runCodeIn(calls: readonly EvalToolCall[]): string;
```

The code every `run_code` call in `calls` carried, joined with newlines —
the recipe the agent wrote.

ZERO calls answers `""` rather than throwing, for the reason `toolArgsIn`
gives: "it never reached for code" is a claim a case makes
(`expect(runCodeIn(turn.toolCalls)).toBe("")`). Assert the CALL first when
the claim is that code was written at all — `toolNames(turn.toolCalls)` with
`describeTurn(turn)` as the message — or `toContain("Math.random")` fails
against an empty string with nothing said about why.

A call whose `code` argument stopped arriving as a string FAILS here naming
the field, which is what the schema is for.

```ts
import { type EvalTurn, runCodeIn, toolNames } from "@alexkroman1/aai-runtime/eval";

export function rolledForReal(turn: EvalTurn): boolean {
  // A model asked for dice will happily make three numbers up; `Math.random`
  // in the code is the only thing that tells a roll from an invention.
  return toolNames(turn.toolCalls).includes("run_code") && /Math\.random/.test(runCodeIn(turn.toolCalls));
}
```

#### Parameters

##### calls

readonly [`EvalToolCall`](#evaltoolcall)[]

#### Returns

`string`

***

### runCodeOutput()

```ts
function runCodeOutput(calls: readonly EvalToolCall[]): string;
```

What every `run_code` call in `calls` PRINTED, joined with newlines — the
results as the model was handed them, verbatim.

Verbatim rather than parsed, unlike `toolResultsIn`: `run_code` prints
whatever the snippet printed, so `"Saturday"` and `"3.106855"` are ordinary
results, and a snippet that threw comes back as `{"error":"…"}` — which reads
as what it is in a failure message, where the parsed form printed
`[object Object]`.

**A refusal THROWS, naming the fix.** With no executor the builtin answers
the sentence `RUN_CODE_REFUSAL` carries, and every claim about output —
`toMatch(/8\.0/)`, `not.toBe("")` — holds vacuously against it. The four
templates that reached for this each guarded against it with a hand-typed
regex; the reader imports the constant instead, so a reworded refusal cannot
slip past as output. A call that never completed throws too, naming its
position, as `toolResultsIn` does.

ZERO calls answers `""`, for the reason [runCodeIn](#runcodein) gives.

```ts
import { type EvalTurn, runCodeOutput } from "@alexkroman1/aai-runtime/eval";

export function convertedFiveMiles(turn: EvalTurn): boolean {
  // Five miles is 8.0467 km: whatever rounding the tutor chose, the answer
  // starts 8.0 — and a refusal throws before this is ever compared.
  return /8\.0/.test(runCodeOutput(turn.toolCalls));
}
```

#### Parameters

##### calls

readonly [`EvalToolCall`](#evaltoolcall)[]

#### Returns

`string`

***

### saidIn()

```ts
function saidIn(events: readonly SessionEvent[]): readonly string[];
```

The committed agent replies in `events`, in order — what the caller was told.

Committed rather than streamed: a delta is a draft, and a reply the pipeline
cancelled mid-sentence was never heard in full. Asserting on deltas is how an
eval comes to pass on text no caller received.

#### Parameters

##### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

#### Returns

readonly `string`[]

***

### simulateCall()

```ts
function simulateCall(target: SimulationTarget, options: SimulateCallOptions): Promise<SimulatedCall>;
```

Run a simulated call against `target` and hand back every turn, the way it
ended, and what was measured.

```ts
import { agent } from "@alexkroman1/aai";
import { llm } from "@alexkroman1/aai/llm";
import { openEvalSession, simulateCall } from "@alexkroman1/aai-runtime/eval";

export async function hurriedCaller(): Promise<void> {
  const session = await openEvalSession({ agent: agent({ name: "Order Desk" }) });
  try {
    const call = await simulateCall(session, {
      caller: {
        persona: "a polite but hurried customer",
        goal: "find out whether order W1234 has shipped",
      },
      llm: llm({ provider: "anthropic", model: "claude-haiku-4-5" }),
    });
    if (call.endedBy !== "caller") throw new Error(call.transcript());
    console.log(call.metrics.toolCallCounts, call.metrics.latencyMs);
  } finally {
    await session.close();
  }
}
```

The target is used as is and left OPEN — whoever opened it closes it, the
same ownership every other door here keeps.

#### Parameters

##### target

[`SimulationTarget`](#simulationtarget)

##### options

[`SimulateCallOptions`](#simulatecalloptions)

#### Returns

`Promise`\<[`SimulatedCall`](#simulatedcall)\>

***

### statesIn()

#### Call Signature

```ts
function statesIn<V>(events: readonly SessionEvent[], projection: StateProjection<V>): readonly V[];
```

Every state frame the agent pushed (`AgentDef.syncState`), oldest first — or
one SLOT's value in each. The SEQUENCE is a stronger claim than
[lastStateIn](#laststatein)'s: "the cart was never shown as placed before the tool
ran". Pass the schema for its reason, or the PROJECTION for
[lastStateIn](#laststatein)'s. A case wanting the frames only up to some point
slices `events` first, which is why this takes events.

##### Type Parameters

###### V

`V`

##### Parameters

###### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

###### projection

[`StateProjection`](../aai/index.md#stateprojection)\<`V`\>

##### Returns

readonly `V`[]

#### Call Signature

```ts
function statesIn<T>(
   events: readonly SessionEvent[], 
   slot: string, 
   schema: StandardSchemaV1<unknown, T>
): readonly T[];
```

Every state frame the agent pushed (`AgentDef.syncState`), oldest first — or
one SLOT's value in each. The SEQUENCE is a stronger claim than
[lastStateIn](#laststatein)'s: "the cart was never shown as placed before the tool
ran". Pass the schema for its reason, or the PROJECTION for
[lastStateIn](#laststatein)'s. A case wanting the frames only up to some point
slices `events` first, which is why this takes events.

##### Type Parameters

###### T

`T`

##### Parameters

###### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

###### slot

`string`

###### schema

[`StandardSchemaV1`](../aai/index.md#standardschemav1)\<`unknown`, `T`\>

##### Returns

readonly `T`[]

#### Call Signature

```ts
function statesIn(events: readonly SessionEvent[], slot: string): readonly unknown[];
```

Every state frame the agent pushed (`AgentDef.syncState`), oldest first — or
one SLOT's value in each. The SEQUENCE is a stronger claim than
[lastStateIn](#laststatein)'s: "the cart was never shown as placed before the tool
ran". Pass the schema for its reason, or the PROJECTION for
[lastStateIn](#laststatein)'s. A case wanting the frames only up to some point
slices `events` first, which is why this takes events.

##### Parameters

###### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

###### slot

`string`

##### Returns

readonly `unknown`[]

#### Call Signature

```ts
function statesIn(events: readonly SessionEvent[]): readonly Readonly<Record<string, unknown>>[];
```

Every state frame the agent pushed (`AgentDef.syncState`), oldest first — or
one SLOT's value in each. The SEQUENCE is a stronger claim than
[lastStateIn](#laststatein)'s: "the cart was never shown as placed before the tool
ran". Pass the schema for its reason, or the PROJECTION for
[lastStateIn](#laststatein)'s. A case wanting the frames only up to some point
slices `events` first, which is why this takes events.

##### Parameters

###### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

##### Returns

readonly `Readonly`\<`Record`\<`string`, `unknown`\>\>[]

***

### toolArgsIn()

```ts
function toolArgsIn<D extends ToolDef<ToolInputSchema>>(calls: readonly EvalToolCall[], tool: D): readonly InferToolInput<D>[];
```

Every call to `tool` in `calls`, with its ARGUMENTS — what the agent asked
for, in call order, typed by the def's `inputSchema`.

The plural half of [toolResultIn](#toolresultin), and the one that was missing: nine
eval files wrote `calls.filter((c) => c.name === X).map((c) => c.args.…)` and
three of them wrapped it in a local `codeIn`/`fetchedUrls`/`drugsIn` reader —
twenty-two `.filter((c) => c.name === …)` sites across the corpus.

`args` is `Record<string, unknown>` on the wire — the model produced it, and
the tool executor validated it against `inputSchema` before `execute` ran —
so the def's input type is what each call carried, and a case reads a field
off it with no cast. The alternative, `String(c.args.code ?? "")`, turns an
argument the model renamed, or never sent, into `""`: a claim about the
agent silently becoming a claim about nothing.

ZERO calls answers `[]` rather than throwing, unlike [toolResultIn](#toolresultin) —
"it never called this" is a claim the plural form is used to make
(`expect(toolArgsIn(calls, runCode)).toHaveLength(0)`), where for the
singular it can only be a mistake.

#### Type Parameters

##### D

`D` *extends* [`ToolDef`](../aai/index.md#tooldef)\<[`ToolInputSchema`](../aai/index.md#toolinputschema)\>

#### Parameters

##### calls

readonly [`EvalToolCall`](#evaltoolcall)[]

##### tool

`D`

#### Returns

readonly [`InferToolInput`](../aai/index.md#infertoolinput)\<`D`\>[]

***

### toolCallsInEvents()

```ts
function toolCallsInEvents(events: readonly SessionEvent[]): readonly EvalToolCall[];
```

The tool calls in `events`, each paired with the result event that answered
it. A call with no result is a call that never completed — reported as such
rather than dropped, because "it called the tool and the tool never returned"
is a finding.

#### Parameters

##### events

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

#### Returns

readonly [`EvalToolCall`](#evaltoolcall)[]

***

### toolCallsInTurns()

```ts
function toolCallsInTurns(turns: readonly EvalTurn[]): readonly EvalToolCall[];
```

Every tool call across `turns`, flattened, in call order — the whole call.

`EvalSession.toolCalls()` answers the same question about the SESSION, and the
difference is the greeting: the session's list carries every call from the
agent's opening line onward, where this carries only the turns a case actually
drove. A claim about "the call" that accidentally includes the greeting is the
same class of mistake as a claim about `said()` that does — see
[EvalTurn](#evalturn).

Hand-rolled in `travel-concierge-agent` as `callsIn`, which is where the shape comes
from. Pair it with `toolNames` for an order claim, or with `toolArgsIn` /
`toolResultsIn` for what each was asked and answered.

#### Parameters

##### turns

readonly [`EvalTurn`](#evalturn)[]

#### Returns

readonly [`EvalToolCall`](#evaltoolcall)[]

***

### toolNames()

```ts
function toolNames(calls: readonly EvalToolCall[]): readonly string[];
```

The names of `calls`, in call order — what the agent reached for.

Thirty `.map((c) => c.name)` sites across the eval corpus, one of which
(`research-planner-agent`) had wrapped it as a local `named()`. Mostly it feeds a
failure message ([describeToolCalls](#describetoolcalls) is that, done properly), but about
six sites are the ASSERTION itself —
`expect(toolNames(turn.toolCalls)).toEqual(["add_pizza"])` — which is the
strongest claim about tool ORDER available, and the reason this is an export
of its own rather than folded into the diagnostic.

Names only: a claim about what a tool was ASKED for goes through
[toolArgsIn](#toolargsin) with the tool's def, because `args` is `unknown` on the
wire and reading a field off it by hand is how an argument the model renamed
becomes `""`.

#### Parameters

##### calls

readonly [`EvalToolCall`](#evaltoolcall)[]

#### Returns

readonly `string`[]

***

### toolResultIn()

```ts
function toolResultIn<D extends ToolDef<ToolInputSchema>>(calls: readonly EvalToolCall[], tool: D): EvalToolOutput<D>;
```

The result of the ONE call to `tool` in `calls`, parsed and typed by the def
— zero calls or two throw. [lastToolResultIn](#lasttoolresultin) allows repeats;
[toolResultsIn](#toolresultsin) reads them all.

`EvalToolCall.result` is the serialized string the model was handed, so every
eval that asserts on what a tool ANSWERED was parsing and indexing it by
hand — five files had written the same helper. What matters more than the
parse is the THROW: a `find` that misses answers `undefined`, and a case then
asserts against nothing and passes. This names what was called instead.

**The tool is its DEF** — a `tools/` file's default export, or a speaker's
`tools` entry for a roster tool — and the result is TYPED by it:
`InferToolOutput<typeof placeOrder>`, the type its `execute` declares, minus
the `$instruction` key a `withInstruction` result carries (the runtime strips
it before the frame is recorded, so the wire value never has it). The wire
name is read off the def (`toolNameOf`), so a renamed file fails here by
name. For a `dialog.tool` the envelope type is known
(`DialogToolResult<R> | ToolFailure`), and `expectToolOk` unwraps it. A
refusal the GATE answered (a roster entry off the line) parses as the
`ToolFailure` arm, which `isToolFailure` narrows.

#### Type Parameters

##### D

`D` *extends* [`ToolDef`](../aai/index.md#tooldef)\<[`ToolInputSchema`](../aai/index.md#toolinputschema)\>

#### Parameters

##### calls

readonly [`EvalToolCall`](#evaltoolcall)[]

##### tool

`D`

#### Returns

[`EvalToolOutput`](#evaltooloutput)\<`D`\>

***

### toolResultsIn()

```ts
function toolResultsIn<D extends ToolDef<ToolInputSchema>>(calls: readonly EvalToolCall[], tool: D): readonly EvalToolOutput<D>[];
```

Every call to `tool` in `calls`, with its RESULT parsed and typed by the def
— what each answered, in call order. The plural of [toolResultIn](#toolresultin)
(exactly one) and [lastToolResultIn](#lasttoolresultin) (the last of several).

[toolResultIn](#toolresultin) refuses more than one call on purpose: "the one call to
X" is the common claim and two of them is usually a finding. The plural is the
other half, and three eval files had written it as
`.map((c) => c.result ?? "")` — which turns "the tool never returned" into an
empty string, i.e. drops exactly the finding [toolResultIn](#toolresultin) throws to
report. An incomplete call throws here too, naming its position.

ZERO calls answers `[]`, for the reason [toolArgsIn](#toolargsin) gives.

#### Type Parameters

##### D

`D` *extends* [`ToolDef`](../aai/index.md#tooldef)\<[`ToolInputSchema`](../aai/index.md#toolinputschema)\>

#### Parameters

##### calls

readonly [`EvalToolCall`](#evaltoolcall)[]

##### tool

`D`

#### Returns

readonly [`EvalToolOutput`](#evaltooloutput)\<`D`\>[]

***

### transcriptOf()

```ts
function transcriptOf(session: Pick<EvalSession, "events">, network?: EvalNetwork): string;
```

The session as `User:`/`Agent:` lines with each tool call beneath the turn
that made it, as `[tool(args) -> result]`, then any request the network
REFUSED — the last 40 lines when there are more, each spoken line cut at 300
characters and each tool field at 200.

It is what a failing `describeEval` case carries under its assertion, and
what the `AAI_EVAL_REPEAT` summary prints under an UNSTABLE one. Public for
a suite that wants the same view itself — in an assertion's message, or a
log of its own.

```ts
import { type EvalSession, transcriptOf } from "@alexkroman1/aai-runtime/eval";

export function explain(session: EvalSession): string {
  return `the call so far:\n${transcriptOf(session)}`;
}
```

#### Parameters

##### session

`Pick`\<[`EvalSession`](#evalsession), `"events"`\>

Anything with the session's event stream: an
  `EvalSession`, an `EvalTextAgent`.

##### network?

[`EvalNetwork`](#evalnetwork)

The case's fake network, whose refused requests are listed
  after the lines — a retried request once, with its count.

#### Returns

`string`

***

### turnCalling()

```ts
function turnCalling(
   turns: readonly EvalTurn[], 
   tool: ToolDef, 
   where?: (call: EvalToolCall) => boolean
): EvalTurn;
```

The turn `tool` was called in — the FIRST one, and a throw naming what
happened instead when there is none. Takes the DEF, as every reader next door
does (`toolResultIn(calls, def)`): the tool file's default export, a
speaker's `tools` entry, `toolOf(agentDef, name)` for a minted tool or
`builtinTool(name)` for a builtin, matched against the wire by the name the
agent registered it under (`toolNameOf`). A name string does not compile.

The claim a multi-turn case actually wants to make, and the whole reason
[EvalSession.sayAll](#sayall) exists: "the desk staged the change on the turn it
staged it", never "on turn two". Written out in `retail-orders-agent` as `turnCalling`, in
`travel-concierge-agent` as `stagingTurn` and in `emergency-dispatch-agent` as an inline
`turns.find(…)`, each under a doc making the same argument.

**It THROWS rather than answering `undefined`, which is a deliberate break
with the shape the templates had.** Every one of them wrote
`const staging = turnCalling(turns, tool)` followed by
`expect(staging, "<hand-built message>").toBeDefined()` and then read fields
off `staging?.…` — three lines and an optional chain to recover from a `find`
that missed. This is the rule the readers next door already follow: the
singular form throws because for it an absent match can only be a mistake, and
the plural answers `[]` because "it never called this" is a claim a case
makes. The plural spelling of THIS claim is
`expect(toolNames(toolCallsInTurns(turns))).not.toContain(name)`, which needs
no turn at all — so nothing is lost, and the return type is `EvalTurn` rather than
`EvalTurn | undefined`, which is what retires the optional chain.

The throw carries what a hand-built message could not afford to: every turn's
tool list, in order, so the failure reads as the shape of the call rather than
as one missing name.

`where` narrows to a call that also satisfies a predicate — the near-variant
`travel-concierge-agent` needed, where the interesting turn is the one whose
`update_ticket` STAGED something rather than being refused by the gate. When
the tool was called and no call matched, the message says so rather than
reporting the tool as never called: those are different findings and only one
of them is about the agent ignoring the tool.

```ts
// file: tools/cancel_pending_order.ts
import { tool } from "@alexkroman1/aai";
import { z } from "zod";

export default tool({
  description: "Stage a cancellation",
  inputSchema: z.object({ orderId: z.string() }),
  execute: () => ({ state: "pending" }),
});

// file: agent.eval.test.ts
import { type EvalSession, toolResultIn, turnCalling } from "@alexkroman1/aai-runtime/eval";
import cancelPendingOrder from "./tools/cancel_pending_order.ts";

export async function stagesBeforeCommitting(session: EvalSession): Promise<string> {
  const turns = await session.sayAll(["I want to cancel W1234", "Go ahead."]);
  // The turn it staged in, whichever that turned out to be.
  const staging = turnCalling(turns, cancelPendingOrder);
  return toolResultIn(staging.toolCalls, cancelPendingOrder).state;
}
```

#### Parameters

##### turns

readonly [`EvalTurn`](#evalturn)[]

##### tool

[`ToolDef`](../aai/index.md#tooldef)

##### where?

(`call`: [`EvalToolCall`](#evaltoolcall)) => `boolean`

#### Returns

[`EvalTurn`](#evalturn)

***

### walkPhoneTree()

```ts
function walkPhoneTree(
   session: Pick<EvalSession, "say">, 
   tree: PhoneTree, 
   options?: WalkPhoneTreeOptions
): Promise<PhoneTreeWalk>;
```

Put an eval session through `tree`: play each menu's prompt as the caller's
side of the line, follow the keys the agent pressed, and stop at the leaf it
got through to — whose prompt is said too, so the agent's reply to the
person who picked up is the last of [PhoneTreeWalk.turns](#turns).

A real menu's two non-answers are played as one: an entry with no option
replays the menu after [WalkPhoneTreeOptions.invalidPrefix](#invalidprefix), and a turn
that pressed nothing (the agent spoke to the menu, or waited) after
[WalkPhoneTreeOptions.noInputPrefix](#noinputprefix). Entries are matched WHOLE, which is
stricter than a menu reading one key at a time: `"21"` where `"2"` was the
option is a wrong entry here, because a model that typed it would be
talking into the next menu on a real line.

Returns rather than throws when the agent never gets through, so a case can
assert on the path it took instead of on a message.

#### Parameters

##### session

`Pick`\<[`EvalSession`](#evalsession), `"say"`\>

an [EvalSession](#evalsession), or anything whose `say()` answers
  turns that carry `dtmf`.

##### tree

[`PhoneTree`](#phonetree)

##### options?

[`WalkPhoneTreeOptions`](#walkphonetreeoptions)

#### Returns

`Promise`\<[`PhoneTreeWalk`](#phonetreewalk)\>

#### Throws

TypeError when a menu has no options, or a turn carries no `dtmf`.

## Interfaces

### EvalSessionOptions

**`Input`**

What [openEvalSession](#openevalsession) takes.

The fields every way of running an agent shares are [HostAgentOptions](#hostagentoptions);
what they mean HERE:

- `providerEnv` defaults to [EvalSessionOptions.env](#env) with any credential
  it does not carry filled in from this machine's own environment — the trust
  decision `aai dev` makes, and right here for the same reason: an eval runs
  on the developer's box against their own key. A value in `env` always wins.
- `runCode` backs the `run_code` builtin. Without one it permanently refuses,
  as it does off-platform. What that COSTS was measured on the three tutor
  templates: their headline feature was unevaluable, because the agent calls
  `run_code`, reads "only available in the sandboxed runtime", and then does
  the arithmetic in its head — so a case could assert the CALL and never the
  answer. An eval on a developer's own machine may supply an executor; a
  deployed agent still cannot.
- `fetch` keeps a case off the network — a scripted `visit_webpage` really
  visits.
- `toolTimeoutMs` defaults to the session's own 30s; a tool that outruns it
  otherwise measures the deadline instead of the agent.
- `workflows`: without one, a workflow-declaring agent gets the client the
  runtime builds over the real engine, and every `start()` through it throws —
  a body imported through a test runner was never through the compiler's
  transform. Build one with `openEvalWorkflows({ agent })` and pass its
  `client`; `describeEval` does that for you. The engine under it is not
  durable — no journal, no replay, no retry. See `eval/workflow-engine.ts`
  before writing a claim about a run.
- `logger` defaults to silent. Pass `consoleLogger` when diagnosing a case.

#### Extends

- [`HostAgentOptions`](#hostagentoptions)

#### Properties

##### agent

```ts
agent: AgentDef;
```

The agent to run — an ordinary `agent()` definition.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`agent`](#agent-2)

##### call?

```ts
readonly call?: SessionCall;
```

The placed phone call this session IS — what `sessionContext` and
`onSessionEnd` receive as `call`, and `sessionCall(ctx)` answers.

The same record a carrier's `start` frame produces on `WS /phone`
(Twilio's `callSid` as `callId`, its `<Parameter>`s as `parameters`), put
through the same seam: recorded under the session id before the session is
built, and read by the runtime's own `sessionContext` step. So the hook's
`refuse`, `instructions` and `greeting` take effect exactly as they do for
a real call — a refusal lands on [EvalSession.refused](#refused-1), an answered
greeting is the one the session opens with. A call is all the runtime
derives from the phone path above the audio boundary; the μ-law codec and
the carrier socket are below it, and an eval drives neither.

##### clientId?

```ts
readonly clientId?: string;
```

The client id this session's device connected with — what
`sessionClientId(ctx)` answers, and what `sessionContext` and
`onSessionEnd` receive as `clientId`.

Recorded where a device's `?client=` is recorded, under the session id
before the session is built, so the runtime derives from it exactly what it
derives for a device: the session is BOUND to the client, and its prior
sessions (none, in a fresh eval runtime) are what the history restore
reads. Without it a speaker agent whose tools key reminders and calls by
client id refuses every one of them, and a case had to reach for the
runtime's own recorder on a non-authoring subpath to get past that.

##### env?

```ts
readonly env?: Record<string, string>;
```

The agent's own env, i.e. what its tools read as `ctx.env`. Under
`aai eval` it defaults to the env `aai dev` would build for the project
([evalAgentEnv](#evalagentenv)); anywhere else, to empty: a tool that needs a value
gets it here, and nothing else is inherited implicitly.

##### fetch?

```ts
fetch?: {
  (input: URL | RequestInfo, init?: RequestInit): Promise<Response>;
  (input: string | URL | Request, init?: RequestInit): Promise<Response>;
};
```

The `fetch` the builtin web tools use (web_search, visit_webpage,
get_page_design, fetch_json). Defaults to an SSRF-screened fetch. Pass one
to keep a spec or an eval case off the network.

###### Call Signature

```ts
(input: URL | RequestInfo, init?: RequestInit): Promise<Response>;
```

[MDN Reference](https://developer.mozilla.org/docs/Web/API/Window/fetch)

###### Parameters

###### input

`URL` \| `RequestInfo`

###### init?

`RequestInit`

###### Returns

`Promise`\<`Response`\>

###### Call Signature

```ts
(input: string | URL | Request, init?: RequestInit): Promise<Response>;
```

[MDN Reference](https://developer.mozilla.org/docs/Web/API/Window/fetch)

###### Parameters

###### input

`string` \| `URL` \| `Request`

###### init?

`RequestInit`

###### Returns

`Promise`\<`Response`\>

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`fetch`](#fetch-2)

##### llm?

```ts
readonly llm?: LlmProvider;
```

Override the LLM the case runs on. Defaults to the agent's own.

##### location?

```ts
readonly location?: string;
```

Where the client is — what the socket's `?location=` reports, and what
`sessionClientLocation(ctx)`, `google_places` and `open_meteo` read for
"near me" and "the weather here". An address or a bare `"lat,lng"`.

Recorded with the client id, before the session is built, so the
runtime's own precedence holds: a `location` that `sessionContext`
answers still wins over this one, as it wins over a device's. Like
[EvalSessionOptions.phone](#phone), a value the socket would DROP throws:
a case that meant "near the Willis Tower" must not silently measure an
agent that knows no place at all.

##### logger?

```ts
logger?: Logger;
```

Structured logger. Each entry point documents its own default.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`logger`](#logger-2)

##### phone?

```ts
readonly phone?: string;
```

The phone number the client reported — what `sessionClientPhone(ctx)`
answers, and what the `text_me` builtin's `allowedSmsRecipient` check sees.

Written the way a person writes it (`"+1 503 555 0100"`) and normalized to
E.164 by the same rule the socket's `?phone=` goes through. Where the socket
DROPS a number that is not E.164, this THROWS: a device's typo is a
stranger's input, and an eval's is the author's own, which a silent drop
would turn into a case measuring an agent with no number at all.

##### providerEnv?

```ts
providerEnv?: ProviderEnv;
```

Where provider credentials (STT/TTS/LLM) are resolved from, when that is
not the agent's own env.

Exists so a host can let shell-exported credentials reach the provider
resolvers without also placing them in `ctx.env`, where agent tool code
could read them and come to depend on host-level variables that do not
exist in production. Each entry point documents its own default.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`providerEnv`](#providerenv-2)

##### runCode?

```ts
runCode?: RunCodeExecutor;
```

Isolated executor for the `run_code` builtin: the guest's in-sandbox one on
the platform, or the zero-permission Deno one `aai dev`/`aai start` pass
under `AAI_RUN_CODE=deno`. Without one the builtin is registered and
permanently refuses — nothing here evaluates code in the host process.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`runCode`](#runcode-2)

##### timeZone?

```ts
readonly timeZone?: string;
```

The client's IANA time zone — what the socket's `?tz=` reports, what
`sessionClientTimeZone(ctx)` answers, and what the system prompt states as
the caller's local time. `"America/Chicago"`; canonicalized by the same
rule as `?tz=`.

Recorded with the client id, before the session is built, so
`sessionContext` already sees it — an opening that says "it is now…" in
the caller's zone is testable. Like [EvalSessionOptions.phone](#phone), a
zone the socket would DROP throws.

##### toolTimeoutMs?

```ts
toolTimeoutMs?: number;
```

Per-tool-call deadline. Defaults to `TOOL_EXECUTION_TIMEOUT_MS` (30s),
which is a VOICE-turn budget: a caller waiting on speech has left by then.
A tool whose work legitimately outruns it — a graded retrieval loop making
eleven model calls, measured at 22-30s — needs this raised, and that is the
caller's trade to make.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`toolTimeoutMs`](#tooltimeoutms-2)

##### turnTimeoutMs?

```ts
readonly turnTimeoutMs?: number;
```

##### workflows?

```ts
workflows?: WorkflowClient;
```

`ctx.workflows`, supplied rather than built — what a tool that starts a
durable run calls.

Absent, a workflow-declaring agent gets the client the runtime assembles
itself, which is what every deployment wants. An eval supplies the
in-process client `openEvalWorkflows` builds, which runs a body over a
pass-through context so a case can read what the run did.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`workflows`](#workflows-2)

***

### EvalTextAgentOptions

**`Input`**

What [openEvalTextAgent](#openevaltextagent) takes.

The fields every way of running an agent shares are [HostAgentOptions](#hostagentoptions);
here `agent` must declare `mode: "text"`, and the rest mean what they mean on
`EvalSessionOptions`: `providerEnv` defaults to `env` with any credential it
does not carry filled in from this machine's own environment (a value in
`env` always wins over the shell), `runCode` absent makes the builtin refuse
exactly as it does off-platform, `fetch` keeps a case off the network,
`toolTimeoutMs` defaults to the executor's 30s voice-turn budget — which a
text agent whose tools type-check a workspace or install packages will
outrun — and `logger` defaults to silent.

#### Extends

- [`HostAgentOptions`](#hostagentoptions)

#### Properties

##### agent

```ts
agent: AgentDef;
```

The agent to run — an ordinary `agent()` definition.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`agent`](#agent-2)

##### env?

```ts
readonly env?: Record<string, string>;
```

The agent's own env, i.e. what its tools read as `ctx.env`. Under
`aai eval` it defaults to the env `aai dev` would build for the project
([evalAgentEnv](#evalagentenv)); anywhere else, to empty: a tool that needs a value
gets it here, and nothing else is inherited implicitly.

##### fetch?

```ts
fetch?: {
  (input: URL | RequestInfo, init?: RequestInit): Promise<Response>;
  (input: string | URL | Request, init?: RequestInit): Promise<Response>;
};
```

The `fetch` the builtin web tools use (web_search, visit_webpage,
get_page_design, fetch_json). Defaults to an SSRF-screened fetch. Pass one
to keep a spec or an eval case off the network.

###### Call Signature

```ts
(input: URL | RequestInfo, init?: RequestInit): Promise<Response>;
```

[MDN Reference](https://developer.mozilla.org/docs/Web/API/Window/fetch)

###### Parameters

###### input

`URL` \| `RequestInfo`

###### init?

`RequestInit`

###### Returns

`Promise`\<`Response`\>

###### Call Signature

```ts
(input: string | URL | Request, init?: RequestInit): Promise<Response>;
```

[MDN Reference](https://developer.mozilla.org/docs/Web/API/Window/fetch)

###### Parameters

###### input

`string` \| `URL` \| `Request`

###### init?

`RequestInit`

###### Returns

`Promise`\<`Response`\>

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`fetch`](#fetch-2)

##### llm?

```ts
readonly llm?: LlmProvider;
```

Override the LLM the case runs on. Defaults to the agent's own.

A DESCRIPTOR rather than a resolved `LanguageModel`, and it is spread onto
the definition rather than passed as `createTextAgent`'s `model`, so the
override reaches `ctx.generate` and `ctx.delegate` as well as the turns —
see the module doc on why that is what makes the keyless fallback honest.

##### logger?

```ts
logger?: Logger;
```

Structured logger. Each entry point documents its own default.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`logger`](#logger-2)

##### providerEnv?

```ts
providerEnv?: ProviderEnv;
```

Where provider credentials (STT/TTS/LLM) are resolved from, when that is
not the agent's own env.

Exists so a host can let shell-exported credentials reach the provider
resolvers without also placing them in `ctx.env`, where agent tool code
could read them and come to depend on host-level variables that do not
exist in production. Each entry point documents its own default.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`providerEnv`](#providerenv-2)

##### runCode?

```ts
runCode?: RunCodeExecutor;
```

Isolated executor for the `run_code` builtin: the guest's in-sandbox one on
the platform, or the zero-permission Deno one `aai dev`/`aai start` pass
under `AAI_RUN_CODE=deno`. Without one the builtin is registered and
permanently refuses — nothing here evaluates code in the host process.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`runCode`](#runcode-2)

##### toolTimeoutMs?

```ts
toolTimeoutMs?: number;
```

Per-tool-call deadline. Defaults to `TOOL_EXECUTION_TIMEOUT_MS` (30s),
which is a VOICE-turn budget: a caller waiting on speech has left by then.
A tool whose work legitimately outruns it — a graded retrieval loop making
eleven model calls, measured at 22-30s — needs this raised, and that is the
caller's trade to make.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`toolTimeoutMs`](#tooltimeoutms-2)

##### turnTimeoutMs?

```ts
readonly turnTimeoutMs?: number;
```

How long one turn may take before it is cancelled. Defaults to 90s.

##### workflows?

```ts
workflows?: WorkflowClient;
```

`ctx.workflows`, supplied rather than built — what a tool that starts a
durable run calls.

Absent, a workflow-declaring agent gets the client the runtime assembles
itself, which is what every deployment wants. An eval supplies the
in-process client `openEvalWorkflows` builds, which runs a body over a
pass-through context so a case can read what the run did.

###### Inherited from

[`HostAgentOptions`](#hostagentoptions).[`workflows`](#workflows-2)

***

### HostAgentOptions

**`Input`**

What every entry point that runs an agent definition takes — see the module
doc for why `env` and `llm` are declared by each rather than here.

#### Extended by

- [`EvalSessionOptions`](#evalsessionoptions)
- [`EvalTextAgentOptions`](#evaltextagentoptions)
- [`TextAgentOptions`](testing.md#textagentoptions)

#### Properties

##### agent

```ts
agent: AgentDef;
```

The agent to run — an ordinary `agent()` definition.

##### fetch?

```ts
fetch?: {
  (input: URL | RequestInfo, init?: RequestInit): Promise<Response>;
  (input: string | URL | Request, init?: RequestInit): Promise<Response>;
};
```

The `fetch` the builtin web tools use (web_search, visit_webpage,
get_page_design, fetch_json). Defaults to an SSRF-screened fetch. Pass one
to keep a spec or an eval case off the network.

###### Call Signature

```ts
(input: URL | RequestInfo, init?: RequestInit): Promise<Response>;
```

[MDN Reference](https://developer.mozilla.org/docs/Web/API/Window/fetch)

###### Parameters

###### input

`URL` \| `RequestInfo`

###### init?

`RequestInit`

###### Returns

`Promise`\<`Response`\>

###### Call Signature

```ts
(input: string | URL | Request, init?: RequestInit): Promise<Response>;
```

[MDN Reference](https://developer.mozilla.org/docs/Web/API/Window/fetch)

###### Parameters

###### input

`string` \| `URL` \| `Request`

###### init?

`RequestInit`

###### Returns

`Promise`\<`Response`\>

##### logger?

```ts
logger?: Logger;
```

Structured logger. Each entry point documents its own default.

##### providerEnv?

```ts
providerEnv?: ProviderEnv;
```

Where provider credentials (STT/TTS/LLM) are resolved from, when that is
not the agent's own env.

Exists so a host can let shell-exported credentials reach the provider
resolvers without also placing them in `ctx.env`, where agent tool code
could read them and come to depend on host-level variables that do not
exist in production. Each entry point documents its own default.

##### runCode?

```ts
runCode?: RunCodeExecutor;
```

Isolated executor for the `run_code` builtin: the guest's in-sandbox one on
the platform, or the zero-permission Deno one `aai dev`/`aai start` pass
under `AAI_RUN_CODE=deno`. Without one the builtin is registered and
permanently refuses — nothing here evaluates code in the host process.

##### toolTimeoutMs?

```ts
toolTimeoutMs?: number;
```

Per-tool-call deadline. Defaults to `TOOL_EXECUTION_TIMEOUT_MS` (30s),
which is a VOICE-turn budget: a caller waiting on speech has left by then.
A tool whose work legitimately outruns it — a graded retrieval loop making
eleven model calls, measured at 22-30s — needs this raised, and that is the
caller's trade to make.

##### workflows?

```ts
workflows?: WorkflowClient;
```

`ctx.workflows`, supplied rather than built — what a tool that starts a
durable run calls.

Absent, a workflow-declaring agent gets the client the runtime assembles
itself, which is what every deployment wants. An eval supplies the
in-process client `openEvalWorkflows` builds, which runs a body over a
pass-through context so a case can read what the run did.

***

### Logger

**`Input`**

Structured logger interface. Used by tests to suppress output and by
consumers to plug in custom logging backends.

#### Example

```ts
import { agent } from "@alexkroman1/aai";
import { createRuntime, type Logger } from "@alexkroman1/aai-runtime";
declare const myBackend: { log(level: string, message: string, ctx?: object): void };

const myLogger: Logger = {
  info: (message, ctx) => myBackend.log("info", message, ctx),
  warn: (message, ctx) => myBackend.log("warn", message, ctx),
  error: (message, ctx) => myBackend.log("error", message, ctx),
  debug: (message, ctx) => myBackend.log("debug", message, ctx),
};
createRuntime({ agent: agent({ name: "My Agent" }), env: {}, logger: myLogger });
```

#### Properties

##### debug

```ts
debug: LogFn;
```

##### error

```ts
error: LogFn;
```

##### info

```ts
info: LogFn;
```

##### warn

```ts
warn: LogFn;
```

***

### SttError

Error raised by an STT provider stream, with a typed `code` naming the
failure phase: connecting, authenticating, or mid-stream.

#### Extends

- `Error`

#### Properties

##### code

```ts
readonly code: 
  | string & {
}
  | "stt_connect_failed"
  | "stt_auth_failed"
  | "stt_stream_error";
```

***

### SttOpener

Host-side openable STT provider — produced by `resolveStt(descriptor)`.
Part of the host-only opener layer, never constructed by an AGENT.

Not `@internal`: it is the parameter of `registerSttKind` on
`@alexkroman1/aai-runtime`, which is how a HOST application substitutes a
fake speech stage (the behaviour eval tier's level-1 target does exactly
that). It is deliberately absent from `@alexkroman1/aai/stt`, where the rest
of the opener-layer types live — an agent author picks a descriptor and never
writes one of these.

#### Methods

##### open()

```ts
open(options: SttOpenOptions): Promise<SttSession>;
```

###### Parameters

###### options

[`SttOpenOptions`](#sttopenoptions)

###### Returns

`Promise`\<[`SttSession`](#sttsession)\>

#### Properties

##### name

```ts
readonly name: string;
```

***

### SttOpenOptions

Options the host passes when opening an STT stream.

#### Properties

##### apiKey

```ts
apiKey: string;
```

Provider API key, resolved from the agent's env.

##### sampleRate

```ts
sampleRate: number;
```

Capture sample rate of the inbound PCM, in Hz.

##### signal

```ts
signal: AbortSignal;
```

##### sttPrompt?

```ts
sttPrompt?: string;
```

***

### SttSession

Host-side handle to one open STT provider stream (pipeline mode). Produced
by the host's provider resolver at session start; user code never
constructs one.

#### Methods

##### close()

```ts
close(): Promise<void>;
```

###### Returns

`Promise`\<`void`\>

##### forceEndOfTurn()?

```ts
forceEndOfTurn?(): void;
```

End the current turn NOW, as a pause would have — what `userTurnLimit` is
applied THROUGH.

The provider answers with the ordinary `final` for the words it has heard
so far, so the transport commits the turn on the same path every other
turn takes, and speech after the cut opens the provider's next turn. A
host-side cut could do neither: it would have to commit an interim and
then reconcile it against a final the provider still owes for the same
utterance.

Optional for the reason [updateEndpointing](#updateendpointing) is: a provider with no
equivalent omits it, callers use `?.()`, and the transport says once that
the cap is inert. Today only AssemblyAI has it (`ForceEndpoint`).

###### Returns

`void`

##### on()

```ts
on<E extends keyof SttEvents>(event: E, fn: SttEvents[E]): Unsubscribe;
```

###### Type Parameters

###### E

`E` *extends* keyof [`SttEvents`](#sttevents)

###### Parameters

###### event

`E`

###### fn

[`SttEvents`](#sttevents)\[`E`\]

###### Returns

[`Unsubscribe`](#unsubscribe)

##### sendAudio()

```ts
sendAudio(pcm: Int16Array): void;
```

Push one PCM16 audio frame from the client into the transcriber.

###### Parameters

###### pcm

`Int16Array`

###### Returns

`void`

##### updateEndpointing()?

```ts
updateEndpointing?(minTurnSilenceMs: number): void;
```

Move the end-of-turn silence window mid-stream, in ms — what the
regex-keyed endpointing rule table is applied THROUGH.

The window is the STT's decision, not the transport's (a host-side hold on
a committed final could only ever lengthen the wait, and would lengthen it
AFTER the provider had already split the utterance), so a provider that
cannot be re-configured mid-stream cannot honour the table at all.

Optional for exactly that reason: a provider with no equivalent omits it,
callers use `?.()`, and the transport says once that the rules are inert.
Today only AssemblyAI has it (`UpdateConfiguration.min_turn_silence`).

###### Parameters

###### minTurnSilenceMs

`number`

###### Returns

`void`

##### updateKeyterms()?

```ts
updateKeyterms?(terms: readonly string[]): void;
```

Replace the terms the transcriber is biased toward, mid-stream — what the
pipeline feeds the proper nouns of tool results through
(`transports/pipeline/speech/keyterms.ts`). The WHOLE set each call: the
service replaces rather than merges. Optional for the reason
[updateEndpointing](#updateendpointing) is. Today only AssemblyAI has it
(`UpdateConfiguration.keyterms_prompt`).

###### Parameters

###### terms

readonly `string`[]

###### Returns

`void`

***

### TtsError

Error raised by a TTS provider stream, with a typed `code` naming the
failure phase: connecting, authenticating, or mid-stream.

#### Extends

- `Error`

#### Properties

##### code

```ts
readonly code: 
  | string & {
}
  | "tts_connect_failed"
  | "tts_auth_failed"
  | "tts_stream_error";
```

***

### TtsOpener

Host-side openable TTS provider — produced by `resolveTts(descriptor)`.
Part of the host-only opener layer, never constructed by an AGENT. See
[SttOpener](#sttopener) for why it carries no `@internal` tag.

#### Methods

##### open()

```ts
open(options: TtsOpenOptions): Promise<TtsSession>;
```

###### Parameters

###### options

[`TtsOpenOptions`](#ttsopenoptions)

###### Returns

`Promise`\<[`TtsSession`](#ttssession)\>

#### Properties

##### name

```ts
readonly name: string;
```

***

### TtsOpenOptions

Options the host passes when opening a TTS stream.

#### Properties

##### apiKey

```ts
apiKey: string;
```

Provider API key, resolved from the agent's env.

##### sampleRate

```ts
sampleRate: number;
```

Playback sample rate of the synthesized PCM, in Hz.

##### signal

```ts
signal: AbortSignal;
```

Aborts the open (and the session) when the voice session ends.

***

### TtsSession

Host-side handle to one open TTS provider stream (pipeline mode). Produced
by the host's provider resolver at session start; user code never
constructs one.

#### Methods

##### cancel()

```ts
cancel(): void;
```

Interrupt immediately (barge-in). Emits `done` synchronously.

###### Returns

`void`

##### close()

```ts
close(): Promise<void>;
```

###### Returns

`Promise`\<`void`\>

##### flush()

```ts
flush(): void;
```

Signal "no more text this turn". Emits `done` when fully synthesized.

###### Returns

`void`

##### on()

```ts
on<E extends keyof TtsEvents>(event: E, fn: TtsEvents[E]): Unsubscribe;
```

###### Type Parameters

###### E

`E` *extends* keyof [`TtsEvents`](#ttsevents)

###### Parameters

###### event

`E`

###### fn

[`TtsEvents`](#ttsevents)\[`E`\]

###### Returns

[`Unsubscribe`](#unsubscribe)

##### sendText()

```ts
sendText(text: string): void;
```

Push text deltas from the LLM. Provider may synthesize as chunks arrive.

###### Parameters

###### text

`string`

###### Returns

`void`

***

### TtsWordTiming

One synthesized word and where its audio sits in the current turn.

Offsets are milliseconds into THIS TURN's synthesized audio (the first
sample the provider produced for the turn is 0), not into the session, so
they line up with the transport's per-reply audio accounting. Providers that
report per-socket or per-flush clocks are rebased by their own adapter before
the event is emitted.

#### Properties

##### endMs

```ts
readonly endMs: number;
```

End offset of the word's audio, ms into the turn.

##### startMs

```ts
readonly startMs: number;
```

Start offset of the word's audio, ms into the turn.

##### text

```ts
readonly text: string;
```

The word as the provider synthesized it (may be normalized: "$5.00" → "five dollars").

## Type Aliases

### CallVerdict

```ts
type CallVerdict = {
  criteria: readonly CriterionVerdict[];
  pass: boolean;
  scripted: boolean;
  summary: string;
  explain(): string;
};
```

**`Sealed`**

The judge's verdict over a whole conversation.

#### Methods

##### explain()

```ts
explain(): string;
```

The failed rulings, one per line — what a failure message should print.

###### Returns

`string`

#### Properties

##### criteria

```ts
readonly criteria: readonly CriterionVerdict[];
```

One ruling per criterion, in the order they were given.

##### pass

```ts
readonly pass: boolean;
```

Every criterion passed.

##### scripted

```ts
readonly scripted: boolean;
```

The rulings came from a script (`stubJudge`), not a model's reading.

##### summary

```ts
readonly summary: string;
```

The judge's overall summary.

***

### CriterionVerdict

```ts
type CriterionVerdict = {
  criterion: string;
  pass: boolean;
  reason: string;
};
```

**`Sealed`**

One criterion's ruling.

#### Properties

##### criterion

```ts
readonly criterion: string;
```

##### pass

```ts
readonly pass: boolean;
```

##### reason

```ts
readonly reason: string;
```

The judge's reason, in a sentence or two.

***

### EvalCredentials

```ts
type EvalCredentials = {
  env: ProviderEnv;
  missing: readonly string[];
  ready: boolean;
  reason: string | undefined;
};
```

**`Sealed`**

What [evalCredentials](#evalcredentials-1) found on this machine.

#### Properties

##### env

```ts
readonly env: ProviderEnv;
```

The provider credentials the host environment carries, ready to hand to
[EvalSessionOptions.providerEnv](#providerenv-2). Only provider-credential names are
copied, so no unrelated host variable can reach the agent.

##### missing

```ts
readonly missing: readonly string[];
```

Credential names this agent needs and this machine does not have.

##### ready

```ts
readonly ready: boolean;
```

Nothing missing — an eval can run.

##### reason

```ts
readonly reason: string | undefined;
```

Why an eval would skip, phrased as the fix. `undefined` when ready.

***

### EvalEmitted

```ts
type EvalEmitted = {
  chunk: unknown;
  namespace: string;
};
```

**`Sealed`**

One chunk `stepEmit()` wrote during a run, and the stream it named.

#### Properties

##### chunk

```ts
readonly chunk: unknown;
```

The value, exactly as the step passed it.

##### namespace

```ts
readonly namespace: string;
```

The stream the step named.

***

### EvalNetwork

```ts
type EvalNetwork<State = unknown> = {
  fetch: typeof globalThis.fetch;
  state: State;
  calls(host: string | RegExp): readonly EvalRequest[];
  expectNoOutbound(filter: EvalRequestFilter): void;
  expectNothingRefused(): void;
  refused(): readonly EvalRequest[];
  requests(filter?: EvalRequestFilter): readonly EvalRequest[];
  reset(): void;
};
```

**`Sealed`**

A fake network and its request log.

#### Type Parameters

##### State

`State` = `unknown`

#### Methods

##### calls()

```ts
calls(host: string | RegExp): readonly EvalRequest[];
```

The requests a HOST really received — routed or passed through, never
refused. A string matches the way a route key does (`"*.example"` works);
a `RegExp` is tested against the hostname.

###### Parameters

###### host

`string` \| `RegExp`

###### Returns

readonly [`EvalRequest`](#evalrequest)[]

##### expectNoOutbound()

```ts
expectNoOutbound(filter: EvalRequestFilter): void;
```

Throw, listing them, when any request matching `filter` was even
ATTEMPTED — refused ones included. "It never tried to reach the carrier"
is the claim, and a refusal is a try.

###### Parameters

###### filter

[`EvalRequestFilter`](#evalrequestfilter)

###### Returns

`void`

##### expectNothingRefused()

```ts
expectNothingRefused(): void;
```

Throw, listing them, when anything was refused.

###### Returns

`void`

##### refused()

```ts
refused(): readonly EvalRequest[];
```

Every refused request, in order.

###### Returns

readonly [`EvalRequest`](#evalrequest)[]

##### requests()

```ts
requests(filter?: EvalRequestFilter): readonly EvalRequest[];
```

Every request so far, in order, whatever its outcome — narrowed by a
`filter` when one is given: a string is matched the way a route key is, a
`RegExp` is tested against the full URL.

###### Parameters

###### filter?

[`EvalRequestFilter`](#evalrequestfilter)

###### Returns

readonly [`EvalRequest`](#evalrequest)[]

##### reset()

```ts
reset(): void;
```

Forget the log and rebuild [EvalNetwork.state](#state-1). `describeEval` calls
it before every case and every `AAI_EVAL_REPEAT` repeat. State a handler
keeps in its own closure is not reset — put it in `state`, or pass
`describeEval` a factory rather than an instance.

###### Returns

`void`

#### Properties

##### fetch

```ts
readonly fetch: typeof globalThis.fetch;
```

The network as a `fetch`: routed, passed through, or refused.

##### state

```ts
readonly state: State;
```

The routes' shared state, as [EvalNetworkOptions.state](#state-3) built it —
the CURRENT one, rebuilt by every [EvalNetwork.reset](#reset). `undefined`
for a network given no `state`.

***

### EvalNetworkOptions

```ts
type EvalNetworkOptions<State = undefined> = {
  passthrough?: readonly string[];
  refuse?: "throw" | "403";
  routes?: Readonly<Record<string, EvalRoute<State>>>;
  state?: () => State;
};
```

**`Input`**

What [evalNetwork](#evalnetwork-1) takes.

#### Type Parameters

##### State

`State` = `undefined`

#### Properties

##### passthrough?

```ts
readonly passthrough?: readonly string[];
```

Keys (same forms as `routes`) that reach the REAL network. Leave the live
model's own hosts out — `describeEval` adds those — and list anything else
only when a case genuinely means to leave the machine.

##### refuse?

```ts
readonly refuse?: "throw" | "403";
```

How an unrouted request is refused. `"throw"` (the default) rejects the
`fetch` the way an unreachable host does, which is the failure a tool most
reliably surfaces; `"403"` answers `403 Forbidden`, for an agent whose tool
swallows network errors but reports statuses. Either way it is recorded.

##### routes?

```ts
readonly routes?: Readonly<Record<string, EvalRoute<State>>>;
```

Handlers by where they answer. A key is an optional METHOD, then one of:

- a HOST — `"api.mem0.ai"` — matching that hostname exactly;
- a WILDCARD host — `"*.example"` — matching any subdomain of it (and not
  the bare domain);
- a URL PREFIX — `"https://crm.example/rest/v1/calls"` — matching any URL
  that starts with it.

So `"POST crm.example"` answers only a POST. The most specific key
answers: the longest matching URL prefix, then an exact host, then the
longest matching wildcard; a METHOD-qualified key beats the same key
without one. The vocabulary is `stubFetchRoutes`'s, from one matcher.

##### state?

```ts
readonly state?: () => State;
```

The fake services' STATE — the rows a fake database holds — built by
this factory now and again on every [EvalNetwork.reset](#reset), handed to
every route as its third argument, and readable as
[EvalNetwork.state](#state-1), typed.

The supported way for a route and a case to share state. Without it a
suite kept its fake table in a module-level `let` that its network
factory reassigned, which a case read by name and a second suite could
not have without a second `let`. And because `reset()` rebuilds it,
`describeEval` gives every case and every `AAI_EVAL_REPEAT` repeat fresh
state from an INSTANCE too, not only from a factory.

```ts
import { evalNetwork } from "@alexkroman1/aai-runtime/eval";

const crm = evalNetwork({
  state: () => ({ notes: [] as string[] }),
  routes: {
    "https://crm.example/notes": (_request, { method, text }, state) => {
      if (method === "POST") state.notes.push(text);
      return { count: state.notes.length };
    },
  },
});
await crm.fetch("https://crm.example/notes", { method: "POST", body: "call back" });
console.log(crm.state.notes); // ["call back"]
```

###### Returns

`State`

***

### EvalRequest

```ts
type EvalRequest = {
  body: unknown;
  headers: Readonly<Record<string, string>>;
  host: string;
  method: string;
  outcome:   | "routed"
     | "passthrough"
     | "refused"
     | string & {
   };
  route?: string;
  status?: number;
  text: string;
  tool?: string;
  url: URL;
};
```

**`Sealed`**

One request the network saw, whatever became of it.

#### Properties

##### body

```ts
readonly body: unknown;
```

The body parsed as JSON when it parses, else [EvalRequest.text](#text-1);
`undefined` for a request with no body.

##### headers

```ts
readonly headers: Readonly<Record<string, string>>;
```

The request's headers, names lower-cased.

##### host

```ts
readonly host: string;
```

`url.hostname`, the key most assertions filter on.

##### method

```ts
readonly method: string;
```

Upper-case, `"GET"` when the caller named none.

##### outcome

```ts
readonly outcome: 
  | "routed"
  | "passthrough"
  | "refused"
  | string & {
};
```

What became of it: answered by a `route`, sent on to the real network
(`passthrough`), or `refused`.

##### route?

```ts
readonly route?: string;
```

The route key that answered it, for `outcome: "routed"`.

##### status?

```ts
readonly status?: number;
```

The response's status, for a request that got one.

##### text

```ts
readonly text: string;
```

The body as text — `""` for none.

##### tool?

```ts
readonly tool?: string;
```

The tool whose `execute` made the request, when one did — absent for a
request from a hook, a workflow step, or a case body. It is what lets a
refusal read "get_weather tried wttr.in" rather than a bare host.

##### url

```ts
readonly url: URL;
```

***

### EvalRequestFilter

```ts
type EvalRequestFilter = 
  | string
  | RegExp
  | ((request: EvalRequest) => boolean);
```

Which requests a query selects: a key (as a route key), a URL pattern, or a predicate.

***

### EvalRoute

```ts
type EvalRoute<State = undefined> = (request: Request, info: EvalRequest, state: State) => unknown;
```

A route handler: the request (a fresh `Request`, so its body is readable),
the record the log holds for it with the body already parsed, and the
network's [EvalNetworkOptions.state](#state-3) — `undefined` when it has none.

It returns a `Response`, used as is; `undefined`, answered `204 No Content`;
or any other value, answered as `200` JSON — so a fixture route is one line.
A handler that THROWS answers `500` with the message, and the case sees what
its tool made of a failing service.

#### Type Parameters

##### State

`State` = `undefined`

#### Parameters

##### request

`Request`

##### info

[`EvalRequest`](#evalrequest)

##### state

`State`

#### Returns

`unknown`

***

### EvalRunOptions

```ts
type EvalRunOptions = StartOptions & {
  timeoutMs?: number;
};
```

**`Input`**

Per-run knobs.

#### Type Declaration

##### timeoutMs?

```ts
readonly timeoutMs?: number;
```

Overrides [DEFAULT\_RUN\_TIMEOUT\_MS](#default_run_timeout_ms) for this run.

***

### EvalSession

```ts
type EvalSession = {
  ended: boolean;
  id: string;
  refused: string | undefined;
  close(): Promise<void>;
  events(): readonly SessionEvent[];
  said(): readonly string[];
  say(text: string): Promise<EvalTurn>;
  sayAll(lines: readonly string[]): Promise<readonly EvalTurn[]>;
  toolCalls(): readonly EvalToolCall[];
};
```

**`Sealed`**

One live eval session.

#### Methods

##### close()

```ts
close(): Promise<void>;
```

###### Returns

`Promise`\<`void`\>

##### events()

```ts
events(): readonly SessionEvent[];
```

Every event this session has emitted, in stream order.

###### Returns

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

##### said()

```ts
said(): readonly string[];
```

Every committed reply so far, INCLUDING the greeting — the agent's opening
line is a real turn and is in the session's history, so it is in this list
too. Prefer the [EvalTurn](#evalturn) `say()` returns for a claim about one
reply.

###### Returns

readonly `string`[]

##### say()

```ts
say(text: string): Promise<EvalTurn>;
```

Commit a user turn, wait for the reply to end, and hand back that turn.

Waits for a reply TERMINATOR rather than for a timer, which is what makes a
case deterministic despite a live model: the next `say()` cannot begin
inside the previous turn, so a recorded tool order is the agent's and not
the harness's.

###### Parameters

###### text

`string`

###### Returns

`Promise`\<[`EvalTurn`](#evalturn)\>

###### Throws

When the session was [refused](#refused-1), or has
  [ended](#ended) — each naming which.

##### sayAll()

```ts
sayAll(lines: readonly string[]): Promise<readonly EvalTurn[]>;
```

Say every line in order, waiting out each reply, and hand back every turn.

Byte-identical in three shipped templates before it was published
(`emergency-dispatch-agent`, `retail-orders-agent`, `travel-concierge-agent`), each under a doc reaching
the same conclusion independently — which is the tell that it is the
harness's concept rather than any template's. The conclusion is the reason
to reach for this rather than a list of `say()` calls: a case over several
turns must assert about the turn a MECHANISM fired in, never about turn
number two, because how many turns an agent takes to get somewhere is the
model's business and it measurably varies — `retail-orders-agent`'s desk reads the order
back before it stages, so its staging call has landed in turn two, three
and four across live runs. A case pinned to a turn index is a flake with a
misleading name.

`turnCalling`, `toolCallsInTurns` and `describeTurn` (`eval/turns.ts`, published on
the same subpath) are what read the result without pinning an index.

Strictly sequential, like the caller it stands for: each line is committed
only once the reply to the previous one has ended, so a recorded tool order
is the agent's and not the harness's. And it stops after a turn that ENDED
the session ([EvalTurn.endedSession](#endedsession)), so it hands back fewer turns
than lines when the agent hangs up early — a caller does not talk to a dead
line. Assert on [EvalSession.ended](#ended) when WHEN it hung up matters.

###### Parameters

###### lines

readonly `string`[]

###### Returns

`Promise`\<readonly [`EvalTurn`](#evalturn)[]\>

##### toolCalls()

```ts
toolCalls(): readonly EvalToolCall[];
```

The tool calls so far, in call order, each with its result.

###### Returns

readonly [`EvalToolCall`](#evaltoolcall)[]

#### Properties

##### ended

```ts
readonly ended: boolean;
```

The agent ENDED this session: a tool called `endSession(ctx)`. Read live —
`false` until then.

The end is the session's ordinary stop, exactly as a real connection's
close produces it: the log is flushed and `onSessionEnd` fires when the
agent hangs up, not when the case closes the session. The turn that hung
up returns only once that hook has SETTLED (or 10 seconds have passed), so
a case asserts what the hook wrote with no polling; `close()` waits the
same way for a hook its own stop fires. From then on
[EvalSession.say](#say) REJECTS — nobody is on the line — and
[EvalSession.sayAll](#sayall) stops after the turn that ended it.

##### id

```ts
readonly id: string;
```

This session's id — what its tools read as `ctx.sessionId`.

Exposed because it is what a tool CORRELATES a durable run with, so a case
asserting "the run it started is this conversation's" needs both halves.

##### refused

```ts
readonly refused: string | undefined;
```

The reason the agent's `sessionContext` REFUSED this session, or
`undefined` for a session it let through.

A value rather than a throw from [openEvalSession](#openevalsession), because a
refusal is often the CLAIM a case exists to make: a calling agent's
`sessionContext` refuses a stream whose `call` parameter names no call it
placed, and a case pinning that needs a session to read the answer off —
a throw would land before `describeEval` hands the case its session, and
the case could only ever fail. It is decided exactly where production
decides it (the runtime's own `sessionContext` step, before the
transport starts), so a refused session never reached the model and never
spoke: `said()` is empty and [EvalSession.say](#say) REJECTS, naming the
reason. A case that did not expect a refusal therefore still fails at its
first `say()`, with the app's own words in the message.

***

### EvalSimulationContext

```ts
type EvalSimulationContext = {
  judge(input: JudgeInput, criteria: readonly string[], options?: {
     context?: string;
  }): Promise<CallVerdict>;
  simulate(caller: SimulatedCaller, options?: {
     maxTurns?: number;
  }): Promise<SimulatedCall>;
};
```

**`Sealed`**

What a case gets for running a simulated caller and grading the result.

#### Methods

##### judge()

```ts
judge(
   input: JudgeInput, 
   criteria: readonly string[], 
   options?: {
  context?: string;
}
): Promise<CallVerdict>;
```

Have a model rule on `criteria` over a simulated call, a list of turns,
the case's `session` itself, or a transcript — every form but the last
with the user's lines as well as the agent's. See `judgeCall`.

###### Parameters

###### input

[`JudgeInput`](#judgeinput)

###### criteria

readonly `string`[]

###### options?

###### context?

`string`

###### Returns

`Promise`\<[`CallVerdict`](#callverdict)\>

##### simulate()

```ts
simulate(caller: SimulatedCaller, options?: {
  maxTurns?: number;
}): Promise<SimulatedCall>;
```

Run a simulated caller against this case's session (or text agent) until
it hangs up or `maxTurns` runs out. See `simulateCall`.

###### Parameters

###### caller

[`SimulatedCaller`](#simulatedcaller)

###### options?

###### maxTurns?

`number`

###### Returns

`Promise`\<[`SimulatedCall`](#simulatedcall)\>

***

### EvalSimulationOptions

```ts
type EvalSimulationOptions = EvalSuiteSimulationOptions & {
  agent?: AgentDef;
  env?: Record<string, string>;
  llm?: LlmProvider;
  mode: EvalMode;
  providerEnv?: ProviderEnv;
  stubCaller?: StubScript;
  stubJudge?: readonly boolean[];
  target: SimulationTarget;
};
```

**`Input`**

What [evalSimulation](#evalsimulation) takes.

Inside a `describeEval` / `describeTextEval` case, `agent`, `env`, `llm`,
`providerEnv` and the suite's `simulation` defaults come from the RUNNING
suite, so a case writes only `{ mode, target }`. Anything passed here wins.

#### Type Declaration

##### agent?

```ts
readonly agent?: AgentDef;
```

The agent under evaluation. Live, the caller and the judge default to its
model. Defaults to the running suite's agent; outside a suite it is
required, and `evalSimulation` throws without it.

##### env?

```ts
readonly env?: Record<string, string>;
```

The agent env, for live credentials. Defaults to the running suite's
`env`, else the env `aai eval` declared for this project
([evalAgentEnv](#evalagentenv)), else none.

##### llm?

```ts
readonly llm?: LlmProvider;
```

The model the AGENT was evaluated on, when the suite overrode it (its
`llm` option) — the live default for `callerLlm` and `judgeLlm`. Defaults
to the running suite's `llm`.

##### mode

```ts
readonly mode: EvalMode;
```

Which model this run got — the case context's `mode`. `"stub"` scripts the
caller and the judge too; a keyless simulation checks wiring, not behaviour.

##### providerEnv?

```ts
readonly providerEnv?: ProviderEnv;
```

Provider credentials when live. Defaults to the running suite's
`providerEnv`, else `env` plus the host's own.

##### stubCaller?

```ts
readonly stubCaller?: StubScript;
```

The simulated caller's lines in a keyless run, one per caller turn. End it
with `{ tool: "end_call", args: { reason } }`; absent, the stub caller says
one line and hangs up.

##### stubJudge?

```ts
readonly stubJudge?: readonly boolean[];
```

The rulings a keyless judge hands back, one per criterion in order —
missing entries pass. Absent, every criterion passes, marked scripted.

##### target

```ts
readonly target: SimulationTarget;
```

What the simulated caller talks to — the case's `session`, or its text `agent`.

***

### EvalSleep

```ts
type EvalSleep = {
  duration: string | number | Date;
  label: string;
};
```

**`Sealed`**

One durable `sleep()` a body asked for — and did NOT take.

Recorded rather than waited out, because a suspension is the thing this engine
cannot reproduce and a real wait would only make a case slow while proving
nothing extra: `link-digest-workflow`'s ten seconds and the six hours its own comment
says the mechanism is identical at differ by nothing that runs here. What a
case CAN assert is that the body asked, and for how long.

#### Properties

##### duration

```ts
readonly duration: string | number | Date;
```

Exactly what the body passed `sleep()` — `"10 seconds"`, a number of ms, a date.

##### label

```ts
readonly label: string;
```

The wait's `label` — its identity in a real run's journal, and here the only
thing telling two of a body's waits apart.

A case asserting a SCHEDULE wants this: `podcast-digest-workflow` sleeps between
digests and again while polling, and a duration alone cannot say which of
them the body reached.

***

### EvalStepAttempts

```ts
type EvalStepAttempts = {
  attempts: number;
  key: string;
  name: string;
  retried: readonly string[];
  status: "running" | "ok" | "failed";
  waits: number;
};
```

**`Sealed`**

One `ctx.step` a run reached, and what its attempts came to.

The eval engine runs a step under the step's own retry policy — the one the
replay engine applies (`workflow/replay/retry-policy.ts`) — so a case can
assert that a retry HAPPENED, or that a step it scripted to fail once was
measured on its second attempt.

#### Properties

##### attempts

```ts
readonly attempts: number;
```

Attempts spent, the last one included — the number a real journal entry
records. A `Retry-After` waited out under `maxWaits` spends none.

##### key

```ts
readonly key: string;
```

`name#n`, the n-th call of that name in this run — a real journal's key.

##### name

```ts
readonly name: string;
```

The name the body passed `ctx.step`.

##### retried

```ts
readonly retried: readonly string[];
```

Every failure the step went again after, oldest first — a retry or a wait.
The final failure of a step that failed is the run's `error`, not here.

##### status

```ts
readonly status: "running" | "ok" | "failed";
```

Where the step is: still running, settled with a value, or failed for good.

##### waits

```ts
readonly waits: number;
```

`Retry-After`s waited out under `StepOptions.maxWaits`.

***

### EvalSuiteSimulationOptions

```ts
type EvalSuiteSimulationOptions = {
  callerLlm?: LlmProvider;
  judgeLlm?: LlmProvider;
  judgeMaxOutputTokens?: number;
};
```

**`Input`**

A suite's simulation defaults — `describeEval`'s (and `describeTextEval`'s)
`simulation` option. Every [evalSimulation](#evalsimulation) built inside one of its
cases starts from these; the call's own options still win.

#### Properties

##### callerLlm?

```ts
readonly callerLlm?: LlmProvider;
```

The model that PLAYS the caller when live. Defaults to the agent's model.

##### judgeLlm?

```ts
readonly judgeLlm?: LlmProvider;
```

The model that JUDGES when live. Defaults to the agent's model.

##### judgeMaxOutputTokens?

```ts
readonly judgeMaxOutputTokens?: number;
```

The judge's output-token budget when live. See
`JudgeCallOptions.maxOutputTokens`.

###### Default Value

```ts
8000
```

***

### EvalTextAgent

```ts
type EvalTextAgent = {
  id: string;
  close(): Promise<void>;
  events(): readonly SessionEvent[];
  said(): readonly string[];
  send(text: string): Promise<EvalTurn>;
  sendAll(lines: readonly string[]): Promise<readonly EvalTurn[]>;
  toolCalls(): readonly EvalToolCall[];
};
```

**`Sealed`**

One live eval conversation with a text agent.

#### Methods

##### close()

```ts
close(): Promise<void>;
```

Release the conversation.

Nothing here owns a process-global registration or a live socket, so this
is a no-op today and is part of the surface anyway: a case's `try`/`finally`
is then the same shape as the voice harness's, and whoever installed a stub
model still owns releasing it.

###### Returns

`Promise`\<`void`\>

##### events()

```ts
events(): readonly SessionEvent[];
```

Every event this conversation has emitted, in stream order.

###### Returns

readonly [`SessionEvent`](../aai/index.md#sessionevent)[]

##### said()

```ts
said(): readonly string[];
```

Every committed reply so far.

Unlike a session's, this does NOT open with a greeting: `createTextAgent`
has no greeting turn at all, so an `agent()` definition's `greeting` — which
every definition carries, the factory defaulting it — is dropped in text
mode. A case ported from the voice harness is off by one turn until it
stops accounting for one.

###### Returns

readonly `string`[]

##### send()

```ts
send(text: string): Promise<EvalTurn>;
```

Send a user message, wait for the reply to END, and hand back that turn.

The wait is `await`ing the turn's own stream rather than a timer — see the
module doc — so the next `send()` cannot begin inside this turn and a
recorded tool order is the agent's.

###### Parameters

###### text

`string`

###### Returns

`Promise`\<[`EvalTurn`](#evalturn)\>

###### Throws

when nothing about the AGENT can be read off the turn: the model
  stream failed, or a tool was called that the agent has no definition for.
  Both states are measured PASSING otherwise, because a text agent commits
  no transcript on a failed turn and every negative claim then holds
  vacuously. Such a turn is NOT appended to the conversation, so a case
  that catches the throw does not carry it into the next `send()`;
  [EvalTextAgent.events](#events-1) is unaffected and holds what happened.

##### sendAll()

```ts
sendAll(lines: readonly string[]): Promise<readonly EvalTurn[]>;
```

Send every line in order, waiting out each reply, and hand back every turn.

Strictly sequential, like the person it stands for, and ONE conversation:
each line is sent with every earlier turn's messages in front of it.

Assert about the turn a MECHANISM fired in, never about turn number two —
how many turns an agent takes to get somewhere is the model's business and
it measurably varies. `turnCalling`, `toolCallsInTurns` and `describeTurn`
(`eval/turns.ts`) are what read the result without pinning an index, and
they take these turns unchanged.

###### Parameters

###### lines

readonly `string`[]

###### Returns

`Promise`\<readonly [`EvalTurn`](#evalturn)[]\>

##### toolCalls()

```ts
toolCalls(): readonly EvalToolCall[];
```

The tool calls so far, in call order, each with its result.

###### Returns

readonly [`EvalToolCall`](#evaltoolcall)[]

#### Properties

##### id

```ts
readonly id: string;
```

This conversation's id — what its tools read as `ctx.sessionId`.

Exposed for the reason `EvalSession.id` is: it is what a tool
CORRELATES a durable run with, so a case asserting "the run it started is
this conversation's" needs both halves.

***

### EvalToolCall

```ts
type EvalToolCall = {
  args: Record<string, unknown>;
  name: string;
  result?: string;
  toolCallId: string;
};
```

One tool call, paired with its result when the stream carries one.

#### Properties

##### args

```ts
readonly args: Record<string, unknown>;
```

##### name

```ts
readonly name: string;
```

##### result?

```ts
readonly result?: string;
```

The serialized result, or undefined when the call never completed.

##### toolCallId

```ts
readonly toolCallId: string;
```

***

### EvalToolOutput

```ts
type EvalToolOutput<D extends ToolDef<ToolInputSchema>> = InferToolOutput<D> extends infer O ? O extends Record<string, unknown> ? Omit<O, typeof INSTRUCTION_KEY> : O : never;
```

The result `D`'s `execute` declares, WITHOUT the `$instruction` key a
`withInstruction` result carries: the runtime strips it before the
`tool.completed` frame is recorded (`tools/result-instruction.ts`), so the
wire value a reader parses never has it, and a spec must not be able to
read a field that is not there. Distributes over a union, so a
`ToolFailure` arm and a plain (non-record) result come through untouched.

#### Type Parameters

##### D

`D` *extends* [`ToolDef`](../aai/index.md#tooldef)\<[`ToolInputSchema`](../aai/index.md#toolinputschema)\>

***

### EvalTurn

```ts
type EvalTurn = {
  completed: boolean;
  dtmf?: readonly string[];
  endedSession?: boolean;
  errors: readonly SessionEvent<"error.reported">[];
  events: readonly SessionEvent[];
  text: string;
  toolCalls: readonly EvalToolCall[];
  workflowStarts?: readonly EvalWorkflowStart[];
};
```

One turn: what the agent did between an utterance and the end of its reply.

`say()` hands one back because "on that turn" is most of the meaning of almost
every claim an eval makes. `calledTool("get_weather")` over a whole call is a
much weaker statement than the same thing about the reply to one question, and
a whole-run reader cannot express the stronger one without hand-slicing the
event list — which is how an eval comes to assert against the GREETING, a real
turn that lands in `said()` before the case has said anything at all.

#### Properties

##### completed

```ts
readonly completed: boolean;
```

The reply ended on its own terms (`reply.completed`) rather than being
cancelled. A cancelled reply is a finding, not a failure of the harness.

##### dtmf?

```ts
readonly dtmf?: readonly string[];
```

The keys the agent pressed during this turn — one entry per `sendDtmf`
call, as the runtime queued them (separators dropped, `a`–`d` raised).

Read off the session, not off a tool's name or arguments, so it holds for
any tool that calls `sendDtmf`, and a tool whose press failed contributes
nothing. `walkPhoneTree` follows a menu by it.

Optional for the same reason as [endedSession](#endedsession); [openEvalSession](#openevalsession)'s
`say()` always sets it.

##### endedSession?

```ts
readonly endedSession?: boolean;
```

A tool ended the session during this turn — the agent HUNG UP
(`endSession(ctx)`, a phone agent's `end_call`). `false` for a turn that
left the line open.

The reply is still here: by default `endSession` lets the reply finish, so
the goodbye is this turn's `text` and `completed` is `true`; with
`{ afterReply: false }` the turn is what was said before the line went
dead. It is the harness's report of the END, which is the claim a hang-up
case makes — "it called `end_call`" is a claim about a tool's name, and a
tool of that name that forgot to call `endSession` passes it.

Optional because a caller implementing `SimulationTarget` builds turns of
its own; [openEvalSession](#openevalsession)'s `say()` always sets it, and the text
agent (which has no line to hang up) never does. Read it as `=== true`.

##### errors

```ts
readonly errors: readonly SessionEvent<"error.reported">[];
```

The `error.reported` events this turn carried — what the RUNTIME said went
wrong. Only `code: "tool"` can appear here, since a turn the pipeline failed
is refused before a case sees it (`_turn-faults.ts`); `errorsIn` over
`session.events()` is the unfiltered list.

##### events

```ts
readonly events: readonly SessionEvent[];
```

This turn's events, from the committed utterance to the terminator.

##### text

```ts
readonly text: string;
```

The agent's committed reply, joined — what the caller was told.

##### toolCalls

```ts
readonly toolCalls: readonly EvalToolCall[];
```

This turn's tool calls, in call order, each with its result — minus the
`think` builtin's scratchpad calls (an authored `think` stays). `events`
still carries every call.

##### workflowStarts?

```ts
readonly workflowStarts?: readonly EvalWorkflowStart[];
```

The workflow runs a tool STARTED during this turn, in order — one entry
per `ctx.workflows.start`, as the session's client recorded it.

Read off the client the session was handed, not off a tool's result, so
it holds whatever the tool answered the model and names the run by the
key `agent({ workflows })` declares it under. `evalRunOf(turn, def)` is
the reader. Optional for the reason [endedSession](#endedsession) is;
[openEvalSession](#openevalsession)'s `say()` always sets it.

***

### EvalWorkflowRun

```ts
type EvalWorkflowRun<R = unknown> = {
  completed: boolean;
  elapsedMs: number | undefined;
  emitted: readonly EvalEmitted[];
  error: string | undefined;
  key: string | undefined;
  output: R | undefined;
  reported: readonly string[];
  runId: string;
  slept: readonly EvalSleep[];
  snapshot: WorkflowRunSnapshot<R>;
  status: WorkflowRunStatus;
  steps: readonly EvalStepAttempts[];
  workflow: string;
};
```

**`Sealed`**

What one eval run did.

#### Type Parameters

##### R

`R` = `unknown`

#### Properties

##### completed

```ts
readonly completed: boolean;
```

`status === "completed"` — the run ended on its own terms.

##### elapsedMs

```ts
readonly elapsedMs: number | undefined;
```

Wall clock of the body, once it has settled.

##### emitted

```ts
readonly emitted: readonly EvalEmitted[];
```

Every chunk this run's steps wrote with `stepEmit()`, oldest first.

##### error

```ts
readonly error: string | undefined;
```

The failure message, for a run that failed.

##### key

```ts
readonly key: string | undefined;
```

The CORRELATION key the caller started this run under, when it named one.

A voice tool that hands off to a run correlates it with something it can
find again — `ctx.sessionId`, an order id — and "did it correlate the run"
is a claim an eval wants to make DIRECTLY. Without this it was provable only
by having a later turn find the run again, which is a weaker statement
about a longer chain. It is the same field the production snapshot carries,
so a case reads what a page would.

##### output

```ts
readonly output: R | undefined;
```

What the body returned, for a run that completed.

Flat and possibly `undefined` because that is what an assertion reads best;
[EvalWorkflowRun.snapshot](#snapshot) is the same fact as the discriminated union
the production client answers with, for a case that wants the narrowing.

##### reported

```ts
readonly reported: readonly string[];
```

Every line this run's steps wrote with `stepReport()`, oldest first.

##### runId

```ts
readonly runId: string;
```

##### slept

```ts
readonly slept: readonly EvalSleep[];
```

Every durable `sleep()` the body asked for — recorded, never waited out.
See [EvalSleep](#evalsleep): a suspension is the thing this cannot reproduce, so
the honest report is what was asked for.

##### snapshot

```ts
readonly snapshot: WorkflowRunSnapshot<R>;
```

What `ctx.workflows.get(runId)` answered — the production union.

##### status

```ts
readonly status: WorkflowRunStatus;
```

##### steps

```ts
readonly steps: readonly EvalStepAttempts[];
```

Every `ctx.step` the body reached, in order, with the attempts each spent
and the failures it went again after — see [EvalStepAttempts](#evalstepattempts). What
a case asserts on to say a retry HAPPENED.

##### workflow

```ts
readonly workflow: string;
```

The key the workflow is declared under in `agent({ workflows })`.

***

### EvalWorkflows

```ts
type EvalWorkflows = {
  client: WorkflowClient;
  close(): Promise<void>;
  run<P, R>(workflow: WorkflowDef<P, R>, input: InferSchemaOutput<P>, options?: EvalRunOptions): Promise<EvalWorkflowRun<R>>;
  run(workflow: string, input?: unknown, options?: EvalRunOptions): Promise<EvalWorkflowRun<unknown>>;
  runs(): Promise<readonly EvalWorkflowRun<unknown>[]>;
  settle<R>(runId: string, workflow: AnyWorkflowDef<R>, options?: {
     timeoutMs?: number;
  }): Promise<EvalWorkflowRun<R>>;
  settle(runId: string, workflow?: undefined, options?: {
     timeoutMs?: number;
  }): Promise<EvalWorkflowRun<unknown>>;
  settleAll(options?: {
     timeoutMs?: number;
  }): Promise<readonly EvalWorkflowRun<unknown>[]>;
};
```

**`Sealed`**

One open eval workflow app.

#### Methods

##### close()

```ts
close(): Promise<void>;
```

Unpublish the step slots and release the engine. Never rejects.

**It does NOT wait for a run still in flight, and it says so out loud when
there is one** — a `process.emitWarning` naming the run and pointing at
[EvalWorkflows.settleAll](#settleall). Draining here could only deadlock and
abandoning silently is the leak; `eval/_workflow-drain.ts` argues all three
options.

###### Returns

`Promise`\<`void`\>

##### run()

###### Call Signature

```ts
run<P extends ToolInputSchema, R>(
   workflow: WorkflowDef<P, R>, 
   input: InferSchemaOutput<P>, 
   options?: EvalRunOptions
): Promise<EvalWorkflowRun<R>>;
```

Start a run and wait for it to settle.

###### Type Parameters

###### P

`P` *extends* [`ToolInputSchema`](../aai/index.md#toolinputschema)

###### R

`R`

###### Parameters

###### workflow

[`WorkflowDef`](../aai/index.md#workflowdef)\<`P`, `R`\>

###### input

[`InferSchemaOutput`](../aai/index.md#inferschemaoutput)\<`P`\>

###### options?

[`EvalRunOptions`](#evalrunoptions)

###### Returns

`Promise`\<[`EvalWorkflowRun`](#evalworkflowrun)\<`R`\>\>

###### Call Signature

```ts
run(
   workflow: string, 
   input?: unknown, 
   options?: EvalRunOptions
): Promise<EvalWorkflowRun<unknown>>;
```

###### Parameters

###### workflow

`string`

###### input?

`unknown`

###### options?

[`EvalRunOptions`](#evalrunoptions)

###### Returns

`Promise`\<[`EvalWorkflowRun`](#evalworkflowrun)\<`unknown`\>\>

##### runs()

```ts
runs(): Promise<readonly EvalWorkflowRun<unknown>[]>;
```

Every run this app has started, oldest first, without waiting for any.

###### Returns

`Promise`\<readonly [`EvalWorkflowRun`](#evalworkflowrun)\<`unknown`\>[]\>

##### settle()

###### Call Signature

```ts
settle<R>(
   runId: string, 
   workflow: AnyWorkflowDef<R>, 
   options?: {
  timeoutMs?: number;
}
): Promise<EvalWorkflowRun<R>>;
```

Wait for a run somebody ELSE started — a tool, in a voice eval — and read it.

###### Type Parameters

###### R

`R`

###### Parameters

###### runId

`string`

###### workflow

[`AnyWorkflowDef`](../aai/workflow-api.md#anyworkflowdef)\<`R`\>

###### options?

###### timeoutMs?

`number`

###### Returns

`Promise`\<[`EvalWorkflowRun`](#evalworkflowrun)\<`R`\>\>

###### Throws

if this app never started `runId`, which is the honest answer: the
  engine is the only thing that can have run it.

###### Call Signature

```ts
settle(
   runId: string, 
   workflow?: undefined, 
   options?: {
  timeoutMs?: number;
}
): Promise<EvalWorkflowRun<unknown>>;
```

###### Parameters

###### runId

`string`

###### workflow?

`undefined`

###### options?

###### timeoutMs?

`number`

###### Returns

`Promise`\<[`EvalWorkflowRun`](#evalworkflowrun)\<`unknown`\>\>

##### settleAll()

```ts
settleAll(options?: {
  timeoutMs?: number;
}): Promise<readonly EvalWorkflowRun<unknown>[]>;
```

Wait for every run this app has started, oldest first, and read them all.

**Not tidiness — a LEAK.** Two shipped templates hand-rolled this loop
verbatim, and `meeting-recap-agent`'s doc says why: the scripted provider a case
installs is unpublished when that case finishes, so a body still mid-flight
makes its next request "against whatever the next case publishes — or
against the real provider, with a real key".

The half that stays the CASE's is the release: what holds a run in flight is
a gate of the case's own, and nothing here can open one. So the shape is
`release(); await app.settleAll();`. A run started WHILE this drains is
drained too, and `timeoutMs` bounds each run rather than the set. See
`eval/_workflow-drain.ts` for the whole argument, including what
[EvalWorkflows.close](#close-4) does when this is not called.

###### Parameters

###### options?

###### timeoutMs?

`number`

###### Returns

`Promise`\<readonly [`EvalWorkflowRun`](#evalworkflowrun)\<`unknown`\>[]\>

#### Properties

##### client

```ts
readonly client: WorkflowClient;
```

The real `ctx.workflows` for this agent, over the in-process engine.

Hand it to `openEvalSession({ workflows })` and a voice agent's tool that
starts, finds or cancels a run works in an eval — which is what
`research-handoff-agent` and `meeting-recap-agent` need and could not have.

***

### EvalWorkflowsOptions

```ts
type EvalWorkflowsOptions = {
  agent: AgentDef;
  env?: Record<string, string>;
  logger?: Logger;
  retries?: boolean;
  retryDelays?: "record" | "wait";
  speech?: (request: {
     apiKey: string;
     language?: string;
     sampleRate: number;
     signal: AbortSignal;
     text: string;
     voice: string;
  }) => Promise<Uint8Array>;
  stepFetch?: (url: string, init?: {
     body?: Uint8Array | string | AsyncIterable<Uint8Array>;
     headers?: Record<string, string>;
     method?: string;
     signal?: AbortSignal;
  }) => Promise<Response>;
  timeoutMs?: number;
};
```

**`Input`**

What [openEvalWorkflows](#openevalworkflows) takes.

#### Properties

##### agent

```ts
readonly agent: AgentDef;
```

The agent under eval — an ordinary `agent()` or `workflowApp()` definition.

##### env?

```ts
readonly env?: Record<string, string>;
```

The agent env a step reads with `stepEnv` / `requireStepEnv`.

Defaults to what [evalWorkflowCredentials](#evalworkflowcredentials) found on this machine, which
is the same trust decision `openEvalSession` makes for its provider env and
right for the same reason: an eval runs on the developer's box against their
own key. Under `aai eval`, the project's declared env ([evalAgentEnv](#evalagentenv))
goes over it. A value passed here always wins.

##### logger?

```ts
readonly logger?: Logger;
```

Defaults to silent. Pass `consoleLogger` when diagnosing a case.

##### retries?

```ts
readonly retries?: boolean;
```

Whether `ctx.step` applies the step's own retry policy. Defaults to `true`.

On, a thrown error is retried up to `StepOptions.maxAttempts` (default
`DEFAULT_STEP_MAX_ATTEMPTS`), a `FatalError` fails at once, and a
`RetryableError` naming a `Retry-After` is waited out under
`StepOptions.maxWaits` without spending an attempt — the replay engine's
own decision. `false` runs every step once, so the first failure is the
step's verdict and `stepInfo().isLastAttempt` is always `true`.

##### retryDelays?

```ts
readonly retryDelays?: "record" | "wait";
```

What a retry's backoff does. `"record"` (the default here) skips the
delay, so a scripted case stays fast; `"wait"` really waits it out, clamped
as the replay engine clamps it, which is what a LIVE run needs to ride out
a provider's `Retry-After`. `describeWorkflowEval` picks `"wait"` for a
LIVE suite and `"record"` for a scripted one.

##### speech?

```ts
readonly speech?: (request: {
  apiKey: string;
  language?: string;
  sampleRate: number;
  signal: AbortSignal;
  text: string;
  voice: string;
}) => Promise<Uint8Array>;
```

A speech synthesizer to publish, for a flow whose step calls `stepSpeak` —
nothing by default here, so an unpublished slot fails by name. A case
supplies `installStubSpeech` (`@alexkroman1/aai-runtime/testing/vitest`).
`describeWorkflowEval` passes the real AssemblyAI synthesizer when its mode
resolves to LIVE and the suite passed none; this function has no mode to
read, so a caller of it alone decides.

###### Parameters

###### request

###### apiKey

`string`

###### language?

`string`

###### sampleRate

`number`

###### signal

`AbortSignal`

###### text

`string`

###### voice

`string`

###### Returns

`Promise`\<`Uint8Array`\>

##### stepFetch?

```ts
readonly stepFetch?: (url: string, init?: {
  body?: Uint8Array | string | AsyncIterable<Uint8Array>;
  headers?: Record<string, string>;
  method?: string;
  signal?: AbortSignal;
}) => Promise<Response>;
```

A `stepFetch` to publish for this app's steps — nothing by default, so a
step's HTTP falls back to `globalThis.fetch` (which is what
`installStubGateway` stubs).

Taken as a value rather than built here, and the reason is a MODULE GRAPH
one that a reader would otherwise undo: the pooled step fetch reaches
`undici`, and naming it from this module put the runtime's whole step graph
into every program whose eval file imports `/eval/vitest`. The type is
spelled out rather than named for the same reason the SDK's `StepFetch` is
not — it is on a non-semver subpath.

###### Parameters

###### url

`string`

###### init?

###### body?

`Uint8Array` \| `string` \| `AsyncIterable`\<`Uint8Array`\>

###### headers?

`Record`\<`string`, `string`\>

###### method?

`string`

###### signal?

`AbortSignal`

###### Returns

`Promise`\<`Response`\>

##### timeoutMs?

```ts
readonly timeoutMs?: number;
```

Overrides the default per-run timeout for every run of this app.

***

### EvalWorkflowStart

```ts
type EvalWorkflowStart = {
  def: AnyWorkflowDef | undefined;
  runId: string;
  workflow: string;
};
```

**`Sealed`**

One `ctx.workflows.start` a turn made.

#### Properties

##### def

```ts
readonly def: AnyWorkflowDef | undefined;
```

The declared def, when the agent declares one under that key.

##### runId

```ts
readonly runId: string;
```

The run id `start` resolved with.

##### workflow

```ts
readonly workflow: string;
```

The key the workflow is declared under in `agent({ workflows })`.

***

### JudgeCallOptions

```ts
type JudgeCallOptions = {
  context?: string;
  criteria: readonly string[];
  llm: LlmProvider;
  maxOutputTokens?: number;
  providerEnv?: ProviderEnv;
};
```

**`Input`**

What [judgeCall](#judgecall) takes.

#### Properties

##### context?

```ts
readonly context?: string;
```

Extra context the judge should know — the agent's purpose, a policy.

##### criteria

```ts
readonly criteria: readonly string[];
```

What must be true of the conversation, one claim each — "the agent
confirmed the order number before cancelling". Phrase each so it can be
ruled on from the transcript alone.

##### llm

```ts
readonly llm: LlmProvider;
```

The JUDGING model. Any `@alexkroman1/aai/llm` descriptor.

##### maxOutputTokens?

```ts
readonly maxOutputTokens?: number;
```

The judge's output-token budget, sent on every request as
`maxOutputTokens`. A verdict is one JSON object with a reason per
criterion, and a provider whose own default cap is small cuts a long one
off mid-JSON — which reads as the judge skipping criteria.

###### Default Value

```ts
8000 — room for a reason per criterion on a long list. Pass
  a lower value for a judging model whose own output cap is smaller.
```

##### providerEnv?

```ts
readonly providerEnv?: ProviderEnv;
```

Where the judge's credential is resolved from. Defaults to this machine's.

***

### JudgeInput

```ts
type JudgeInput = 
  | SimulatedCall
  | readonly EvalTurn[]
  | Pick<EvalSession, "events">
  | string;
```

What a judge may be handed: a simulated call, a list of turns, a SESSION
(anything with its event stream — an `EvalSession`, an `EvalTextAgent`), or
a transcript of your own.

Every form but the last reaches the judge with BOTH sides: each line the
user said (`User:`), each tool call with its arguments and result, and each
reply (`Agent:`). A session is the whole conversation, the greeting
included; a list of turns is those turns, each opening with what the user
said on it.

***

### LogContext

```ts
type LogContext = Record<string, unknown>;
```

Structured context attached to a log line.

***

### LogFn

```ts
type LogFn = (message: string, ctx?: LogContext) => void;
```

A single log method: message plus optional structured context.

#### Parameters

##### message

`string`

##### ctx?

[`LogContext`](#logcontext)

#### Returns

`void`

***

### LogLevel

```ts
type LogLevel = "info" | "warn" | "error" | "debug";
```

Log severity levels a [Logger](#logger-3) implements.

***

### PhoneMenu

```ts
type PhoneMenu = {
  name: string;
  options: Readonly<Record<string, PhoneTree>>;
  prompt: string;
};
```

**`Input`**

One automated menu: a prompt, and where each entry leads.

#### Properties

##### name

```ts
readonly name: string;
```

Names the menu in [PhoneTreeStep.menu](#menu).

##### options

```ts
readonly options: Readonly<Record<string, PhoneTree>>;
```

Each whole ENTRY and where it leads: `"2"` for a one-key choice, `"204"`
for an extension. A trailing `#` on what was pressed counts as the
entry's terminator (`"204#"` matches `"204"`) unless the entry names it
itself. Anything else is not an entry, and the menu replays.

##### prompt

```ts
readonly prompt: string;
```

What the menu says each time it plays.

***

### PhoneTree

```ts
type PhoneTree = PhoneMenu | PhoneTreeLeaf;
```

A menu or the leaf it ends in — the tree [walkPhoneTree](#walkphonetree) plays.

***

### PhoneTreeLeaf

```ts
type PhoneTreeLeaf = {
  name: string;
  prompt: string;
};
```

**`Input`**

Where a phone tree ends: whoever the menu puts the call through to — a
person picking up, a voicemail greeting, a recorded "we are closed".

#### Properties

##### name

```ts
readonly name: string;
```

Names the leaf in [PhoneTreeWalk.reached](#reached).

##### prompt

```ts
readonly prompt: string;
```

What is said once the call is put through. The agent's reply to it is the walk's last turn.

***

### PhoneTreeStep

```ts
type PhoneTreeStep = {
  menu: string;
  next: string | undefined;
  pressed: string;
};
```

**`Sealed`**

One menu played: what the agent pressed after hearing it, and where that led.

#### Properties

##### menu

```ts
readonly menu: string;
```

The [PhoneMenu.name](#name-4) that played.

##### next

```ts
readonly next: string | undefined;
```

The name of the node the entry led to; `undefined` when it matched none and the menu replayed.

##### pressed

```ts
readonly pressed: string;
```

Every key the agent pressed on that turn, joined, pauses dropped. `""` when it pressed nothing.

***

### PhoneTreeWalk

```ts
type PhoneTreeWalk = {
  path: readonly PhoneTreeStep[];
  reached: string | undefined;
  stopped:   | "hung-up"
     | "max-prompts"
     | string & {
   }
     | undefined;
  turns: readonly EvalTurn[];
};
```

**`Sealed`**

What [walkPhoneTree](#walkphonetree) saw.

#### Properties

##### path

```ts
readonly path: readonly PhoneTreeStep[];
```

Every menu played, in order, with what was pressed.

##### reached

```ts
readonly reached: string | undefined;
```

The [PhoneTreeLeaf.name](#name-5) the agent got through to; `undefined` when it never did.

##### stopped

```ts
readonly stopped: 
  | "hung-up"
  | "max-prompts"
  | string & {
}
  | undefined;
```

Why the walk ended short of a leaf: the agent hung up, or the menus played
[WalkPhoneTreeOptions.maxPrompts](#maxprompts) times. `undefined` when it reached one.

##### turns

```ts
readonly turns: readonly EvalTurn[];
```

Every turn the walk drove, in order. The leaf's is last, so a case can read the agent's greeting to whoever picked up.

***

### RunCodeExecutor

```ts
type RunCodeExecutor = (code: string) => Promise<
  | string
  | {
  error: string;
}>;
```

An isolated executor for the `run_code` builtin: takes the model's
JavaScript, answers its printed output or an `{ error }` the model reads.

DECLARED here rather than re-exported from the SDK's non-semver
`/host-internal` (where the SDK's identical type lives), so the `runtime`
capability hashes its shape rather than its name. A host implements it; the
runtime only calls it.

#### Parameters

##### code

`string`

#### Returns

`Promise`\<
  \| `string`
  \| \{
  `error`: `string`;
\}\>

***

### SimulateCallOptions

```ts
type SimulateCallOptions = {
  caller: SimulatedCaller;
  llm: LlmProvider;
  maxTurns?: number;
  providerEnv?: ProviderEnv;
};
```

**`Input`**

What [simulateCall](#simulatecall) takes.

#### Properties

##### caller

```ts
readonly caller: SimulatedCaller;
```

Who is calling.

##### llm

```ts
readonly llm: LlmProvider;
```

The model PLAYING the caller. Any `@alexkroman1/aai/llm` descriptor —
including one from `installStubLlm`, which is how a keyless run scripts the
caller's lines (`{ tool: "end_call", args: { reason } }` ends it).

##### maxTurns?

```ts
readonly maxTurns?: number;
```

The most caller turns before the harness hangs up for them. Default
[DEFAULT\_MAX\_TURNS](#default_max_turns).

##### providerEnv?

```ts
readonly providerEnv?: ProviderEnv;
```

Where the caller model's credential is resolved from. Defaults to this
machine's environment, the same trust decision `openEvalSession` makes.

***

### SimulatedCall

```ts
type SimulatedCall = {
  caller: SimulatedCaller;
  endedBy:   | "caller"
     | "agent"
     | "max-turns"
     | string & {
   };
  endReason: string | undefined;
  greeting: readonly string[];
  metrics: SimulationMetrics;
  turns: readonly SimulatedTurn[];
  transcript(): string;
};
```

**`Sealed`**

A finished simulated call.

#### Methods

##### transcript()

```ts
transcript(): string;
```

The call as `Agent:`/`Caller:` lines — what a judge or a failure message reads.

###### Returns

`string`

#### Properties

##### caller

```ts
readonly caller: SimulatedCaller;
```

##### endedBy

```ts
readonly endedBy: 
  | "caller"
  | "agent"
  | "max-turns"
  | string & {
};
```

`"caller"` — it called `end_call`. `"agent"` — the AGENT hung up: a tool
called `endSession(ctx)` during the last turn ([EvalTurn.endedSession](#endedsession)),
and the simulation stopped there, since nobody is left on the line to
answer. `"max-turns"` — the harness hung up after
[SimulateCallOptions.maxTurns](#maxturns), which usually means the goal was
never met.

##### endReason

```ts
readonly endReason: string | undefined;
```

The reason the caller gave to `end_call`, when it gave one — never set when the agent hung up.

##### greeting

```ts
readonly greeting: readonly string[];
```

The agent's opening line(s) before the caller spoke — empty for a text agent.

##### metrics

```ts
readonly metrics: SimulationMetrics;
```

##### turns

```ts
readonly turns: readonly SimulatedTurn[];
```

***

### SimulatedCaller

```ts
type SimulatedCaller = {
  goal: string;
  opening?: string;
  persona: string;
};
```

Who the simulated caller is, and what they called for.

#### Properties

##### goal

```ts
readonly goal: string;
```

What they want out of the call, stated as the CALLER would know it —
including the facts they hold ("order W1234", "a table for four on
Friday"). The simulating model is told to reveal them only when asked, as a
caller would.

##### opening?

```ts
readonly opening?: string;
```

The caller's first line. Absent, the model writes one — after the
greeting, when the target has one.

##### persona

```ts
readonly persona: string;
```

Who they are and how they talk — "a hurried commuter who answers in
fragments", "an elderly caller who asks for things to be repeated".

***

### SimulatedTurn

```ts
type SimulatedTurn = {
  caller: string;
  latencyMs: number | undefined;
  turn: EvalTurn;
};
```

**`Sealed`**

One exchange: what the caller said and the turn it produced.

#### Properties

##### caller

```ts
readonly caller: string;
```

The caller's line.

##### latencyMs

```ts
readonly latencyMs: number | undefined;
```

Milliseconds from the committed utterance to the first reply text —
`undefined` for a turn that produced no text.

##### turn

```ts
readonly turn: EvalTurn;
```

The agent's turn in reply, exactly as `say()`/`send()` returned it.

***

### SimulationMetrics

```ts
type SimulationMetrics = {
  durationMs: number;
  latencyMs: {
     max: number | undefined;
     mean: number | undefined;
     p50: number | undefined;
  };
  toolCallCounts: Readonly<Record<string, number>>;
  toolCalls: readonly EvalToolCall[];
  turns: number;
};
```

**`Sealed`**

What was measured over the whole call.

#### Properties

##### durationMs

```ts
readonly durationMs: number;
```

Wall-clock time of the whole simulation, caller model included.

##### latencyMs

```ts
readonly latencyMs: {
  max: number | undefined;
  mean: number | undefined;
  p50: number | undefined;
};
```

Reply latency over the turns that produced text.

###### max

```ts
readonly max: number | undefined;
```

###### mean

```ts
readonly mean: number | undefined;
```

###### p50

```ts
readonly p50: number | undefined;
```

##### toolCallCounts

```ts
readonly toolCallCounts: Readonly<Record<string, number>>;
```

Tool calls per tool name.

##### toolCalls

```ts
readonly toolCalls: readonly EvalToolCall[];
```

Every tool call the agent made, in order.

##### turns

```ts
readonly turns: number;
```

Caller turns taken.

***

### SimulationTarget

```ts
type SimulationTarget = 
  | {
  said(): readonly string[];
  say(text: string): Promise<EvalTurn>;
}
  | {
  said(): readonly string[];
  send(text: string): Promise<EvalTurn>;
};
```

What a simulation drives: an `EvalSession` (`say`) or an `EvalTextAgent`
(`send`). Structural, so either handle passes as is.

***

### SttEvents

```ts
type SttEvents = {
  error: (err: SttError) => void;
  final: (text: string, meta?: SttTurnMeta) => void;
  partial: (text: string, meta?: SttTurnMeta) => void;
};
```

#### Properties

##### error

```ts
error: (err: SttError) => void;
```

Terminal error. The session is expected to end after this fires.

###### Parameters

###### err

[`SttError`](#stterror)

###### Returns

`void`

##### final

```ts
final: (text: string, meta?: SttTurnMeta) => void;
```

End-of-turn final transcript; cue to run the LLM.

###### Parameters

###### text

`string`

###### meta?

[`SttTurnMeta`](#sttturnmeta)

###### Returns

`void`

##### partial

```ts
partial: (text: string, meta?: SttTurnMeta) => void;
```

Interim transcript; drives barge-in detection.

###### Parameters

###### text

`string`

###### meta?

[`SttTurnMeta`](#sttturnmeta)

###### Returns

`void`

***

### SttTurnMeta

```ts
type SttTurnMeta = {
  endOfTurnConfidence?: number;
  inputPeakDbfs?: number;
  spokenMs?: number;
  trailingSilenceMs?: number;
};
```

Provider-reported detail about the turn a transcript belongs to.

Optional throughout: every field is something a given provider may not
report, and a consumer must treat `undefined` as "no opinion" rather than
as a low value. Passed alongside the text rather than folded into it so
that a provider gaining a signal does not change any existing call site.

#### Properties

##### endOfTurnConfidence?

```ts
endOfTurnConfidence?: number;
```

The service's confidence that the user's turn has ENDED, 0..1, as of this
transcript. AssemblyAI reports it per interim turn
(`end_of_turn_confidence`); providers that do not report it omit it.

It rises as an utterance settles and resets when the caller resumes, so a
dictated identifier produces a sawtooth rather than a ramp — observed on
a spoken phone number: `0, 0.25, 0` across revisions of the same prefix,
then `0 → 0.25 → 0.4 → 0.55 → 0.7 → 0.8 → 0.95 → 1` once the full number
had landed. That shape is why it is worth having: the silence-window
knobs (`min_turn_silence`) decide end-of-turn on elapsed time alone and
cannot tell "paused between digits" from "finished", which is the
mechanism that truncates a spelled identifier mid-entity.

No policy reads it today. Preemptive generation used to fire on an
interim at 0.9 confidence. It now fires on a quiet window
(`PREEMPTIVE_QUIET_MS`), because `universal-3-5-pro` reports 0 on every
interim and the threshold was never reached. The field still reaches the
wire (`userTranscript.updated`'s `eotConfidence`) and the logs. A
confidence-aware endpointing or barge-in policy remains unbuilt, and this
field is what would let one be measured against the current one rather than
guessed at, on a provider whose interims carry it.

##### inputPeakDbfs?

```ts
inputPeakDbfs?: number;
```

The loudest inbound audio under this transcript's words, in dBFS: RMS
over 50 ms blocks of the PCM16 the provider actually sent, across the
words' span on the service's own audio clock (padded 100 ms either side).
Omitted when the provider reports no word timings, or the span falls
outside the audio it still has a level for.

Read against the caller's own speech level, not as an absolute: a
transcript far quieter than the caller's committed turns is audio the
caller did not speak into the microphone (a television, a conversation
across the room), and the pipeline transport will not let it interrupt a
reply. A custom provider may report it on the same terms or omit it; an
omitted level never blocks anything.

##### spokenMs?

```ts
spokenMs?: number;
```

How long the caller actually spoke for this transcript, in ms: the span
of its words on the service's audio clock (earliest word start to latest
word end). Omitted when the provider reports no word timings.

Unlike the time since the utterance's first interim, this excludes the
endpointing silence that precedes a final, so it is what can tell a
one-beat acknowledgement ("uh-huh") from an utterance that takes the
floor once the transcript has already COMMITTED. The pipeline transport
reads it that way; an omitted span never blocks anything.

##### trailingSilenceMs?

```ts
trailingSilenceMs?: number;
```

How long before this transcript was emitted the caller's last word ENDED,
in ms: audio sent so far minus the latest word end, both on the service's
audio clock. On a final it is the caller-side wait the commit already
cost — endpointing silence plus the service's latency — which is time the
caller has spent listening to nothing. Omitted without word timings.

The pipeline transport anchors the turn's opening dead-air filler on it
(`DEAD_AIR_OPENING_TARGET_MS`); an omitted value leaves the fixed window.

***

### StubLlm

```ts
type StubLlm = {
  env: Record<string, string>;
  llm: LlmProvider;
  release(): void;
};
```

**`Sealed`**

A registered stub model, and what to hand a session.

#### Methods

##### release()

```ts
release(): void;
```

Unregister the kind. Every install owes one.

###### Returns

`void`

#### Properties

##### env

```ts
readonly env: Record<string, string>;
```

Merge into the session's provider env.

##### llm

```ts
readonly llm: LlmProvider;
```

Pass as [EvalSessionOptions.llm](#llm).

***

### StubScript

```ts
type StubScript = string | readonly (string | StubStep)[];
```

What a scripted model is given: one line, or a sequence of steps.

***

### StubSpeechProviders

```ts
type StubSpeechProviders = {
  env: Record<string, string>;
  stt: SttProvider;
  tts: TtsProvider;
  release(): void;
  sttSession(): StubSttSession | undefined;
  ttsSession(): StubTtsSession | undefined;
};
```

**`Sealed`**

Both fake stages, registered, with the handles a case needs.

`release()` unregisters the kinds. Kinds are UNIQUE per install (the registry
is process-global and a session may outlive the case that opened it), so two
concurrent eval sessions cannot serve each other's transcripts.

#### Methods

##### release()

```ts
release(): void;
```

###### Returns

`void`

##### sttSession()

```ts
sttSession(): StubSttSession | undefined;
```

The most recently opened STT stream, once the session has started.

###### Returns

[`StubSttSession`](#stubsttsession) \| `undefined`

##### ttsSession()

```ts
ttsSession(): StubTtsSession | undefined;
```

The most recently opened TTS stream, once the session has started.

###### Returns

[`StubTtsSession`](#stubttssession) \| `undefined`

#### Properties

##### env

```ts
readonly env: Record<string, string>;
```

Merge into the runtime env: the fake stages resolve a credential too.

##### stt

```ts
readonly stt: SttProvider;
```

##### tts

```ts
readonly tts: TtsProvider;
```

***

### StubStep

```ts
type StubStep = 
  | {
  text: string;
}
  | {
  args?: Record<string, unknown>;
  tool: string;
};
```

One step of a scripted model: a line it says, or a tool it calls.

A bare string is the line — the common case, and what most cases need. The
tool form is what makes a stub run worth having for an agent that HAS tools:
without it, every case asserting a tool call would have to be `{ live: true }`
and would be skipped in exactly the environment that cannot have a key.

***

### StubSttSession

```ts
type StubSttSession = SttSession & {
  commit(text: string): void;
  partial(text: string): void;
};
```

**`Sealed`**

One open fake STT stream, plus the two edges a case drives.

#### Type Declaration

##### commit()

```ts
commit(text: string): void;
```

Emit the committed turn — the cue the pipeline runs the LLM on.

###### Parameters

###### text

`string`

###### Returns

`void`

##### partial()

```ts
partial(text: string): void;
```

Emit an interim transcript.

###### Parameters

###### text

`string`

###### Returns

`void`

***

### StubTtsSession

```ts
type StubTtsSession = TtsSession & {
  spoken: readonly string[];
};
```

**`Sealed`**

One open fake TTS stream, plus what it captured.

#### Type Declaration

##### spoken

```ts
readonly spoken: readonly string[];
```

Every text chunk the pipeline handed to TTS, in order.

***

### TtsEvents

```ts
type TtsEvents = {
  audio: (pcm: Int16Array) => void;
  done: () => void;
  error: (err: TtsError) => void;
  words: (words: readonly TtsWordTiming[]) => void;
};
```

Events emitted by an open [TtsSession](#ttssession).

#### Properties

##### audio

```ts
audio: (pcm: Int16Array) => void;
```

One PCM16 audio chunk. Orchestrator forwards to the client.

###### Parameters

###### pcm

`Int16Array`

###### Returns

`void`

##### done

```ts
done: () => void;
```

Synthesis drained after flush() or cancel(). Emitted exactly once per
turn, and never after `cancel()` for the cancelled turn: `cancel()` must
clear any pending done timers/frames so a stale `done` cannot leak into
the next turn's flush-wait (the event carries no turn id, so the
pipeline transport cannot filter it — see pipeline-transport.ts).

###### Returns

`void`

##### error

```ts
error: (err: TtsError) => void;
```

Terminal error. The session is expected to end after this fires.

###### Parameters

###### err

[`TtsError`](#ttserror)

###### Returns

`void`

##### words

```ts
words: (words: readonly TtsWordTiming[]) => void;
```

Word timings for audio this turn has produced, when the provider reports
them. Required in the type but OPTIONAL in practice: every adapter builds
a `createNanoEvents<TtsEvents>()` emitter, so a provider with no timings
simply never emits it, and a consumer must treat their absence as the
ordinary case (the pipeline transport falls back to a proportional
estimate). Whether a given reply has timings is a RUNTIME fact — a
provider may report them for some segments and not others — so there is no
capability flag to check.

**Carries no turn id**, exactly like [TtsEvents.done](#done): the transport
cannot filter a stale one itself and gates the event on its own turn state
(the audio gate in `transports/pipeline/transport.ts`). An adapter must not emit
timings for a cancelled turn.

###### Parameters

###### words

readonly [`TtsWordTiming`](#ttswordtiming)[]

###### Returns

`void`

***

### Unsubscribe

```ts
type Unsubscribe = () => void;
```

Unsubscribe callback returned by `.on()` event subscriptions.

#### Returns

`void`

***

### VmRunCodeOptions

```ts
type VmRunCodeOptions = {
  globals?: Record<string, unknown>;
  timeoutMs?: number;
};
```

**`Input`**

What [createVmRunCode](#createvmruncode) takes.

#### Properties

##### globals?

```ts
readonly globals?: Record<string, unknown>;
```

Extra globals the evaluated code may see. The capturing `console` is
handed to the code as a parameter, as in the guest, so it wins over a
`console` here.

Every entry is a CAPABILITY GRANT into a context that can reach the host
realm through any object it is handed, so add one deliberately. The default
is `console` and nothing else, which is what the templates needed and the
smallest thing that makes an answer readable.

##### timeoutMs?

```ts
readonly timeoutMs?: number;
```

Wall-clock budget for one evaluation, in milliseconds. Defaults to 5000,
the guest's own `run_code` budget, so an eval is held to what a deployed
agent gets — no stricter and no looser.

A `while (true) {}` is a thing a model emits, and without this the case
hangs to the suite deadline and reads as a broken harness.

***

### WalkPhoneTreeOptions

```ts
type WalkPhoneTreeOptions = {
  invalidPrefix?: string;
  maxPrompts?: number;
  noInputPrefix?: string;
};
```

**`Input`**

Knobs for [walkPhoneTree](#walkphonetree).

#### Properties

##### invalidPrefix?

```ts
readonly invalidPrefix?: string;
```

Said before the menu replays after an entry it has no option for.

##### maxPrompts?

```ts
readonly maxPrompts?: number;
```

Most menu prompts played before the walk gives up — where an agent looping on a wrong key ends. Default 10.

##### noInputPrefix?

```ts
readonly noInputPrefix?: string;
```

Said before the menu replays after the agent pressed nothing.

## Variables

### DEFAULT\_MAX\_TURNS

```ts
const DEFAULT_MAX_TURNS: 12 = 12;
```

How many caller turns a simulation may take unless told otherwise.

***

### DEFAULT\_RUN\_TIMEOUT\_MS

```ts
const DEFAULT_RUN_TIMEOUT_MS: 300000 = 300000;
```

How long one run may take before the harness gives up on it.

Generous next to a session turn's 90s, because a workflow is the shape of work
that does not fit in a turn — a fan-out over sixty segments, seven long-form
model calls — and the eval tier's own budget is 1800s.

***

### END\_CALL\_TOOL

```ts
const END_CALL_TOOL: "end_call" = "end_call";
```

The name of the caller-side hang-up tool.

***

### RUN\_CODE\_NO\_OUTPUT

```ts
const RUN_CODE_NO_OUTPUT: string;
```

What a `run_code` executor answers when the code ran and printed nothing:
`"Code ran successfully (no output)"`, the sentence a deployed model reads.

[createVmRunCode](#createvmruncode) answers it exactly as the guest does, so a case can
assert the silent-snippet result against this rather than re-typing it.

***

### STUB\_LLM\_API\_KEY\_ENV

```ts
const STUB_LLM_API_KEY_ENV: "AAI_EVAL_STUB_LLM_KEY" = "AAI_EVAL_STUB_LLM_KEY";
```

The env var the stub model resolves its (unused) credential from.

***

### STUB\_SPEECH\_API\_KEY\_ENV

```ts
const STUB_SPEECH_API_KEY_ENV: "AAI_EVAL_FAKE_SPEECH_KEY" = "AAI_EVAL_FAKE_SPEECH_KEY";
```

The env var the fake stages resolve their (unused) credential from.

***

### TURN\_ENDS

```ts
const TURN_ENDS: ReadonlySet<SessionEvent["type"]>;
```

The events that END a reply.

Declared ONCE, because two things must agree by construction: they partition
a run into turns for anything reading [toolCallsInEvents](#toolcallsinevents) per reply, and they
are what `openEvalSession`'s `say()` waits for. The set used to be written out
in two files, and a third terminator added to one copy would make `say()`
return mid-reply while the assertions still thought the turn was open — which
reads as the agent misbehaving rather than as a harness bug.

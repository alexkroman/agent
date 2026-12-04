# workflow-api

`@alexkroman1/aai/workflow-api` — the client side of a deployed agent's HTTP
API, from one import path.

Start with [createAgentClient](#createagentclient) — one object for everything one agent
answers. [createWorkflowApiClient](#createworkflowapiclient) is the narrower one, for a caller
that genuinely only has workflows (a page already knows what it is): the
agent client CALLS it, so the two are a superset and its narrower factory
rather than two implementations, and the barrel exists because pointing the
subpath at either one directly would be an import cycle.

It also owns the RUN vocabulary — the snapshot union and its guard — which
used to sit on the root barrel beside `agent()` and `tool()`. See the
re-export below for the line that puts it here.

**Two of the three `…Of<typeof def>` helpers are on the ROOT as well.**
[WorkflowInputOf](index.md#workflowinputof) and [WorkflowRunOf](index.md#workflowrunof) came here with the rest of
that vocabulary on the reading that a body names the input and a page names
the output, so neither is `agent.ts`. Both are in fact author-side: a
`workflows/*.ts` body must annotate its parameter with `WorkflowInputOf`
(nothing checks a hand-written one — see that type's doc), and a `*_status`
tool holds a `WorkflowRunOf`. Those are files `workflow()` and `tool()` live
in, which is the root barrel's membership test, so an author reaching for the
type the compiler is asking for no longer has to find the subpath for callers
OUTSIDE the agent. This capability still OWNS them, by the rule that a name
on both `.` and a narrower subpath belongs to the narrower one; the reference
renders them on the root page and links here.

[WorkflowOutputOf](index.md#workflowoutputof) stayed HERE, and the template API ratchet is what
settled that: no author-side example exercises it, because a page is what
parameterizes `useWorkflowRun<…>` and a status tool takes `WorkflowRunOf`,
which composes it in. Moving all three because they read alike would have
published a name with no author to reach for it.

**What this subpath is NOT is the SERVER's half.** Four names were here that
only the thing ANSWERING these routes ever needed — the wait clamp
(`clampWorkflowWait`) and its ceiling (`MAX_WORKFLOW_WAIT_MS`), the
terminal-status list (`TERMINAL_WORKFLOW_STATUSES`), and the route prefix
(`WORKFLOW_API_PREFIX`) — and they are on `@alexkroman1/aai/internal` now.
`clampWorkflowWait` is the clearest: its own doc says both ends share it, and
the browser client does share it, through a RELATIVE import inside
`workflow-api-client.ts`. The public export existed so `aai-runtime` could
reach the same copy, which is a fact about our packaging rather than an
affordance a caller used — a caller passes `wait` a number and the client
clamps it.

**Six more were tried and PUT BACK, and the docs build is what said no.** The
four `ctx.workflows` option bags (`StartOptions`, `FindOptions`,
`StreamOptions`, `WakeUpOptions`) plus `AnyWorkflowDef` and `WorkflowBody`
also have `aai-runtime` as their only in-repo importer, which is the evidence
that reads like a case for moving them — and it is the wrong evidence. They
are the PARAMETER and MEMBER types of `WorkflowClient` and `WorkflowDef`,
both of which are on the ROOT barrel because `ToolContext.workflows` and
`workflow()` name them; in-repo tool code passes object literals, so nobody
imports the bag while every author reads it. Moved, TypeDoc reports six
"referenced by … but not included in the documentation" warnings and
`treatWarningsAsErrors` fails the build — the same rule `WorkflowDef` and
`WorkflowRunBase` are already re-exported here under. Suppressing it via
`intentionallyNotExported` would leave `options?: StartOptions` on the
`ctx.workflows` reference page with nowhere to click, which is a worse
outcome than a wide subpath.

## Functions

### createAgentClient()

```ts
function createAgentClient(options: WorkflowApiClientOptions): AgentClient;
```

Create a client for one agent.

Same options as [createWorkflowApiClient](#createworkflowapiclient) — which agent, on whose
authority, and for how long — and the same advice: hoist it out of anything
that re-runs.

#### Parameters

##### options

[`WorkflowApiClientOptions`](#workflowapiclientoptions)

#### Returns

[`AgentClient`](#agentclient)

***

### createWorkflowApiClient()

```ts
function createWorkflowApiClient(options: WorkflowApiClientOptions): WorkflowApi;
```

Create a workflow API client.

Hoist it out of anything that re-runs. In React it belongs at module scope —
`useWorkflowRun` in `@alexkroman1/aai-ui` holds the client in a ref
precisely so a fresh object
per render does not restart its watch, but a client built in render is still a
new `fetch` closure every time and reads as though it were free.

#### Parameters

##### options

[`WorkflowApiClientOptions`](#workflowapiclientoptions)

#### Returns

[`WorkflowApi`](#workflowapi)

***

### isRunOf()

```ts
function isRunOf<D extends AnyWorkflowDef>(run: WorkflowRunSnapshot | undefined, workflow: D): run is WorkflowRunOf<D>;
```

Is `run` a run of `workflow`? A type guard, so a `true` narrows the run's
`output` to what that workflow returns.

What code reading a list of runs — `clientRunsRoutes`' `include`/`detail`,
a page over `findByKey` — reaches for instead of `run.workflow === "call"`
and a cast of `run.output`. Both of those restate the declaration: a renamed
key in `agent({ workflows })` silently stops the string matching, and a
changed return type leaves the cast compiling. Here the name is read off
the def ([workflowNameOf](#workflownameof-1)) and the output type off its body, so either
change is a compile error or a correct match.

THROWS for a def no agent lowering has named — one built inline and never
declared — because answering `false` for it would be the silent mismatch
this exists to remove. `undefined` (no run yet) answers `false`.

#### Type Parameters

##### D

`D` *extends* [`AnyWorkflowDef`](#anyworkflowdef)

#### Parameters

##### run

[`WorkflowRunSnapshot`](#workflowrunsnapshot) \| `undefined`

##### workflow

`D`

#### Returns

`run is WorkflowRunOf<D>`

#### Example

```ts
import { agent, clientRunsRoutes, workflow } from "@alexkroman1/aai";
import { isRunOf } from "@alexkroman1/aai/workflow-api";
import { z } from "zod";

const call = workflow({
  description: "Place a call",
  input: z.object({ to: z.string() }),
  run: async () => ({ said: "Left a message" }),
});

export default agent({
  name: "Caller",
  workflows: { call },
  routes: {
    ...clientRunsRoutes({
      detail: (r) => (isRunOf(r, call) && r.status === "completed" ? r.output.said : undefined),
    }),
  },
});
```

***

### isTerminal()

```ts
function isTerminal<R>(run: WorkflowRunSnapshot<R> | undefined): run is TerminalWorkflowRun<R>;
```

Is this run finished?

A type guard rather than a `boolean`, so the narrow it performs is usable:
`if (isTerminal(run))` leaves `run.status` as the three-member union a caller
can switch over exhaustively. Accepts `undefined` (nothing started yet, or the
first poll has not landed) because that is what every call site holds.

#### Type Parameters

##### R

`R`

#### Parameters

##### run

[`WorkflowRunSnapshot`](#workflowrunsnapshot)\<`R`\> \| `undefined`

#### Returns

`run is TerminalWorkflowRun<R>`

***

### readEventStream()

```ts
function readEventStream(body: ReadableStream<Uint8Array<ArrayBufferLike>>, signal?: AbortSignal): AsyncGenerator<EventStreamFrame>;
```

Parse an SSE byte stream into frames, with `eventsource-parser`.

The parser is a dependency rather than a hand-rolled line splitter, and the
three edges that decided it are the three a splitter gets wrong:

- Splitting on `"\n\n"` only. The spec permits `\n`, `\r\n` and `\r`, and a
  CRLF stream is `\r\n\r\n` — no two adjacent `\n`, so **not one frame ever
  parsed**, and an intermediary re-terminating lines is not our choice to
  make.
- `line.startsWith("event: ")` requires the space the spec makes optional.
- Keeping only the LAST `data:` line rather than joining a multi-line one.

Three properties of the parser this leans on. `feed` invokes `onEvent`
SYNCHRONOUSLY for every complete event in the chunk, so a batch is collected
per read and yielded in arrival order. An event with no `data:` line at all is
not dispatched (also per spec); every frame these routes emit carries one. And
a chunk ending in a lone `\r` holds that byte back, because it may yet turn
out to be the first half of a `\r\n` — so a CR-ONLY stream chunked per frame
dispatches one frame behind, and its last frame not at all. Nothing emits
CR-only endings, and the outcome if anything did is the safe one for every
reader here: a stream that ends with no final frame is read as a dropped
connection.

`signal` is optional because most callers already own the `fetch` that opened
the body — aborting that ends the read. Pass one when the reader's lifetime is
shorter than the request's.

#### Parameters

##### body

`ReadableStream`\<`Uint8Array`\<`ArrayBufferLike`\>\>

##### signal?

`AbortSignal`

#### Returns

`AsyncGenerator`\<[`EventStreamFrame`](#eventstreamframe)\>

***

### workflowNameOf()

```ts
function workflowNameOf(def: AnyWorkflowDef): string | undefined;
```

The name `def` was declared under — the key of `agent({ workflows })`, or
the `workflows/<name>.ts` file it was discovered from — or `undefined` for a
def no lowering has registered (one built inline in a spec and never handed
to an agent).

Recorded when the agent is lowered: import it as `virtual:aai/agent` under
vitest, build it with `aai build`/`aai dev`, or pass the map through
`withWorkflows` or `workflowRegistry` (`@alexkroman1/aai/manifest`).

#### Parameters

##### def

[`AnyWorkflowDef`](#anyworkflowdef)

#### Returns

`string` \| `undefined`

#### Example

```ts
import { agent, workflow } from "@alexkroman1/aai";
import { workflowNameOf } from "@alexkroman1/aai/workflow-api";
import { z } from "zod";

const digest = workflow({
  description: "Summarise a page",
  input: z.object({ url: z.string() }),
  run: async (input) => ({ url: input.url }),
});
// Lowering the map is what records the names; a build or
// `virtual:aai/agent` does the same for a discovered `workflows/digest.ts`.
agent({ name: "Digest", workflows: { digest } });
workflowNameOf(digest); // "digest"
```

## Interfaces

### ClientConfigResponse

**`Sealed`**

Parsed body of `GET /client-config` — the fields documented on
[ClientConfigResponseSchema](#clientconfigresponseschema). Declared rather than inferred from the
schema, so zod's types stay off the contract; the schema is typed against it.

#### Properties

##### greeting?

```ts
greeting?: string;
```

The agent's greeting.

##### name?

```ts
name?: string;
```

Agent display name.

##### page

```ts
page: "voice" | "static";
```

The front door: a voice page, or a static workflow-app page with no socket.

##### sessionToken?

```ts
sessionToken?: string;
```

A ticket the session socket presents, when the server mints one.

##### sessionUrl?

```ts
sessionUrl?: string;
```

Absolute WebSocket URL of the live session endpoint, when the server brokers one.

##### tools?

```ts
tools?: Record<string, ToolUi>;
```

Each tool's declared icon and label, by name — see `ToolDef.ui`.

## Type Aliases

### AgentClient

```ts
type AgentClient = WorkflowApi & {
  baseUrl: string;
  config(): Promise<ClientConfigResponse>;
};
```

**`Sealed`**

Everything one agent answers: every [WorkflowApi](#workflowapi) call, plus the front
door.

An intersection rather than a redeclaration — the workflow half must not be
describable twice.

#### Type Declaration

##### baseUrl

```ts
readonly baseUrl: string;
```

The agent's base URL, normalized — no trailing slash.

Here because a caller that has this client should not also be threading the
string it was built from: a webhook to register, a link to print, a `curl`
to paste in a bug report all want it, and re-deriving it invites the
trailing-slash `//workflows` 404 this normalizes away.

##### config()

```ts
config(): Promise<ClientConfigResponse>;
```

What the agent says it IS: `{ name?, greeting?, page?, sessionUrl? }`.

The one read that works on EVERY agent, whatever shape it is, and the one a
caller starts with — `page` (absent reads as `"voice"`) is how you know
whether there is a session to open at all, and `sessionUrl` is the current
one. **Re-read it on every connect rather than storing it**: on the platform
it names the agent's sandbox, and that URL changes when the sandbox is
replaced by an idle reclaim or a redeploy.

Unauthenticated on a deployed agent, exactly like the page it describes — so
this call works with no `token`, and a workflow API closed by
`AAI_WORKFLOW_API_TOKEN` does not close it.

###### Returns

`Promise`\<[`ClientConfigResponse`](#clientconfigresponse)\>

***

### AnyWorkflowDef

```ts
type AnyWorkflowDef<R = unknown> = {
  cancelNote?: string;
  description?: string;
  input?: ToolInputSchema;
  output?: StandardSchemaV1<unknown, R>;
  run: WorkflowBody<never, R>;
  uploads?: readonly string[];
  describeRun?(run: never): string;
};
```

**`Input`**

Any workflow definition, for a signature that only needs its OUTPUT type.

Not `WorkflowDef<ToolInputSchema, R>`, which is the obvious spelling and does
not work: a body's input is a function PARAMETER, so it is contravariant, and
a `run` taking `{ topic: string }` is not assignable to one taking the open
`Record<string, unknown>`. Every schema-carrying workflow would fail to match.
Typing the parameter as `never` inverts that — `never` is assignable to every
parameter type — which is exactly right for a position that only ever reads
`R`, and makes the def unusable for CALLING the body, which nothing here does.

#### Type Parameters

##### R

`R` = `unknown`

#### Methods

##### describeRun()?

```ts
describeRun?(run: never): string;
```

###### Parameters

###### run

`never`

###### Returns

`string`

#### Properties

##### cancelNote?

```ts
cancelNote?: string;
```

##### description?

```ts
description?: string;
```

##### input?

```ts
input?: ToolInputSchema;
```

##### output?

```ts
output?: StandardSchemaV1<unknown, R>;
```

##### run

```ts
run: WorkflowBody<never, R>;
```

##### uploads?

```ts
uploads?: readonly string[];
```

***

### EventStreamFrame

```ts
type EventStreamFrame = {
  data: unknown;
  event: string;
};
```

**`Sealed`**

One parsed frame. Comment frames (the heartbeats an idle stream sends) are
skipped rather than yielded, and so is a frame with no `event:` name — the
routes here name every frame they send, and an unnamed one cannot be
classified by any caller.

#### Properties

##### data

```ts
data: unknown;
```

The frame's `data:` line, JSON-parsed, or `undefined` when it was not JSON.

Never a reason to tear the stream down: a run frame carries a WHOLE
snapshot, so the next one restates the same state, and a progress read is
re-opened from where it left off.

##### event

```ts
event: string;
```

The frame's `event:` name — `run`, `chunk`, `done`, `idle`, `missing`.

***

### FindByKeyOptions

```ts
type FindByKeyOptions = {
  limit?: number;
  since?: number | Date;
  statuses?: readonly WorkflowRunStatus[];
  withOutput?: boolean;
};
```

**`Input`**

Options for `WorkflowClient.findByKey`.

#### Properties

##### limit?

```ts
limit?: number;
```

Most runs to return, newest first ACROSS workflows. Defaults to
`DEFAULT_WORKFLOW_FIND_LIMIT` and is clamped to `MAX_WORKFLOW_FIND_LIMIT`;
each workflow is read to the same limit before the merge.

##### since?

```ts
since?: number | Date;
```

Only runs created at or after this instant (epoch milliseconds or a `Date`).

##### statuses?

```ts
statuses?: readonly WorkflowRunStatus[];
```

Only runs in one of these statuses. Omitted, every status.

##### withOutput?

```ts
withOutput?: boolean;
```

`false` to leave a completed run's `output` unread — it is `undefined` on
every snapshot returned. Default `true`.

For a caller that lists runs and never looks at what they returned (a
"what is running" panel polling every few seconds): each completed run's
output can be a store read of its own, paid for nothing.

***

### FindOptions

```ts
type FindOptions = {
  limit?: number;
  statuses?: readonly WorkflowRunStatus[];
};
```

**`Input`**

Options for `WorkflowClient.find`.

#### Properties

##### limit?

```ts
limit?: number;
```

Most runs to return, newest first. Defaults to
`DEFAULT_WORKFLOW_FIND_LIMIT` and is clamped to
`MAX_WORKFLOW_FIND_LIMIT`.

##### statuses?

```ts
statuses?: readonly WorkflowRunStatus[];
```

Only runs in one of these statuses. Omitted, every status.

As in `FindByKeyOptions`: the `limit` newest runs are read first and the
filter applies to those, so pass a larger `limit` to look further back —
`find(remind, key, { statuses: ["pending", "running"], limit: 100 })` is
"every reminder still to go off".

***

### SignalOptions

```ts
type SignalOptions = {
  holdMs?: number;
};
```

**`Input`**

Options for `WorkflowClient.signal` and `WorkflowClient.signalRun`.

#### Properties

##### holdMs?

```ts
holdMs?: number;
```

How long to HOLD the payload for a wait the run has not reached yet, in
milliseconds.

`signal` answers `false` when nothing holds the token, which is the right
answer for a run that has moved past its wait — and the wrong one for a run
that has not got there: a tool that starts a run and signals it in the same
turn usually lands before the body reaches `ctx.waitFor`, and its answer
was lost. With a hold, the payload is kept in this process and delivered
the moment the run claims a wait on the token, and the call answers `true`
for having been taken. A hold that expires unclaimed is dropped. `signalRun`
holds for `DEFAULT_SIGNAL_HOLD_MS` unless told otherwise; `signal` holds
only when asked.

Held in PROCESS MEMORY, not the journal: a hold is a courtesy for the
seconds between a start and the body's first wait, and a restart in that
window loses it exactly as it would have been lost before.

***

### StartOptions

```ts
type StartOptions = {
  client?: string;
  dedupeKey?: string;
  key?: string;
  label?: string;
  meta?: WorkflowRunMeta;
  notify?: boolean | string;
};
```

**`Input`**

Per-run options for `WorkflowClient.start` — `ctx.workflows.start`, from a
TOOL. A caller OUTSIDE the agent (a page, a script) starts a run through
`WorkflowApi.start`, whose options are `WorkflowStartOptions`: the same
`key`, and a `signal` where this carries `notify`, which needs a session to
speak into.

#### Properties

##### client?

```ts
client?: string;
```

Which signed-in CLIENT this run works for — whose provider keys its steps
spend when the server was given per-client `credentials`.

Defaults to the client of whatever started it: a session's tool or hook
(the session's `clientId`), a gated route (`req.clientId`), or a workflow
body (its own run's client, so a child inherits it). Name it only where
nothing knows it — a public webhook route that looked the user up itself.
The workflow HTTP API cannot set it. Journaled with the run; never on a
snapshot.

##### dedupeKey?

```ts
dedupeKey?: string;
```

Start at most ONE run of this workflow per `dedupeKey`: when a run started
with it already exists — in any status, finished or not — `start` resolves
THAT run's id and starts nothing.

For the start that can be asked twice for one piece of work: a webhook the
sender redelivers (key it by the event id), a hook that fires again for the
same thing (`${sessionId}:${watermark}`). Without it each app kept a table
of seen ids beside the runs, or double-ran on the retry nobody expected.

Scoped to the workflow, and as long-lived as the run: the run's id is derived
from the workflow and this key, so two racing starts create one run, and the
key is free again only once that run has expired from the journal. The
input of a deduplicated start is not compared or stored — the first start's
is what ran. Independent of [StartOptions.key](#key); pass both to find the
run later.

##### key?

```ts
key?: string;
```

A caller's own handle on this run, for looking it up again later with
`WorkflowClient.find`.

**This is the one piece of durable-workflow machinery the Workflow DevKit
has no equivalent for, and it is kept because a VOICE agent is broken
without it.** `start` resolves with a `runId`; the natural place a tool puts
it is a `sessionSlot`, and a session's slot values are swept
`SESSION_RESUME_GRACE_MS`
after the caller hangs up. So the run outlives the session and the only
handle to it does not. Passing `key: ctx.sessionId` (or a phone number, an
account id, an upload id) means the next turn — or the next CALL — can find
the run again without the agent maintaining an index of its own in a database
it brought.

Not unique: starting twice with one key is legal and `find` returns the
newest first. To make a second start a no-op, pass [StartOptions.dedupeKey](#dedupekey).

**Defaults to `"session"`, which means the SESSION ID** wherever the client
is session-scoped — a tool's `ctx.workflows`, a session event hook — so a
tool that passes nothing gets the key it was always told to pass. The same
literal is accepted by every keyed read (`find`, `latest`, `live`,
`cancelAll`, `signalRun`), so a `*_status` tool reads back what a start
tool started with no key spelled on either side. A client with no session
— a workflow body's, a route's, a script's — has no id to resolve it to,
so there the default means NO key: a body or a route that wants a run
findable passes one explicitly, and `"session"` passed there is likewise
dropped rather than recorded as the five-letter string.

##### label?

```ts
label?: string;
```

What this run IS, in a line a person reads — `"call the plumber, due 5 PM"`.

A snapshot says which workflow a run belongs to, when it started, its key
and where it is, and nothing about which of a dozen `remind` runs this one
is: the input is not on a snapshot and a run's progress lines are not
durable. So a page listing a household's running tasks had to keep a table
of its own beside the runs, written by the tool that started each one and
joined back on `runId` — a second store that a failed write left out of
step with the first. This is that column, kept WITH the run: it is written
by the same statement that creates the run, so it is on every snapshot
(`get`, `find`, `recent`, `GET /workflows/runs`) whichever journal the
deployment has, and it expires when the run does.

Normalized, never refused — a label is a courtesy to a reader, and failing a
`start` over one would lose the work: control characters become spaces, the
text is trimmed and cut at `MAX_WORKFLOW_RUN_LABEL_CHARS` (200), and what is
left empty means no label. Set once, at start; there is no way to change it.

##### meta?

```ts
meta?: WorkflowRunMeta;
```

A SMALL record of what this run is about, kept WITH the run and returned on
every snapshot as `WorkflowRunBase.meta` — `{ text: "call the plumber",
dueAt: 1767283200000 }`.

The run's `input` is not on a snapshot, so a tool that lists or cancels runs
("which reminders do I have?") had nothing structured to read back and
encoded it into `label` to parse out again. `meta` is that data, chosen by
the author: separate from `input` deliberately, so what becomes readable is
a decision rather than everything the body was handed.

**Readable by anything that can list the run** — `ctx.workflows`
(`get`, `find`, `recent`, `findByKey`), the workflow HTTP API's run routes
and so a page, and `clientRunsRoutes`' rows. Never put a secret in it.

Flat: values are strings, finite numbers, booleans or `null`. At most 16
keys and 2 KB serialized as JSON; anything else makes `start` REJECT (unlike
`label`, which is normalized — structured data cut short would be wrong
rather than shorter). An empty record means no meta. Set once, at start.

##### notify?

```ts
notify?: boolean | string;
```

Have the agent SAY SOMETHING when this run finishes, without being asked.

`true` takes the default instruction ("tell the caller the result, briefly,
in your own words"); a string replaces it. Either way the agent takes an
ordinary interruptible turn built from the run's own output — the model
writes the sentence, because it is the only thing that knows what the
caller has already heard.

**This is what makes "I'll let you know" true.** A voice tool that starts
durable work answers the turn immediately and the work lands minutes later
with no turn to land in, so before this the caller had to think to ask
again — and an agent that had promised an update never gave one.

Two limits, both by construction. It reaches the session that STARTED the
run and only while that session is alive: a run outlives the call, and an
announcement into a call that has ended is nobody's. And it needs a
transport that can take an unprompted turn — pipeline mode can, S2S has no
such verb, so on an S2S agent this is a logged no-op rather than an error.
Both are why `key` stays the durable handle: the next call finds the run.

***

### StreamOptions

```ts
type StreamOptions = {
  namespace?: string;
  startIndex?: number;
};
```

**`Input`**

Options for `WorkflowClient.stream`.

#### Properties

##### namespace?

```ts
namespace?: string;
```

Which of the run's streams to read. A run may keep several — `getWritable`
takes the same option — so a workflow can separate, say, progress from log
output. Omitted, this is the run's default stream.

##### startIndex?

```ts
startIndex?: number;
```

Chunk index to start from, 0-based and INCLUSIVE — the chunk at this index
is the first one you receive. Negative counts back from the end (`-3` reads
the last three), which is what a reconnecting reader wants when it does not
know how far it got.

Defaults to 0 — the whole stream from the beginning, since chunks are
retained with the run rather than being live-only. `0` and an omitted value
are the same request, which is what makes a cursor safe to send
unconditionally: a reader that has consumed `n` chunks passes `n` and
receives exactly what it has not seen, with no special case for `n === 0`.

**Inclusive is a decision, not a description**, and the alternative shipped
briefly. An EXCLUSIVE floor ("what came after the index I last saw") reads
naturally for a poll loop and cannot be spelled here: the cursor before
chunk 0 is `-1`, and `-1` already means "the last chunk alone". So it forces
every caller to special-case its own origin into an omitted parameter, and
the off-by-one at that boundary is what a default `followOutput` was losing
— the first progress line of every run.

***

### TerminalWorkflowRun

```ts
type TerminalWorkflowRun<R = unknown> = Extract<WorkflowRunSnapshot<R>, {
  status: "completed" | "failed" | "cancelled";
}>;
```

A run in a status nothing will change again.

#### Type Parameters

##### R

`R` = `unknown`

***

### UploadBody

```ts
type UploadBody = Blob | ArrayBuffer | ArrayBufferView | string;
```

What an upload call accepts as the file's bytes.

***

### UploadOptions

```ts
type UploadOptions = {
  name?: string;
  onProgress?: (progress: UploadProgress) => void;
  parallel?: UploadParallelOption;
  resume?: boolean;
  signal?: AbortSignal;
  type?: string;
};
```

**`Input`**

Options for an upload.

#### Properties

##### name?

```ts
name?: string;
```

Filename to store. Defaults to a `File`'s own `name`, else `""`.

##### onProgress?

```ts
onProgress?: (progress: UploadProgress) => void;
```

Called as the bytes leave, so a page can draw a progress bar over the one
call on this surface slow enough to need one.

It fires at least twice: once at `0` before anything is sent, so a bar
exists from the moment the request leaves rather than from whenever the
first chunk clears, and once at the end, so a bar cannot be left stopped
short of full by a transport whose last chunk report raced the response.

**Asking for it changes the transport, and only where that is possible.**
See this module's doc: byte-level progress means `XMLHttpRequest`, and where
there is none (Node, a worker without it) the call stays on `fetch` and the
reports degrade to the two ends — sending, then sent. Nothing else differs:
same URL, same headers, same failures.

###### Parameters

###### progress

[`UploadProgress`](#uploadprogress)

###### Returns

`void`

##### parallel?

```ts
parallel?: UploadParallelOption;
```

Cut the file up and send the pieces at once, instead of in one request.

**On by default.** `false` opts out, `{ partBytes, concurrency }` tunes it.
What it buys is the difference between one connection's throughput and the
link's: a single request is bounded by its congestion window over the
round-trip time, so the further away the agent is the smaller a fraction of
the available bandwidth one request can use, and a recording is exactly the
body big enough for that to be the wait a person is sitting through. It is
also the only path here that can RETRY — see `partsSettings` for why the
single-request writers cannot.

It degrades rather than failing: a body that cannot be cut by byte (a
string), a file that fits in one part, or an agent deployed before the
`/parts` routes existed all send the file the ordinary way instead. So the
default does nothing where it would not have helped, and opting out is for a
caller who knows something about their own link that this does not.
`workflow-upload-parts.ts` carries the rest.

##### resume?

```ts
resume?: boolean;
```

Continue an upload already begun under this id, sending only the windows that
are missing.

What it buys is the difference between resuming a recording and starting it
over. Without it a second attempt at an id is REFUSED — which is the rule that
makes a caller-chosen id safe, since nothing else stops one upload writing into
another's — so this is how a caller says the id is its own.

**A transient failure needs no flag: this call re-enters itself.** A round
that fails for a reason that looks like an outage is retried with the resume
already set, up to `UPLOAD_RESUME_ATTEMPTS` (see `_upload-resume.ts`, which
carries what "looks like an outage" excludes). So this option is for a
SEPARATE call against an id the caller already owns — the round after a pause,
a second submit of a form the person interrupted — and not for retrying.

Only the parts path can do it, and the store is what makes it safe: a part's
rows are keyed by the offset it starts at, so re-sending one is writing the
same bytes to the same place. The windows already stored come from
`UploadInfo.ranges`, and an agent too old to report them re-sends the whole
file rather than leaving a hole.

The bytes must be the SAME FILE. Nothing here can check that — the id is a
capability and the offsets are the caller's contract — so a resume with a
different file is a corrupted upload only its owner can read.

##### signal?

```ts
signal?: AbortSignal;
```

Abort the upload. Its own option rather than the client's `timeoutMs`,
which is sized for a JSON round trip: a large file legitimately takes
minutes, and a deadline that cannot tell those apart cancels the one thing
on this surface that is expensive to redo.

##### type?

```ts
type?: string;
```

MIME type to store. Defaults to a `Blob`'s own `type`, else octet-stream.

***

### UploadParallelOption

```ts
type UploadParallelOption = boolean | UploadPartsOptions;
```

What [UploadOptions.parallel](#parallel) accepts: `true` for the defaults, or the
settings to tune them.

***

### UploadPartsOptions

```ts
type UploadPartsOptions = {
  concurrency?: number;
  partBytes?: number;
};
```

**`Input`**

How a caller tunes the fan-out.

Both fields have defaults sized on the constants' own reasoning, and a caller
that just wants the speed passes `parallel: true` and never sees this type.

#### Properties

##### concurrency?

```ts
concurrency?: number;
```

Parts in flight at once. Defaults to 4 (`UPLOAD_PART_CONCURRENCY`).

##### partBytes?

```ts
partBytes?: number;
```

Bytes per part. Defaults to 8 MiB (`UPLOAD_PART_BYTES`).

Rounded UP to a whole number of `UPLOAD_CHUNK_BYTES`, because a part starts at
a chunk boundary in the store and a size that is not a multiple of one would
put the next part's start inside a stored chunk.

***

### UploadProgress

```ts
type UploadProgress = {
  fraction: number | undefined;
  loaded: number;
  total: number | undefined;
};
```

**`Sealed`**

How far an upload has got, as [UploadOptions.onProgress](#onprogress) reports it.

#### Properties

##### fraction

```ts
fraction: number | undefined;
```

`loaded / total`, clamped to `0..1` — the number a bar's width IS, so no
caller divides and none has to guard the zero-byte body that would divide
to `NaN` and render as a bar of no width labelled `NaN%`.

Undefined exactly when [UploadProgress.total](#total) is.

##### loaded

```ts
loaded: number;
```

Bytes handed to the network so far.

##### total

```ts
total: number | undefined;
```

The body's size, when it is knowable. Undefined for a body whose length the
transport cannot state up front, which is the case a bar has to render as
indeterminate rather than as empty.

***

### UploadRef

```ts
type UploadRef = {
  complete: boolean;
  id: string;
  name: string;
  size: number;
  type: string;
  url: string;
};
```

**`Sealed`**

A stored upload, as `WorkflowApi.upload` resolves it.

#### Properties

##### complete

```ts
complete: boolean;
```

Whether every byte is in — always true for a call that resolved.

##### id

```ts
id: string;
```

The handle a run input carries.

##### name

```ts
name: string;
```

Filename as stored.

##### size

```ts
size: number;
```

Size in bytes.

##### type

```ts
type: string;
```

MIME type as stored.

##### url

```ts
url: string;
```

Absolute URL the bytes can be read back from, `Range` included.

***

### WakeUpOptions

```ts
type WakeUpOptions = {
  correlationIds?: string[];
};
```

**`Input`**

Options for `WorkflowClient.wakeUp`.

#### Properties

##### correlationIds?

```ts
correlationIds?: string[];
```

Interrupt only the `sleep()` calls carrying these correlation ids. Omitted,
every pending sleep in the run is interrupted, which is what a "do it now"
button means.

***

### WorkflowApi

```ts
type WorkflowApi = {
  cancel(runId: string, options?: WorkflowApiCallOptions): Promise<boolean>;
  download(id: string, options?: WorkflowApiCallOptions): Promise<Blob>;
  find(workflow: string, key: string, options?: WorkflowRunListOptions): Promise<WorkflowRunSnapshot[]>;
  follow(runId: string, options?: WorkflowApiCallOptions): AsyncIterable<WorkflowRunSnapshot>;
  followOutput(runId: string, options?: WorkflowFollowOutputOptions): AsyncIterable<unknown>;
  get(runId: string, options?: WorkflowGetOptions): Promise<WorkflowRunSnapshot | undefined>;
  list(options?: WorkflowApiCallOptions): Promise<WorkflowSummary[]>;
  recent(workflow: string, options?: WorkflowRunListOptions): Promise<WorkflowRunSnapshot[]>;
  start(workflow: string, input?: unknown, options?: WorkflowStartOptions): Promise<string>;
  startAndWait(workflow: string, input?: unknown, options?: WorkflowStartAndWaitOptions): Promise<WorkflowRunSnapshot>;
  streamOutput(runId: string, options?: WorkflowStreamOutputOptions): Promise<Response>;
  upload(file: UploadBody, options?: UploadOptions): Promise<UploadRef>;
  uploadInfo(id: string, options?: WorkflowApiCallOptions): Promise<UploadRecord>;
  uploadStream(id: string, file: UploadBody, options?: UploadOptions): Promise<UploadRef>;
  wake(runId: string, options?: WakeUpOptions & WorkflowApiCallOptions): Promise<number>;
  watch(runId: string, signal?: AbortSignal): Promise<Response>;
};
```

**`Sealed`**

The calls the API offers — one method per route, and nothing beyond them.

The width is the constraint: a route needing more than a tool can do is the
signal to add a `WorkflowClient` method server-side, never to grow this
into an engine with reads of its own: this surface dispatches, it does not
query.

#### Methods

##### cancel()

```ts
cancel(runId: string, options?: WorkflowApiCallOptions): Promise<boolean>;
```

Stop a run, resolving whether this call is what ended it. A run that had
already finished answers false rather than failing — two tabs pressing Stop
is ordinary.

###### Parameters

###### runId

`string`

###### options?

[`WorkflowApiCallOptions`](#workflowapicalloptions)

###### Returns

`Promise`\<`boolean`\>

##### download()

```ts
download(id: string, options?: WorkflowApiCallOptions): Promise<Blob>;
```

Read an upload's BYTES, as a `Blob` — the other end of a run that PRODUCED
a file (`stepWriteUpload` stores it, the output carries the id). A `Blob`
rather than a URL because the byte route takes the same bearer every route
here does and neither `<audio src>` nor `<a href>` can send one;
`downloadUpload` carries the rest.

###### Parameters

###### id

`string`

###### options?

[`WorkflowApiCallOptions`](#workflowapicalloptions)

###### Returns

`Promise`\<`Blob`\>

##### find()

```ts
find(
   workflow: string, 
   key: string, 
   options?: WorkflowRunListOptions
): Promise<WorkflowRunSnapshot[]>;
```

Runs of `workflow` started with `key`, newest first.

###### Parameters

###### workflow

`string`

###### key

`string`

###### options?

[`WorkflowRunListOptions`](#workflowrunlistoptions)

###### Returns

`Promise`\<[`WorkflowRunSnapshot`](#workflowrunsnapshot)[]\>

##### follow()

```ts
follow(runId: string, options?: WorkflowApiCallOptions): AsyncIterable<WorkflowRunSnapshot>;
```

Every snapshot of a run, until it settles — the call `watch` is the raw
material for.

```ts
import { createAgentClient } from "@alexkroman1/aai/workflow-api";

const agent = createAgentClient({ baseUrl: "https://agents.example/my-agent" });
for await (const run of agent.follow("wrun_1")) console.log(run.status);
```

The last value is the TERMINAL snapshot, and reaching it is what ends the
iteration, so a caller that only wants the answer keeps the last one it saw.
The two protocol rules a hand-written loop gets wrong are honoured inside:
the stream hands the client back with an `idle` frame after its own duration
cap (a run may sleep for hours) and this re-opens, and a stream that ends
with the run unsettled THROWS rather than looking like a run that finished.

There is no polling fallback, deliberately — an agent that does not serve
the route fails here with its own sentence, and a caller who wants to poll
instead is the caller [WorkflowApi.watch](#watch) exists for.

###### Parameters

###### runId

`string`

###### options?

[`WorkflowApiCallOptions`](#workflowapicalloptions)

###### Returns

`AsyncIterable`\<[`WorkflowRunSnapshot`](#workflowrunsnapshot)\>

##### followOutput()

```ts
followOutput(runId: string, options?: WorkflowFollowOutputOptions): AsyncIterable<unknown>;
```

Everything a run WRITES, in order, until it settles.

```ts
import { createAgentClient } from "@alexkroman1/aai/workflow-api";

const agent = createAgentClient({ baseUrl: "https://agents.example/my-agent" });
for await (const chunk of agent.followOutput("wrun_1")) console.log(chunk);
```

One read of the route is bounded by the tail it saw, so this re-opens from
the next unread chunk until the run is finished — which is the rule that
makes a single `for await` cover a live run's whole log. Chunks are retained
with the run, so it is a replay as much as a tail and starts at the
beginning by default; `fromIndex` is ABSOLUTE, and the raw route's negative
"last N" form is left on [WorkflowApi.streamOutput](#streamoutput) because it names
no position a re-open could resume from.

###### Parameters

###### runId

`string`

###### options?

[`WorkflowFollowOutputOptions`](#workflowfollowoutputoptions)

###### Returns

`AsyncIterable`\<`unknown`\>

##### get()

```ts
get(runId: string, options?: WorkflowGetOptions): Promise<WorkflowRunSnapshot | undefined>;
```

Read a run's state. Resolves undefined for an unknown id.

Deliberately NOT generic on the output, even though a caller wants it typed:
a generic METHOD has to be implemented generically, which would make every
test double and every hand-written stub of this client generic too. The type
parameter belongs on whatever a caller states its expectation with —
`useWorkflowRun<R>` in the browser client, or a cast at the one place a
script reads `output`.

###### Parameters

###### runId

`string`

###### options?

[`WorkflowGetOptions`](#workflowgetoptions)

###### Returns

`Promise`\<[`WorkflowRunSnapshot`](#workflowrunsnapshot) \| `undefined`\>

##### list()

```ts
list(options?: WorkflowApiCallOptions): Promise<WorkflowSummary[]>;
```

Declared workflows: name, description, and the input schema to render.

###### Parameters

###### options?

[`WorkflowApiCallOptions`](#workflowapicalloptions)

###### Returns

`Promise`\<[`WorkflowSummary`](#workflowsummary)[]\>

##### recent()

```ts
recent(workflow: string, options?: WorkflowRunListOptions): Promise<WorkflowRunSnapshot[]>;
```

Runs of `workflow`, newest first, whatever key they carry.

The operator's read where [WorkflowApi.find](#find) is the app's — a console
has no correlation key to ask about, and most runs carry none (a page holds
its own `runId`). Two methods rather than one nullable key, so a caller
meaning "this user's runs" cannot silently widen to every user's.

###### Parameters

###### workflow

`string`

###### options?

[`WorkflowRunListOptions`](#workflowrunlistoptions)

###### Returns

`Promise`\<[`WorkflowRunSnapshot`](#workflowrunsnapshot)[]\>

##### start()

```ts
start(
   workflow: string, 
   input?: unknown, 
   options?: WorkflowStartOptions
): Promise<string>;
```

Start a run and resolve its id WITHOUT waiting for it — the point of the
mechanism. Rejects when the name is not declared or the input fails the
workflow's schema, both of which are 400s carrying the reason.

`key` is a correlation handle the caller chooses, so the run can be found
again later without the id — a signed-in user, an upload, a device. Pass one
when the caller might be gone before the run finishes and you would rather
look it up than remember the id.

###### Parameters

###### workflow

`string`

###### input?

`unknown`

###### options?

[`WorkflowStartOptions`](#workflowstartoptions)

###### Returns

`Promise`\<`string`\>

##### startAndWait()

```ts
startAndWait(
   workflow: string, 
   input?: unknown, 
   options?: WorkflowStartAndWaitOptions
): Promise<WorkflowRunSnapshot>;
```

Start a run and resolve the FINISHED one — the synchronous call.

What a form or a shell script wants, and what [WorkflowApi.start](#start)
deliberately is not: one request in, one result out, with no watch to wire
up. The agent holds the request open until the run settles or its own budget
expires, so a run that is still going when the wait runs out resolves
NON-terminal — check `isTerminal`, or keep the id and read it back later.

`wait` is clamped to `MAX_WORKFLOW_WAIT_MS` at both ends, by the same
function, so this can never be waiting on a request the agent already
answered.

###### Parameters

###### workflow

`string`

###### input?

`unknown`

###### options?

[`WorkflowStartAndWaitOptions`](#workflowstartandwaitoptions)

###### Returns

`Promise`\<[`WorkflowRunSnapshot`](#workflowrunsnapshot)\>

##### streamOutput()

```ts
streamOutput(runId: string, options?: WorkflowStreamOutputOptions): Promise<Response>;
```

Open a server-sent-event stream of what the run has WRITTEN — its progress,
as opposed to [WorkflowApi.watch](#watch)'s status transitions.

Resolves the raw `Response` for the same reason `watch` does: an agent
deployed before this route existed answers 404, which a caller has to be able
to see rather than have raised at it. Frames are `chunk` then `done`.

Chunks are retained with the run, so this is a replay as much as a live tail:
a caller that reloads gets the whole stream by default, and `startIndex`
(negative counts back from the end) is for a reader resuming from a known
position.

###### Parameters

###### runId

`string`

###### options?

[`WorkflowStreamOutputOptions`](#workflowstreamoutputoptions)

###### Returns

`Promise`\<`Response`\>

##### upload()

```ts
upload(file: UploadBody, options?: UploadOptions): Promise<UploadRef>;
```

Store a file and resolve the handle a run input carries.

The other half of `WorkflowDef.uploads`: a workflow's input is journaled and
replayed on every resume, so bytes may not travel in it — they go here once,
and the run carries [UploadRef.id](#id), which a step reads windows of with
`stepReadUpload`.

A `File` from an `<input type="file">` needs no second argument: its own
`name` and `type` are what get stored. Anything else — a `Blob`, a
`Uint8Array` — should name the file it is, since a step's failure messages
and the download link are all the name it will ever have.

One request for the whole body, so a file past `MAX_WORKFLOW_UPLOAD_BYTES` is
a 413 rather than a truncation; [UploadOptions.onProgress](#onprogress) draws a bar.
`{ parallel: true }` sends it as concurrent parts instead, which is what a
recording over a long link wants — see [UploadOptions.parallel](#parallel).

###### Parameters

###### file

[`UploadBody`](#uploadbody)

###### options?

[`UploadOptions`](#uploadoptions)

###### Returns

`Promise`\<[`UploadRef`](#uploadref)\>

##### uploadInfo()

```ts
uploadInfo(id: string, options?: WorkflowApiCallOptions): Promise<UploadRecord>;
```

Read an upload's record: its name, how much has ARRIVED, and `complete`.

What a page watches a streamed upload with. `complete` is the field to branch
on — a `size` that stopped growing means only that nothing arrived recently,
which a slow link and a dead client both produce.

###### Parameters

###### id

`string`

###### options?

[`WorkflowApiCallOptions`](#workflowapicalloptions)

###### Returns

`Promise`\<[`UploadRecord`](step.md#uploadrecord)\>

##### uploadStream()

```ts
uploadStream(
   id: string, 
   file: UploadBody, 
   options?: UploadOptions
): Promise<UploadRef>;
```

Store a file under an id YOU chose, so a run can start before it is all in.

The counterpart of [WorkflowApi.upload](#upload), and the difference is the order
it makes possible: `upload` answers with an id once the last byte is stored, so
a run that needs the id in its input has to wait for the whole upload. Here the
caller already has the id.

`id` must be 1-64 characters of letters, digits, `-` and `_` (a
`crypto.randomUUID()` qualifies) and must not already exist — a second call on
one id is a 409, never an append.

`{ parallel: true }` applies here too, and composes with the ORDER this method
exists for: the run reads the contiguous prefix as the parts fill it in,
exactly as it reads a single streaming `PUT`.

###### Parameters

###### id

`string`

###### file

[`UploadBody`](#uploadbody)

###### options?

[`UploadOptions`](#uploadoptions)

###### Returns

`Promise`\<[`UploadRef`](#uploadref)\>

##### wake()

```ts
wake(runId: string, options?: WakeUpOptions & WorkflowApiCallOptions): Promise<number>;
```

End a run's `sleep()` early, resolving how many pending sleeps were
interrupted.

`0` is an answer, not a failure — the run finished, was never sleeping, or is
gone. Same shape as [WorkflowApi.cancel](#cancel) answering false, and for the
same reason: two tabs pressing "send it now" is ordinary.

[WakeUpOptions.correlationIds](#correlationids) narrows it to the waits declared with
those ids, which is the same bag `ctx.workflows.wakeUp` takes and reaches the
route's repeatable `?correlationId=`. Reach for it when the caller means one
particular wait rather than "everything this run is waiting on" — and note it
is the ONLY spelling that can end a hook's approval deadline, since a bare
wake deliberately cannot (the journal filters a `hookTimeout` out of one).

An id that is blank, or longer than 256 characters, REJECTS here without a
request being sent. The route answers 400 for both, and there is nothing a
caller can do with that answer that it could not do with a rejection it never
had to make a round trip for.

###### Parameters

###### runId

`string`

###### options?

[`WakeUpOptions`](#wakeupoptions) & [`WorkflowApiCallOptions`](#workflowapicalloptions)

###### Returns

`Promise`\<`number`\>

##### watch()

```ts
watch(runId: string, signal?: AbortSignal): Promise<Response>;
```

Open a server-sent-event stream of one run's state.

Resolves the raw `Response` rather than parsed frames, because what a caller
needs to decide first is whether the agent SERVES this at all — an older
deploy answers 404 and the caller falls back to polling, which is a normal
path rather than an error.

###### Parameters

###### runId

`string`

###### signal?

`AbortSignal`

###### Returns

`Promise`\<`Response`\>

***

### WorkflowApiCallOptions

```ts
type WorkflowApiCallOptions = {
  signal?: AbortSignal;
};
```

**`Input`**

What every [WorkflowApi](#workflowapi) call takes: an abort signal, and nothing else.

#### Properties

##### signal?

```ts
signal?: AbortSignal;
```

***

### WorkflowApiClientOptions

```ts
type WorkflowApiClientOptions = {
  baseUrl: string;
  timeoutMs?: number;
  token?: string;
};
```

**`Input`**

What a client needs to know: which agent, on whose authority, and for how
long.

#### Properties

##### baseUrl

```ts
baseUrl: string;
```

The AGENT's base URL — `https://agents.example/my-agent`, with or without a
trailing slash. `WORKFLOW_API_PREFIX` is resolved under it, so a
caller never spells the prefix and the three call sites that used to
concatenate it cannot drift.

Required, and deliberately: `location` does not exist in this half of the
SDK, so "the page's own origin" is a browser default and belongs with the
browser client (`createWorkflowApi` in `@alexkroman1/aai-ui`).

##### timeoutMs?

```ts
timeoutMs?: number;
```

Per-request deadline, in ms. Absent means none, which is what a page with
its own retry loop wants.

Worth setting for anything a human is waiting on, because **a hung request
is not a failure**: `fetch` carries no timeout of its own, so a request
issued while the platform is restarting or saturated never settles and no
error path, retry, or backoff ever runs. The one thing it must not bound is
the event stream — a healthy SSE connection IS a request that stays open and
says nothing for minutes — so [WorkflowApi.watch](#watch) is exempt, and the
two waiting paths get the run's own `wait` budget added on top rather than
being cut in the middle of a wait the agent agreed to.

##### token?

```ts
token?: string;
```

Bearer for an agent whose operator set `AAI_WORKFLOW_API_TOKEN`.

A page served to the public has nothing to put here and should not — it
would be readable in the bundle. This is for a programmatic caller: a
script, a cron job, `aai workflow --token`.

`| undefined` is explicit, and that is the whole point of it: under
`exactOptionalPropertyTypes` — which this repo and the scaffold both set —
`token?: string` REFUSES `token: process.env.AAI_WORKFLOW_API_TOKEN`, which
is the one line every caller writes. Absent and present-and-undefined mean
the same thing here (no bearer), so the type says so rather than making a
reader reach for a `!` or a conditional spread.

***

### WorkflowAppLike

```ts
type WorkflowAppLike = {
  workflows?: Readonly<Record<string, AnyWorkflowDef>>;
};
```

**`Input`**

An agent with a `workflows` map — what `agent({ workflows })` and
`workflowApp()` return, and what the agent form of the workflow hooks and of
`runWorkflow` is parameterized by (`useWorkflowSubmit<typeof
agentDef>("digest")`, `runWorkflow(agentDef, "digest", input)`).

#### Properties

##### workflows?

```ts
readonly workflows?: Readonly<Record<string, AnyWorkflowDef>>;
```

***

### WorkflowBody

```ts
type WorkflowBody<I = unknown, R = unknown> = (input: I, ctx: WorkflowContext) => Promise<R> | R;
```

A workflow body: an ordinary async function of its input and a
[WorkflowContext](index.md#workflowcontext).

**There is no `workflowId` any more, and its absence is the point.** Under the
Workflow DevKit this type carried one, attached by a compile-time transform, and
`start()` read it — so a body that the bundler plugin had not reached looked
perfectly valid at the declaration site and failed at the first `start()` with
`MISSING_WORKFLOW_ID`. An agent that builds, deploys, boots and answers the
phone but cannot start a run is a bad failure to design in. A workflow is now
identified by the key it is declared under in `agent({ workflows })`, which
cannot go missing because the declaration IS the registration.

The body is REPLAYED — see [WorkflowContext](index.md#workflowcontext) for what that forbids.

#### Type Parameters

##### I

`I` = `unknown`

The body's validated input.

##### R

`R` = `unknown`

What the body returns.

#### Parameters

##### input

`I`

##### ctx

[`WorkflowContext`](index.md#workflowcontext)

#### Returns

`Promise`\<`R`\> \| `R`

***

### WorkflowDefOf

```ts
type WorkflowDefOf<App, Name extends string> = WorkflowsOf<App>[Name & keyof WorkflowsOf<App>];
```

The def `App` declares under `Name` — what the agent form of a hook derives
its input and output from: `WorkflowOutputOf<WorkflowDefOf<App, Name>>`.

With `Name` the whole [WorkflowNameOf](#workflownameof) union it is the union of the
agent's defs, so an app with ONE workflow — most of them — gets exactly that
workflow's types from `<typeof agentDef>` alone, and an app with several
names the one it means as a second type argument:
`useWorkflowSubmit<typeof agentDef, "digest">("digest")`.

#### Type Parameters

##### App

`App`

##### Name

`Name` *extends* `string`

***

### WorkflowFollowOutputOptions

```ts
type WorkflowFollowOutputOptions = {
  fromIndex?: number;
  namespace?: string;
  signal?: AbortSignal;
};
```

**`Input`**

[WorkflowApi.followOutput](#followoutput)'s options: which channel, from which chunk.

#### Properties

##### fromIndex?

```ts
fromIndex?: number;
```

##### namespace?

```ts
namespace?: string;
```

##### signal?

```ts
signal?: AbortSignal;
```

***

### WorkflowGetOptions

```ts
type WorkflowGetOptions = {
  signal?: AbortSignal;
  wait?: number;
};
```

**`Input`**

[WorkflowApi.get](#get)'s options: an optional `wait` for the run to settle.

#### Properties

##### signal?

```ts
signal?: AbortSignal;
```

##### wait?

```ts
wait?: number;
```

***

### WorkflowNameOf

```ts
type WorkflowNameOf<App> = [WorkflowsOf<App>] extends [never] ? never : keyof WorkflowsOf<App> & string;
```

The names `App` declares under `workflows` — the literal union a page passes
to `useWorkflowSubmit<typeof agentDef>(…)`, `useWorkflowStream`,
`useWorkflowRuns` and `<WorkflowFields>`, and a spec to `runWorkflow`.

`never` for a type with no `workflows` map (a def, an unrelated object), so
the agent form of each overloaded hook declines it and the def form is tried.
The `[T] extends [never]` guard is load-bearing: `keyof never` is every key.

#### Type Parameters

##### App

`App`

***

### WorkflowRunBase

```ts
type WorkflowRunBase = {
  createdAt: number;
  key?: string;
  label?: string;
  meta?: WorkflowRunMeta;
  runId: string;
  settledAt?: number;
  startedAt?: number;
  workflow: string;
};
```

**`Sealed`**

Fields every [WorkflowRunSnapshot](#workflowrunsnapshot) member carries, whatever its status.

Exported because it is part of a public type's shape: `WorkflowRunSnapshot`
intersects it into every member, so TypeDoc's `treatWarningsAsErrors` fails the
docs build for a type "referenced by a public signature but not exported" —
which is the rule working, not an inconvenience. Keeping the alias rather than
inlining the fields five times is what makes a field added here reach every
status at once.

#### Properties

##### createdAt

```ts
createdAt: number;
```

When the run was created, as epoch ms.

##### key?

```ts
key?: string;
```

The correlation key [WorkflowClient.start](index.md#start-2) was given, when it was given one.

##### label?

```ts
label?: string;
```

What the run is, as [WorkflowClient.start](index.md#start-2) was told in
`StartOptions.label` — normalized, and absent when it was given none.

##### meta?

```ts
meta?: WorkflowRunMeta;
```

What [WorkflowClient.start](index.md#start-2) was told in `StartOptions.meta` — the
small, flat record the author chose to keep READABLE on the run — and
absent when it was given none.

Visible to everything that can list the run: tool code, the workflow HTTP
API's run routes (`GET /workflows/runs`), and so a page, and
`clientRunsRoutes`' rows. Put in it only what those readers may see.

##### runId

```ts
runId: string;
```

##### settledAt?

```ts
settledAt?: number;
```

When the run reached its terminal status, as epoch ms — `completed`,
`failed` or `cancelled`. Absent on a live run, and absent on the journals
[WorkflowRunBase.startedAt](#startedat) names.

##### startedAt?

```ts
startedAt?: number;
```

When the run's FIRST delivery began walking the body, as epoch ms.

`createdAt` is when `start` wrote the record; the gap between the two is
queue latency, which is a different question from how long the run took.
Absent while the run is still `pending`, and on a journal that does not
record it — the self-hosted Postgres journal and the platform's carry no
column for it yet, so a page reads it as a courtesy rather than a promise.

##### workflow

```ts
workflow: string;
```

Key the workflow is declared under in `agent({ workflows })`.

***

### WorkflowRunListOptions

```ts
type WorkflowRunListOptions = {
  limit?: number;
  signal?: AbortSignal;
};
```

**`Input`**

[WorkflowApi.find](#find) and [WorkflowApi.recent](#recent)'s options: how many
runs to answer.

#### Properties

##### limit?

```ts
limit?: number;
```

##### signal?

```ts
signal?: AbortSignal;
```

***

### WorkflowRunMeta

```ts
type WorkflowRunMeta = Readonly<Record<string, string | number | boolean | null>>;
```

A run's author-chosen, READABLE metadata — `StartOptions.meta`, returned on
every snapshot as [WorkflowRunBase.meta](#meta-1).

Flat on purpose: string, number, boolean or `null` values only, so it
round-trips through every journal unchanged and a reader never has to guess
what a nested value was. At most 16 keys, and at most 2 KB as JSON.

***

### WorkflowRunSnapshot

```ts
type WorkflowRunSnapshot<R = unknown> = 
  | WorkflowRunBase & {
  status: "pending" | "running";
}
  | WorkflowRunBase & {
  output: R;
  status: "completed";
}
  | WorkflowRunBase & {
  error: string;
  status: "failed";
}
  | WorkflowRunBase & {
  status: "cancelled";
};
```

A run's observable state, as [WorkflowClient.get](index.md#get-1) returns it.

**Discriminated on `status`**, so the field a status defines is present
exactly when that status holds: narrowing to `"completed"` gives a
non-optional `output`, and to `"failed"` a non-optional `error`. A flat object
with optional fields makes every consumer pay a cast — a page rendering a
result would write `run.status === "completed" ? (run.output as Out) :
undefined`, re-asserting by hand both halves of what the type can say.

#### Type Parameters

##### R

`R` = `unknown`

The workflow's own return type, when the caller named the
  workflow (see [WorkflowDef](index.md#workflowdef)); `unknown` otherwise.

***

### WorkflowRunStatus

```ts
type WorkflowRunStatus = "pending" | "running" | "completed" | "failed" | "cancelled";
```

Lifecycle of one workflow run.

- `pending` — created, not yet picked up by the queue.
- `running` — executing, or suspended at a `sleep`/hook waiting to resume.
- `completed` / `failed` / `cancelled` — terminal.

***

### WorkflowsOf

```ts
type WorkflowsOf<App> = App extends {
  workflows?: infer W;
} ? Extract<W, Record<string, unknown>> : never;
```

The `workflows` map of an app def, or `never` when it declares none — the
reading [WorkflowNameOf](#workflownameof) and [WorkflowDefOf](#workflowdefof) are spelled in.
`Extract` rather than `NonNullable`: an absent key infers `unknown`, which
`NonNullable` would keep.

#### Type Parameters

##### App

`App`

***

### WorkflowStartAndWaitOptions

```ts
type WorkflowStartAndWaitOptions = {
  key?: string;
  signal?: AbortSignal;
  wait?: number;
};
```

**`Input`**

[WorkflowApi.startAndWait](#startandwait)'s options: [WorkflowStartOptions](#workflowstartoptions) plus
the `wait` budget, clamped to `MAX_WORKFLOW_WAIT_MS` at both ends.

#### Properties

##### key?

```ts
key?: string;
```

##### signal?

```ts
signal?: AbortSignal;
```

##### wait?

```ts
wait?: number;
```

***

### WorkflowStartOptions

```ts
type WorkflowStartOptions = {
  key?: string;
  signal?: AbortSignal;
};
```

**`Input`**

[WorkflowApi.start](#start)'s options — a correlation `key` and a signal.

**Not `StartOptions`**, which is the same verb one side over:
`ctx.workflows.start` takes `{ key, notify }` from a TOOL, where `notify`
has a session to speak into. A caller outside the agent has none, so this
one carries `signal` where that one carries `notify`; the two share only
`key`, and its meaning.

#### Properties

##### key?

```ts
key?: string;
```

##### signal?

```ts
signal?: AbortSignal;
```

***

### WorkflowStreamOutputOptions

```ts
type WorkflowStreamOutputOptions = {
  namespace?: string;
  signal?: AbortSignal;
  startIndex?: number;
};
```

**`Input`**

[WorkflowApi.streamOutput](#streamoutput)'s options: which channel, from which chunk.

#### Properties

##### namespace?

```ts
namespace?: string;
```

##### signal?

```ts
signal?: AbortSignal;
```

##### startIndex?

```ts
startIndex?: number;
```

***

### WorkflowSummary

```ts
type WorkflowSummary = {
  description?: string;
  inputSchema?: unknown;
  name: string;
  outputSchema?: unknown;
  uploads?: readonly string[];
};
```

**`Sealed`**

One declared workflow, as `GET /workflows` lists it.

Here rather than in `host/` because both ends need it and only one of them is
a Node process: the API serves it, and a static page's client renders a form
from it.

#### Properties

##### description?

```ts
description?: string;
```

The workflow's own `description`, when it declared one.

##### inputSchema?

```ts
inputSchema?: unknown;
```

JSON Schema for the run input, when the workflow declared one — what a page
renders its form from. Converted at declaration-listing time rather than
shipped as the Standard Schema itself, because the reader is a browser.

##### name

```ts
name: string;
```

Key the workflow is declared under in `agent({ workflows })`.

##### outputSchema?

```ts
outputSchema?: unknown;
```

JSON Schema for what a completed run answers with, when the workflow
declared an `output` — what a page renders its RESULTS from, the way
`inputSchema` is what it renders its form from.

Converted at declaration-listing time for the same stated reason: the
reader is a browser, and a Standard Schema does not survive the wire.

The two are converted in opposite DIRECTIONS and the asymmetry is not an
oversight — see the converter in the runtime's `workflow-client.ts`. An
input schema is described as what a caller may SEND (a `.default()` field
is optional); an output schema as what the run PRODUCES, which is the
parsed value, where that same field is always present.

##### uploads?

```ts
uploads?: readonly string[];
```

Input properties that carry an upload id — see `WorkflowDef.uploads`.

Served alongside the schema because a form is rendered from BOTH: the schema
says the property is a string, and this says the string is a file the page
has to upload first.

## Variables

### ClientConfigResponseSchema

```ts
const ClientConfigResponseSchema: z.ZodType<ClientConfigResponse>;
```

Body of `GET /client-config`. Unknown fields are stripped, so a response
from an older server still parses.

## References

### DEFAULT\_SIGNAL\_HOLD\_MS

Re-exports [DEFAULT_SIGNAL_HOLD_MS](index.md#default_signal_hold_ms)

***

### describeRun

Re-exports [describeRun](index.md#describerun-2)

***

### PollFirstWait

Re-exports [PollFirstWait](index.md#pollfirstwait)

***

### PollOptions

Re-exports [PollOptions](index.md#polloptions)

***

### PollResult

Re-exports [PollResult](index.md#pollresult)

***

### SleepOptions

Re-exports [SleepOptions](index.md#sleepoptions)

***

### StepOptions

Re-exports [StepOptions](index.md#stepoptions)

***

### StepSchemaOptions

Re-exports [StepSchemaOptions](index.md#stepschemaoptions)

***

### UploadInfo

Re-exports [UploadInfo](step.md#uploadinfo)

***

### UploadRange

Re-exports [UploadRange](step.md#uploadrange)

***

### UploadRecord

Re-exports [UploadRecord](step.md#uploadrecord)

***

### WaitForOptions

Re-exports [WaitForOptions](index.md#waitforoptions)

***

### WaitForSchemaOptions

Re-exports [WaitForSchemaOptions](index.md#waitforschemaoptions)

***

### WorkflowClient

Re-exports [WorkflowClient](index.md#workflowclient)

***

### WorkflowContext

Re-exports [WorkflowContext](index.md#workflowcontext)

***

### WorkflowDeclaration

Re-exports [WorkflowDeclaration](index.md#workflowdeclaration)

***

### WorkflowDef

Re-exports [WorkflowDef](index.md#workflowdef)

***

### WorkflowFailureContext

Re-exports [WorkflowFailureContext](index.md#workflowfailurecontext)

***

### WorkflowFailureHandler

Re-exports [WorkflowFailureHandler](index.md#workflowfailurehandler)

***

### WorkflowFailureHook

Re-exports [WorkflowFailureHook](index.md#workflowfailurehook)

***

### WorkflowInputOf

Re-exports [WorkflowInputOf](index.md#workflowinputof)

***

### WorkflowOutputOf

Re-exports [WorkflowOutputOf](index.md#workflowoutputof)

***

### WorkflowRunOf

Re-exports [WorkflowRunOf](index.md#workflowrunof)

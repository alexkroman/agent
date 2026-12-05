# testing/vitest

`@alexkroman1/aai-runtime/testing/vitest` — the vitest-coupled testing door:
everything that INSTALLS or RESTORES, and the eval suites.

A test file imports from two places: `@alexkroman1/aai-runtime/testing` for
every fake and reader that installs nothing, and this subpath for the rest.
One import serves a unit spec and an eval file alike:

- every installer of `@alexkroman1/aai/testing/vitest` (`installStubGateway`,
  `installStubStepFetch`, `installStubTranscribe`, …), each of which arms a fake
  and restores it with `onTestFinished`;
- everything `@alexkroman1/aai-runtime/eval/vitest` provides — the
  `describeEval` / `describeTextEval` / `describeWorkflowEval` suites, the
  session and the readers, the simulated caller and the judge, and the SDK
  stubs a case composes with.

```ts
// file: tools/look_up.ts
import { tool } from "@alexkroman1/aai";
import { z } from "zod";

export default tool({
  description: "Look an order up",
  inputSchema: z.object({ orderId: z.string() }),
  execute: ({ orderId }) => ({ orderId, status: "shipped" }),
});

// file: agent.eval.test.ts
import agentDef from "virtual:aai/agent";
import { describeEval, expectCalled } from "@alexkroman1/aai-runtime/testing/vitest";
import lookUp from "./tools/look_up.ts";

describeEval(agentDef, (test) => {
  test(
    "looks the order up before answering",
    async ({ session }) => {
      // The claim takes the tool's DEF, matched by the name the agent registered.
      expectCalled(await session.say("where is order W1234?"), lookUp);
    },
    { stubReply: "Order W1234 shipped yesterday." },
  );
});
```

Every name is a re-export of the SAME declaration as its original subpath,
so ownership does not move: the eval names keep their `eval*` capabilities,
the SDK stubs `eval-stubs`, and the other installers `testing-stubs`.
`vitest` is an OPTIONAL peer dependency, and importing this subpath is what
pulls it; `/testing` and `/eval` stay importable without it.

## Functions

### describeAgent()

```ts
function describeAgent<D extends ToolBearingAgent & {
  llm?: unknown;
  name: string;
  stt?: unknown;
  tts?: unknown;
}>(agent: D, define: (run: ToolRunner, agent: D) => void): void;
```

Declare a suite for one deployed agent: the built-in "is deployable" case,
then the body, handed the typed [ToolRunner](../testing.md#toolrunner) for the agent.

Every shipped template's spec opened with the same two things — a
`describe(agentDef.name, …)` whose first case was `expectDeployable(agentDef)`,
and `const run = toolRunner(agentDef)` above it. The deployable case is the
one no agent spec should be without (a config the platform refuses is a spec
measuring nothing), and binding the runner is the line every file repeated.

The body takes vitest's own `test`/`expect` from `vitest` as usual; only the
runner is handed in, so a case reads `run(addItem, { … })` typed by the def
— a tool file's default export, or a speaker's `tools` entry — and gated as
the agent gates it.

#### Type Parameters

##### D

`D` *extends* [`ToolBearingAgent`](../testing.md#toolbearingagent) & \{
  `llm?`: `unknown`;
  `name`: `string`;
  `stt?`: `unknown`;
  `tts?`: `unknown`;
\}

#### Parameters

##### agent

`D`

##### define

(`run`: [`ToolRunner`](../testing.md#toolrunner), `agent`: `D`) => `void`

#### Returns

`void`

#### Example

```ts
// file: agent.ts
import { agent } from "@alexkroman1/aai";

export default agent({ name: "Orders" });

// file: tools/add_item.ts
import { tool } from "@alexkroman1/aai";
import { z } from "zod";

export default tool({
  description: "Add an item to the order",
  inputSchema: z.object({ item: z.string() }),
  execute: ({ item }) => ({ added: item }),
});

// file: agent.test.ts
import { deployedAgent } from "@alexkroman1/aai/testing";
import { describeAgent } from "@alexkroman1/aai/testing/vitest";
import { expect, test } from "vitest";
import authored from "./agent.ts";
import addItem from "./tools/add_item.ts";

// Under vitest, `import agentDef from "virtual:aai/agent"` is this line.
const agentDef = deployedAgent(authored, {
  tools: import.meta.glob("./tools/*.ts", { eager: true }),
});

describeAgent(agentDef, (run) => {
  test("adds the item", async () => {
    const { added } = await run(addItem, { item: "apple" });
    expect(added).toBe("apple");
  });
});
```

***

### installStubClientInbox()

```ts
function installStubClientInbox(options?: StubClientInboxOptions): StubClientInbox;
```

Publish a device inbox for `stepNotifyClient`, restored when this test
finishes.

`stubClientInbox` with the bookkeeping done — see it for the call log and how
to make the device answer busy or offline. The usual partner of
[installStubSpeech](../eval/vitest.md#installstubspeech): a step that speaks a notice and pushes it to a
speaker needs both, and each used to cost a `try`/`finally` of its own.

#### Parameters

##### options?

[`StubClientInboxOptions`](../testing.md#stubclientinboxoptions)

#### Returns

[`StubClientInbox`](../testing.md#stubclientinbox)

#### Example

In a test body or a `beforeEach`:
```ts
import { stepNotifyClient } from "@alexkroman1/aai/step";
import { installStubClientInbox } from "@alexkroman1/aai/testing/vitest";

const inbox = installStubClientInbox();
await stepNotifyClient("kitchen", { id: "wrun_1", event: "reminder" });
console.log(inbox.calls[0]?.clientId); // "kitchen"
```

***

### installStubClientTranscript()

```ts
function installStubClientTranscript(answer?: StubClientTranscriptAnswer): StubClientTranscript;
```

Answer every `stepClientTranscript` with `answer`, restored when this test
finishes.

`stubClientTranscript` with the bookkeeping done — see it for the answer's
shape. What a step that reads a client's recent sessions (a nightly
summary, a memory "dream") is handed in a spec or an eval, where no session
log exists for it to read.

#### Parameters

##### answer?

[`StubClientTranscriptAnswer`](../testing.md#stubclienttranscriptanswer)

#### Returns

[`StubClientTranscript`](../testing.md#stubclienttranscript)

#### Example

In a test body or a `beforeEach`:
```ts
import { stepClientTranscript } from "@alexkroman1/aai/step";
import { installStubClientTranscript } from "@alexkroman1/aai/testing/vitest";

const transcript = installStubClientTranscript({ sessions: [] });
await stepClientTranscript("kitchen");
console.log(transcript.calls[0]?.clientId); // "kitchen"
```

***

### installStubFetchRoutes()

```ts
function installStubFetchRoutes(routes: 
  | Readonly<Record<string, 
  | StubStepAnswer
  | FetchRouteHandler>>
  | readonly FetchRouteHandler[], options?: FetchRoutesOptions): StubFetchRoutes;
```

Route the global `fetch` (and the published step fetch) through a table,
restored when this test finishes.

`stubFetchRoutes` with the bookkeeping done — see it for the route-key
grammar, the call log and `options`. A trailing `net.restore()` leaks the
stub into every later test of the file when an assertion fails first;
`onTestFinished` runs either way.

#### Parameters

##### routes

  \| `Readonly`\<`Record`\<`string`, 
  \| [`StubStepAnswer`](../testing.md#stubstepanswer)
  \| [`FetchRouteHandler`](../testing.md#fetchroutehandler)\>\>
  \| readonly [`FetchRouteHandler`](../testing.md#fetchroutehandler)[]

##### options?

[`FetchRoutesOptions`](../testing.md#fetchroutesoptions)

#### Returns

[`StubFetchRoutes`](../testing.md#stubfetchroutes)

#### Example

```ts
import { installStubFetchRoutes } from "@alexkroman1/aai/testing/vitest";
import { expect, test } from "vitest";

test("reads the profile", async () => {
  const net = installStubFetchRoutes({ "GET supabase.test": { body: [] } });
  await fetch("https://supabase.test/rest/v1/profile");
  expect(net.to("GET supabase.test")).toHaveLength(1);
});
```

***

### installStubFfmpeg()

```ts
function installStubFfmpeg(script?: StubFfmpegScript): StubFfmpeg;
```

Route every ffmpeg-family spawn through `script`, restored when this test
finishes.

The fake never times out and never honours the run's abort signal: a child
that hangs is not something a script can express, and the deadline
machinery it would exercise is the SDK's own, tested in `ffmpeg.test.ts`.

#### Parameters

##### script?

[`StubFfmpegScript`](#stubffmpegscript)

#### Returns

[`StubFfmpeg`](#stubffmpeg)

#### Example

```ts
import { probeMedia, runFfmpeg } from "@alexkroman1/aai/ffmpeg";
import { installStubFfmpeg } from "@alexkroman1/aai-runtime/testing/vitest";
import { writeFile } from "node:fs/promises";
import { expect, test } from "vitest";

test("a scripted ffmpeg answers each call by its args", async () => {
  const ffmpeg = installStubFfmpeg(async ({ args }) => {
    if (args.includes("-show_streams")) {
      return { stdout: '{"streams":[{"codec_type":"audio"}],"format":{"duration":"1.0"}}' };
    }
    // A transcode's output is whatever the script writes at the out path.
    await writeFile(args.at(-1) ?? "", new Uint8Array(32_000));
    return {};
  });
  const info = await probeMedia("call.m4a");
  expect(info.durationSec).toBe(1);
  await runFfmpeg(["-i", "call.m4a", "out.wav"]);
  expect(ffmpeg.calls).toHaveLength(2);
});
```

***

### installStubGateway()

```ts
function installStubGateway(replies: string | readonly string[], options?: InstallStubGatewayOptions): StubGatewayCall[];
```

Install a fake LLM gateway as the global `fetch`, and return its call log.

`stubGateway` (`@alexkroman1/aai/testing`) installed for you. Import it under
THIS name — aliasing it to `stubGateway` shadows the uninstalled fake of that
name. A step whose HTTP goes through a published `stepFetch` wants
`stubGatewayRoute` instead; `stubGateway`'s doc has the table.

The calls array is what a spec asserts on, and it is live — a reference taken
before the code under test runs holds every call made after.

**Lifetime is one test**, as it is for any `vi.stubGlobal` under
`unstubGlobals` — which this repo's shared config and `defineAgentTestConfig`
(`@alexkroman1/aai/testing/vite`) both set, so the real `fetch` is back
before the next test. Install per test (the test body or a `beforeEach`);
one installed in `beforeAll` is gone before the first test runs. Without
`unstubGlobals`, `vi.unstubAllGlobals()` is the explicit undo.

**It also seeds `ASSEMBLYAI_API_KEY`** for the test when the process holds
none, since `stepGenerate` refuses by name without one and the fake never
reads it — `apiKey: false` ensures there is NONE, whatever the shell exports.
Either way the previous value is put back when the test finishes.

#### Parameters

##### replies

`string` \| readonly `string`[]

Completion contents, in order; the last repeats — see
  `stubGateway` in `@alexkroman1/aai/testing`, which this installs.

##### options?

[`InstallStubGatewayOptions`](#installstubgatewayoptions)

#### Returns

[`StubGatewayCall`](../testing.md#stubgatewaycall)[]

#### Example

```ts
// file: workflows/digest.ts
import { stepGenerateJson } from "@alexkroman1/aai/step";
import { z } from "zod";

export const summarize = (article: string) =>
  stepGenerateJson(`One headline for: ${article}`, { schema: z.object({ headline: z.string() }) });

// file: digest.test.ts
import { installStubGateway } from "@alexkroman1/aai/testing/vitest";
import { expect, test } from "vitest";
import { summarize } from "./workflows/digest.ts";

test("summarize sends the article", async () => {
  const calls = installStubGateway('{"headline":"Otters use tools"}');
  await summarize("Otters use tools.");
  expect(calls[0]?.prompt).toContain("Otters use tools.");
});
```

***

### installStubReporter()

```ts
function installStubReporter(): StubReporter;
```

Capture what a step narrates and emits, restored when this
test finishes.

`stubReporter` with the bookkeeping done — see it for why `stepReport()` and
`stepEmit()` are separated the way the streams are.

#### Returns

[`StubReporter`](../testing.md#stubreporter)

***

### installStubWorkflows()

```ts
function installStubWorkflows(options?: StubWorkflowsOptions): WorkflowClient;
```

A `ctx.workflows` whose reads answer from one fixture and whose every method
is a `vi.fn`.

`createStubWorkflows` (`@alexkroman1/aai/testing`) is the framework-agnostic
base: it REJECTS every method, so a tool reaching for one the spec did not
stub says so. That is the right default and it is not the shape a spec of a
workflow-driving agent wants, because such a tool reads two or three methods
per call and asserts on `start`. Both shipped workflow templates therefore
opened with the same fifteen lines — a `vi.fn` per method, answering from one
`runs` array — byte-identical apart from the workflow name in `listing`.

**It is on this subpath because `vi.fn` is the content.** The methods have to
be spies: a spec asserts `expect(workflows.start).toHaveBeenCalledWith(def,
input)` and re-points one per test with
`vi.mocked(workflows.lastLine).mockResolvedValue("…")`. A plain-function
version would be a different helper that neither template could use.

**What it does NOT answer is deliberate.** `stream`, `streamTail`, `signal`
and `publicWebhookUrl` fall through to the rejecting base, because a tool
reading a progress channel by hand is the hazard `lastLine` exists to remove
— see `WorkflowClient.lastLine`, where composing `streamTail` + `stream` in
the wrong order waits forever with no error — and `signal` spells a raw
token where `signalRun` (answered, `true`) derives it. A spec that really is
testing one of those overrides it, which reads as the deliberate act it is.

Spread it to replace a method for one test: `{ ...installStubWorkflows(), signal }`.

#### Parameters

##### options?

[`StubWorkflowsOptions`](#stubworkflowsoptions)

#### Returns

[`WorkflowClient`](../../aai/index.md#workflowclient)

#### Example

```ts
import { createRunSnapshot, createToolContext } from "@alexkroman1/aai/testing";
import { installStubWorkflows } from "@alexkroman1/aai/testing/vitest";

const workflows = installStubWorkflows({
  names: ["recap"],
  runs: [createRunSnapshot({ workflow: "recap", status: "running" })],
});
const ctx = createToolContext({ workflows });
```

***

### installStubWorld()

```ts
function installStubWorld(options?: StubWorldOptions): StubWorld;
```

Install every seam a workflow step reaches through, composed in the one
order that works, and seed the credential — restored when this test
finishes.

A step's HTTP goes through ONE published `stepFetch`, so a flow that calls a
model AND fetches a page AND transcribes a recording cannot install three
fakes: whichever published last answers everything. The composition every
workflow spec therefore hand-wrote is the gateway route in FRONT of the page
stub (`model.route(request) ?? page()`), and in front of both the
transcription fake holding the slot with the pair as its `otherwise`. Get
the order wrong and the page stub answers the gateway's request with HTML,
which `stepGenerate` retries against until its budget runs out; a shipped
template carries a paragraph warning about exactly this. Here the order is
fixed, and a spec names only the legs it has.

It also seeds `ASSEMBLYAI_API_KEY` (`apiKey: false` ensures there is none
instead), because `stepGenerate` refuses by name without one and the fake
never reads it; the previous value is put back when the test finishes. `stubGatewayRoute` itself
cannot seed anything — it installs nothing and owns no lifetime — so the
seeding lives with the installers.

`installStubReporter` is installed too, so what the steps narrated is on
`reported` without a second call — unless a reporter is already published
(an eval's), which is left in place: `reporter` decides. A SECOND world in
one test replaces the first's reporter along with its other legs, so the
world a spec holds last is the one whose `reported` records.

#### Parameters

##### options?

[`StubWorldOptions`](#stubworldoptions)

#### Returns

[`StubWorld`](#stubworld)

#### Example

```ts
// file: workflows/digest.ts
import { stepFetch, stepGenerateJson } from "@alexkroman1/aai/step";
import { z } from "zod";

export async function digest(input: { url: string }) {
  const page = await (await stepFetch(input.url)).text();
  return stepGenerateJson(`One headline for: ${page}`, {
    schema: z.object({ headline: z.string() }),
  });
}

// file: digest.test.ts
import { installStubWorld } from "@alexkroman1/aai/testing/vitest";
import { expect, test } from "vitest";
import { digest } from "./workflows/digest.ts";

test("the digest reads the page and asks the model", async () => {
  const world = installStubWorld({
    model: '{"headline":"Otters use tools"}',
    pages: { "https://example.com/otters": { body: "<p>Otters use tools.</p>" } },
  });
  await digest({ url: "https://example.com/otters" });
  expect(world.model[0]?.prompt).toContain("Otters");
});
```

## Type Aliases

### InstallStubGatewayOptions

```ts
type InstallStubGatewayOptions = StubGatewayOptions & {
  apiKey?: string | false;
};
```

**`Input`**

Options for [installStubGateway](#installstubgateway): `stubGateway`'s, plus the credential.

#### Type Declaration

##### apiKey?

```ts
apiKey?: string | false;
```

The `ASSEMBLYAI_API_KEY` to seed for this test, when the process holds
none — see [installStubWorld](#installstubworld). Defaults to a recognizable stub
value; `false` ENSURES there is none for the test (a key the shell exports
is stubbed away and put back afterwards), for the one spec whose subject
IS the missing-key refusal.

***

### StubFfmpeg

```ts
type StubFfmpeg = {
  calls: StubFfmpegCall[];
};
```

**`Sealed`**

The installed fake.

#### Properties

##### calls

```ts
readonly calls: StubFfmpegCall[];
```

Every spawn so far, in order.

***

### StubFfmpegCall

```ts
type StubFfmpegCall = {
  args: readonly string[];
  binary: string;
  stdin: Uint8Array | undefined;
};
```

**`Sealed`**

One spawn, as the fake saw it.

#### Properties

##### args

```ts
readonly args: readonly string[];
```

The argv, exactly as the caller built it (standing flags included).

##### binary

```ts
readonly binary: string;
```

The binary the SDK resolved — `ffmpeg`, `ffprobe`, or whatever the env named.

##### stdin

```ts
readonly stdin: Uint8Array | undefined;
```

Bytes the run handed to stdin, for an argv that reads `pipe:0`.

***

### StubFfmpegReply

```ts
type StubFfmpegReply = {
  exitCode?: number;
  spawnError?: Error;
  stderr?: string;
  stdout?: string | Uint8Array;
};
```

**`Input`**

What the scripted child does with one spawn.

Every field is optional: an empty reply is a child that printed nothing and
exited `0`.

#### Properties

##### exitCode?

```ts
readonly exitCode?: number;
```

Exit code. Defaults to `0`; anything else is an `exit` failure.

##### spawnError?

```ts
readonly spawnError?: Error;
```

Fail the SPAWN itself with this error instead of running — `ENOENT`, say.

##### stderr?

```ts
readonly stderr?: string;
```

What the child wrote to stderr — `loudnorm`'s block, an error line.

##### stdout?

```ts
readonly stdout?: string | Uint8Array;
```

What the child wrote to stdout — ffprobe's JSON, or a `pipe:1` output.

***

### StubFfmpegScript

```ts
type StubFfmpegScript = (call: StubFfmpegCall) => 
  | StubFfmpegReply
  | undefined
| Promise<StubFfmpegReply | undefined>;
```

**`Input`**

Called once per spawn, with the argv. May be async, and may write files.

#### Parameters

##### call

[`StubFfmpegCall`](#stubffmpegcall)

#### Returns

  \| [`StubFfmpegReply`](#stubffmpegreply)
  \| `undefined`
  \| `Promise`\<[`StubFfmpegReply`](#stubffmpegreply) \| `undefined`\>

***

### StubWorkflowsOptions

```ts
type StubWorkflowsOptions = {
  agent?: WorkflowAppLike;
  lastLine?: unknown;
  names?: readonly string[];
  runId?: string;
  runs?: readonly WorkflowRunSnapshot[];
};
```

**`Input`**

What [installStubWorkflows](#installstubworkflows) answers each read with.

Every field has a default, so `installStubWorkflows()` is a client whose reads all
answer "nothing has run" — which is the arm a `*_status` tool branches on
first and the one most specs of one want.

#### Properties

##### agent?

```ts
agent?: WorkflowAppLike;
```

The agent under test, whose declared `workflows` are what `listing()`
reports — so a renamed workflow is read off the def rather than restated.
Pass `agentDef`; an explicit `names` wins over it.

##### lastLine?

```ts
lastLine?: unknown;
```

What `lastLine` resolves with. Defaults to `undefined`, which means "the
run has written nothing yet" — the arm a progress tool branches on, and the
reason this has a default rather than being left to reject.

##### names?

```ts
names?: readonly string[];
```

Workflow names `listing()` reports, in order — normally the one the agent
under test declares. Defaults to the keys of [StubWorkflowsOptions.agent](#agent)'s
`workflows`, else none, i.e. an agent declaring no workflow.

##### runId?

```ts
runId?: string;
```

What `start` resolves with. Defaults to `"wrun_stub"`.

##### runs?

```ts
runs?: readonly WorkflowRunSnapshot[];
```

The runs every read answers from, NEWEST FIRST, filtered as the real
client filters: `get(runId)` by id, `find`/`latest`/`live`/`cancelAll` by
workflow and key (`live` and `cancelAll` to pending or running ones),
`recent` by workflow, `findByKey` by key. A snapshot built without a `key`
is under every key, and one without a workflow name (`createRunSnapshot()`'s
`"workflow"`) is of every workflow, so a spec that does not care about
either need not spell it. One list rather than three, because a
spec asserting what a tool REPORTS is describing one world, and three
fixtures that can disagree about it is a way to write a passing test for a
state the platform cannot produce. Build them with `createRunSnapshot`.

***

### StubWorld

```ts
type StubWorld = {
  files: StubUploads | undefined;
  model: StubGatewayCall[];
  provider: StubTranscribeCall[];
  reported: StubReporter;
  speech: StubSpeechCall[];
};
```

**`Sealed`**

What [installStubWorld](#installstubworld) returns: every fake's call log, live.

#### Properties

##### files

```ts
readonly files: StubUploads | undefined;
```

The upload store itself — `undefined` when `uploads` was not named. Read a
file back with `read`; what a step wrote (under `writable`) is `writes`.

##### model

```ts
readonly model: StubGatewayCall[];
```

Every completion request the gateway answered, decoded.

##### provider

```ts
readonly provider: StubTranscribeCall[];
```

Every transcription request, by leg — empty when `transcribe` was not named.

##### reported

```ts
readonly reported: StubReporter;
```

What the steps narrated and emitted (`installStubReporter`) — empty, and
recording nothing, when the world left a published reporter in place
(see `StubWorldOptions.reporter`).

##### speech

```ts
readonly speech: StubSpeechCall[];
```

Every line the synthesizer was asked to say — empty when `speech` was not named.

***

### StubWorldOptions

```ts
type StubWorldOptions = {
  apiKey?: string | false;
  model?: string | readonly string[];
  pages?:   | FetchRouteTable
     | readonly FetchRouteHandler[]
     | FetchRouteHandler;
  reporter?: boolean;
  speech?: StubSpeechOptions | true;
  transcribe?: StubTranscribeOptions;
  uploads?: StubUploadsOptions & {
     files?: Readonly<Record<string, StubUpload>>;
  };
};
```

**`Input`**

What [installStubWorld](#installstubworld) may be told: one entry per seam a step reaches
through, each optional, each installed only when named.

#### Properties

##### apiKey?

```ts
readonly apiKey?: string | false;
```

The `ASSEMBLYAI_API_KEY` to seed for this test, when the process holds
none. Defaults to a recognizable stub value; `false` ensures there is
none for the test, whatever the shell exports.

##### model?

```ts
readonly model?: string | readonly string[];
```

What the LLM gateway answers, in order, the last repeating — `stubGatewayRoute`'s
replies. Routed FIRST, on the completions path, before every other leg:
a page stub answering the gateway's request with HTML is the footgun this
ordering exists for (the summarize step retries six times against it).
Absent, a completion request falls through to the other legs.

##### pages?

```ts
readonly pages?: 
  | FetchRouteTable
  | readonly FetchRouteHandler[]
  | FetchRouteHandler;
```

Everything else a step fetches — a page, a vendor API — as a
`stubFetchRoutes` table, an ordered handler list (what `describeEval`'s
`steps.routes` takes too) or one handler. The LAST leg: a request it does
not answer is a finding and throws naming the method and URL, never an
empty `200` a step would try to parse — after a `transcribe.otherwise` of
your own has declined it.

##### reporter?

```ts
readonly reporter?: boolean;
```

Publish the recording reporter (`installStubReporter`). Defaults to
publishing one only when NO reporter is published yet — inside
`describeEval` the harness's reporter is what `run.reported` reads, and a
stub published over it emptied that log — or when the one published is an
EARLIER world's, which this one replaces like every other leg (its
`reported` then records; the earlier world's stops). `false` never
publishes one; `true` always does.

##### speech?

```ts
readonly speech?: StubSpeechOptions | true;
```

Publish a recording synthesizer — `installStubSpeech`'s options, or `true` for the defaults.

##### transcribe?

```ts
readonly transcribe?: StubTranscribeOptions;
```

Answer AssemblyAI's transcription endpoints — `installStubTranscribe`'s
options. When present, the transcription fake OWNS the published step
fetch and the gateway and `pages` legs are its `otherwise`, which is the
only order that works: publishing replaces, so two fakes cannot both hold
the slot. An `otherwise` of your own runs after both.

##### uploads?

```ts
readonly uploads?: StubUploadsOptions & {
  files?: Readonly<Record<string, StubUpload>>;
};
```

Publish an in-memory upload store — `installStubUploads`'s two arguments
as one object: the `files` it holds by id, beside its options (`writable`,
`idPrefix`). `{}` publishes an empty read-only store; `{ writable: true }`
one a step may write into, read back on `files`.

###### Type Declaration

###### files?

```ts
readonly files?: Readonly<Record<string, StubUpload>>;
```

## References

### CallVerdict

Re-exports [CallVerdict](../eval.md#callverdict)

***

### completedOutput

Re-exports [completedOutput](../eval.md#completedoutput)

***

### createRecordingWorkflows

Re-exports [createRecordingWorkflows](../eval/vitest.md#createrecordingworkflows)

***

### createStubSttOpener

Re-exports [createStubSttOpener](../eval.md#createstubsttopener)

***

### createStubTtsOpener

Re-exports [createStubTtsOpener](../eval.md#createstubttsopener)

***

### createVmRunCode

Re-exports [createVmRunCode](../eval.md#createvmruncode)

***

### CriterionVerdict

Re-exports [CriterionVerdict](../eval.md#criterionverdict)

***

### customEventsIn

Re-exports [customEventsIn](../eval.md#customeventsin)

***

### DEFAULT\_MAX\_TURNS

Re-exports [DEFAULT_MAX_TURNS](../eval.md#default_max_turns)

***

### DEFAULT\_RUN\_TIMEOUT\_MS

Re-exports [DEFAULT_RUN_TIMEOUT_MS](../eval.md#default_run_timeout_ms)

***

### describeEval

Re-exports [describeEval](../eval/vitest.md#describeeval)

***

### DescribeEvalOptions

Re-exports [DescribeEvalOptions](../eval/vitest.md#describeevaloptions)

***

### describeTextEval

Re-exports [describeTextEval](../eval/vitest.md#describetexteval)

***

### DescribeTextEvalOptions

Re-exports [DescribeTextEvalOptions](../eval/vitest.md#describetextevaloptions)

***

### describeToolCalls

Re-exports [describeToolCalls](../eval.md#describetoolcalls)

***

### describeTurn

Re-exports [describeTurn](../eval.md#describeturn)

***

### describeWorkflowEval

Re-exports [describeWorkflowEval](../eval/vitest.md#describeworkfloweval)

***

### dialogRefusalPattern

Re-exports [dialogRefusalPattern](../eval/vitest.md#dialogrefusalpattern)

***

### dialogResultSchema

Re-exports [dialogResultSchema](../eval/vitest.md#dialogresultschema)

***

### END\_CALL\_TOOL

Re-exports [END_CALL_TOOL](../eval.md#end_call_tool)

***

### errorsIn

Re-exports [errorsIn](../eval.md#errorsin)

***

### evalAgentEnv

Re-exports [evalAgentEnv](../eval.md#evalagentenv)

***

### EvalCaseOptions

Re-exports [EvalCaseOptions](../eval/vitest.md#evalcaseoptions)

***

### evalCredentials

Re-exports [evalCredentials](../eval.md#evalcredentials-1)

***

### EvalCredentials

Re-exports [EvalCredentials](../eval.md#evalcredentials)

***

### EvalEmitted

Re-exports [EvalEmitted](../eval.md#evalemitted)

***

### EvalMode

Re-exports [EvalMode](../eval/vitest.md#evalmode)

***

### evalNetwork

Re-exports [evalNetwork](../eval.md#evalnetwork-1)

***

### EvalNetwork

Re-exports [EvalNetwork](../eval.md#evalnetwork)

***

### EvalNetworkOptions

Re-exports [EvalNetworkOptions](../eval.md#evalnetworkoptions)

***

### EvalRequest

Re-exports [EvalRequest](../eval.md#evalrequest)

***

### EvalRequestFilter

Re-exports [EvalRequestFilter](../eval.md#evalrequestfilter)

***

### EvalRoute

Re-exports [EvalRoute](../eval.md#evalroute)

***

### evalRunOf

Re-exports [evalRunOf](../eval.md#evalrunof)

***

### EvalRunOptions

Re-exports [EvalRunOptions](../eval.md#evalrunoptions)

***

### EvalSession

Re-exports [EvalSession](../eval.md#evalsession)

***

### EvalSessionOptions

Re-exports [EvalSessionOptions](../eval.md#evalsessionoptions)

***

### evalSimulation

Re-exports [evalSimulation](../eval.md#evalsimulation)

***

### EvalSimulationContext

Re-exports [EvalSimulationContext](../eval.md#evalsimulationcontext)

***

### EvalSimulationOptions

Re-exports [EvalSimulationOptions](../eval.md#evalsimulationoptions)

***

### EvalSleep

Re-exports [EvalSleep](../eval.md#evalsleep)

***

### EvalStepAttempts

Re-exports [EvalStepAttempts](../eval.md#evalstepattempts)

***

### EvalSteps

Re-exports [EvalSteps](../eval/vitest.md#evalsteps)

***

### EvalStepsOptions

Re-exports [EvalStepsOptions](../eval/vitest.md#evalstepsoptions)

***

### EvalSuiteSimulationOptions

Re-exports [EvalSuiteSimulationOptions](../eval.md#evalsuitesimulationoptions)

***

### EvalTest

Re-exports [EvalTest](../eval/vitest.md#evaltest)

***

### EvalTestContext

Re-exports [EvalTestContext](../eval/vitest.md#evaltestcontext)

***

### EvalTextAgent

Re-exports [EvalTextAgent](../eval.md#evaltextagent)

***

### EvalTextAgentOptions

Re-exports [EvalTextAgentOptions](../eval.md#evaltextagentoptions)

***

### evalTextCredentials

Re-exports [evalTextCredentials](../eval.md#evaltextcredentials)

***

### EvalTextTest

Re-exports [EvalTextTest](../eval/vitest.md#evaltexttest)

***

### EvalTextTestContext

Re-exports [EvalTextTestContext](../eval/vitest.md#evaltexttestcontext)

***

### EvalToolCall

Re-exports [EvalToolCall](../eval.md#evaltoolcall)

***

### EvalToolOutput

Re-exports [EvalToolOutput](../eval.md#evaltooloutput)

***

### EvalTurn

Re-exports [EvalTurn](../eval.md#evalturn)

***

### EvalWorkflowCaseOptions

Re-exports [EvalWorkflowCaseOptions](../eval/vitest.md#evalworkflowcaseoptions)

***

### evalWorkflowCredentials

Re-exports [evalWorkflowCredentials](../eval.md#evalworkflowcredentials)

***

### EvalWorkflowRun

Re-exports [EvalWorkflowRun](../eval.md#evalworkflowrun)

***

### EvalWorkflows

Re-exports [EvalWorkflows](../eval.md#evalworkflows)

***

### EvalWorkflowsOptions

Re-exports [EvalWorkflowsOptions](../eval.md#evalworkflowsoptions)

***

### EvalWorkflowStart

Re-exports [EvalWorkflowStart](../eval.md#evalworkflowstart)

***

### EvalWorkflowTest

Re-exports [EvalWorkflowTest](../eval/vitest.md#evalworkflowtest)

***

### EvalWorkflowTestContext

Re-exports [EvalWorkflowTestContext](../eval/vitest.md#evalworkflowtestcontext)

***

### eventsOf

Re-exports [eventsOf](../eval/vitest.md#eventsof)

***

### expectCalled

Re-exports [expectCalled](../eval.md#expectcalled)

***

### expectToolBeforeSpeech

Re-exports [expectToolBeforeSpeech](../eval.md#expecttoolbeforespeech)

***

### HostAgentOptions

Re-exports [HostAgentOptions](../eval.md#hostagentoptions)

***

### installStubLlm

Re-exports [installStubLlm](../eval.md#installstubllm)

***

### installStubSpeech

Re-exports [installStubSpeech](../eval/vitest.md#installstubspeech)

***

### installStubSpeechProviders

Re-exports [installStubSpeechProviders](../eval.md#installstubspeechproviders)

***

### installStubStepDelegate

Re-exports [installStubStepDelegate](../eval/vitest.md#installstubstepdelegate)

***

### installStubStepFetch

Re-exports [installStubStepFetch](../eval/vitest.md#installstubstepfetch)

***

### installStubTranscribe

Re-exports [installStubTranscribe](../eval/vitest.md#installstubtranscribe)

***

### installStubUploads

Re-exports [installStubUploads](../eval/vitest.md#installstubuploads)

***

### isEvent

Re-exports [isEvent](../eval/vitest.md#isevent)

***

### judgeCall

Re-exports [judgeCall](../eval.md#judgecall)

***

### JudgeCallOptions

Re-exports [JudgeCallOptions](../eval.md#judgecalloptions)

***

### JudgeInput

Re-exports [JudgeInput](../eval.md#judgeinput)

***

### lastStateIn

Re-exports [lastStateIn](../eval.md#laststatein)

***

### lastToolResultIn

Re-exports [lastToolResultIn](../eval.md#lasttoolresultin)

***

### LogContext

Re-exports [LogContext](../eval.md#logcontext)

***

### LogFn

Re-exports [LogFn](../eval.md#logfn)

***

### Logger

Re-exports [Logger](../eval.md#logger-3)

***

### LogLevel

Re-exports [LogLevel](../eval.md#loglevel)

***

### openEvalSession

Re-exports [openEvalSession](../eval.md#openevalsession)

***

### openEvalTextAgent

Re-exports [openEvalTextAgent](../eval.md#openevaltextagent)

***

### openEvalWorkflows

Re-exports [openEvalWorkflows](../eval.md#openevalworkflows)

***

### PhoneMenu

Re-exports [PhoneMenu](../eval.md#phonemenu)

***

### PhoneTree

Re-exports [PhoneTree](../eval.md#phonetree)

***

### PhoneTreeLeaf

Re-exports [PhoneTreeLeaf](../eval.md#phonetreeleaf)

***

### PhoneTreeStep

Re-exports [PhoneTreeStep](../eval.md#phonetreestep)

***

### PhoneTreeWalk

Re-exports [PhoneTreeWalk](../eval.md#phonetreewalk)

***

### RecordingWorkflows

Re-exports [RecordingWorkflows](../eval/vitest.md#recordingworkflows)

***

### RecordingWorkflowsOptions

Re-exports [RecordingWorkflowsOptions](../eval/vitest.md#recordingworkflowsoptions)

***

### resolveEvalMode

Re-exports [resolveEvalMode](../eval/vitest.md#resolveevalmode)

***

### resolveWorkflowEvalMode

Re-exports [resolveWorkflowEvalMode](../eval/vitest.md#resolveworkflowevalmode)

***

### RUN\_CODE\_NO\_OUTPUT

Re-exports [RUN_CODE_NO_OUTPUT](../eval.md#run_code_no_output)

***

### RunCodeExecutor

Re-exports [RunCodeExecutor](../eval.md#runcodeexecutor)

***

### runCodeIn

Re-exports [runCodeIn](../eval.md#runcodein)

***

### runCodeOutput

Re-exports [runCodeOutput](../eval.md#runcodeoutput)

***

### saidIn

Re-exports [saidIn](../eval.md#saidin)

***

### simulateCall

Re-exports [simulateCall](../eval.md#simulatecall)

***

### SimulateCallOptions

Re-exports [SimulateCallOptions](../eval.md#simulatecalloptions)

***

### SimulatedCall

Re-exports [SimulatedCall](../eval.md#simulatedcall)

***

### SimulatedCaller

Re-exports [SimulatedCaller](../eval.md#simulatedcaller)

***

### SimulatedTurn

Re-exports [SimulatedTurn](../eval.md#simulatedturn)

***

### SimulationMetrics

Re-exports [SimulationMetrics](../eval.md#simulationmetrics)

***

### SimulationTarget

Re-exports [SimulationTarget](../eval.md#simulationtarget)

***

### statesIn

Re-exports [statesIn](../eval.md#statesin)

***

### SttError

Re-exports [SttError](../eval.md#stterror)

***

### SttEvents

Re-exports [SttEvents](../eval.md#sttevents)

***

### SttOpener

Re-exports [SttOpener](../eval.md#sttopener)

***

### SttOpenOptions

Re-exports [SttOpenOptions](../eval.md#sttopenoptions)

***

### SttSession

Re-exports [SttSession](../eval.md#sttsession)

***

### SttTurnMeta

Re-exports [SttTurnMeta](../eval.md#sttturnmeta)

***

### STUB\_LLM\_API\_KEY\_ENV

Re-exports [STUB_LLM_API_KEY_ENV](../eval.md#stub_llm_api_key_env)

***

### STUB\_SPEECH\_API\_KEY\_ENV

Re-exports [STUB_SPEECH_API_KEY_ENV](../eval.md#stub_speech_api_key_env)

***

### stubGatewayRoute

Re-exports [stubGatewayRoute](../eval/vitest.md#stubgatewayroute-1)

***

### StubGatewayRoute

Re-exports [StubGatewayRoute](../eval/vitest.md#stubgatewayroute)

***

### StubLlm

Re-exports [StubLlm](../eval.md#stubllm)

***

### StubScript

Re-exports [StubScript](../eval.md#stubscript)

***

### StubSpeech

Re-exports [StubSpeech](../eval/vitest.md#stubspeech)

***

### StubSpeechOptions

Re-exports [StubSpeechOptions](../eval/vitest.md#stubspeechoptions)

***

### StubSpeechProviders

Re-exports [StubSpeechProviders](../eval.md#stubspeechproviders)

***

### StubStep

Re-exports [StubStep](../eval.md#stubstep)

***

### StubStepDelegate

Re-exports [StubStepDelegate](../eval/vitest.md#stubstepdelegate)

***

### StubStepFetch

Re-exports [StubStepFetch](../eval/vitest.md#stubstepfetch)

***

### StubSttSession

Re-exports [StubSttSession](../eval.md#stubsttsession)

***

### StubTranscribe

Re-exports [StubTranscribe](../eval/vitest.md#stubtranscribe)

***

### StubTranscribeOptions

Re-exports [StubTranscribeOptions](../eval/vitest.md#stubtranscribeoptions)

***

### StubTtsSession

Re-exports [StubTtsSession](../eval.md#stubttssession)

***

### StubUploads

Re-exports [StubUploads](../eval/vitest.md#stubuploads)

***

### StubUploadsOptions

Re-exports [StubUploadsOptions](../eval/vitest.md#stubuploadsoptions)

***

### toolArgsIn

Re-exports [toolArgsIn](../eval.md#toolargsin)

***

### toolCallsInEvents

Re-exports [toolCallsInEvents](../eval.md#toolcallsinevents)

***

### toolCallsInTurns

Re-exports [toolCallsInTurns](../eval.md#toolcallsinturns)

***

### toolNames

Re-exports [toolNames](../eval.md#toolnames)

***

### toolResultIn

Re-exports [toolResultIn](../eval.md#toolresultin)

***

### toolResultsIn

Re-exports [toolResultsIn](../eval.md#toolresultsin)

***

### transcriptOf

Re-exports [transcriptOf](../eval.md#transcriptof)

***

### TtsError

Re-exports [TtsError](../eval.md#ttserror)

***

### TtsEvents

Re-exports [TtsEvents](../eval.md#ttsevents)

***

### TtsOpener

Re-exports [TtsOpener](../eval.md#ttsopener)

***

### TtsOpenOptions

Re-exports [TtsOpenOptions](../eval.md#ttsopenoptions)

***

### TtsSession

Re-exports [TtsSession](../eval.md#ttssession)

***

### TtsWordTiming

Re-exports [TtsWordTiming](../eval.md#ttswordtiming)

***

### TURN\_ENDS

Re-exports [TURN_ENDS](../eval.md#turn_ends)

***

### turnCalling

Re-exports [turnCalling](../eval.md#turncalling)

***

### Unsubscribe

Re-exports [Unsubscribe](../eval.md#unsubscribe)

***

### VmRunCodeOptions

Re-exports [VmRunCodeOptions](../eval.md#vmruncodeoptions)

***

### walkPhoneTree

Re-exports [walkPhoneTree](../eval.md#walkphonetree)

***

### WalkPhoneTreeOptions

Re-exports [WalkPhoneTreeOptions](../eval.md#walkphonetreeoptions)

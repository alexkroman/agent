<!--
  GENERATED FILE — do not edit.

  Source: packages/aai-templates/scaffold/agent-guide/WORKFLOWS.md
  Regenerate: node scripts/sync-agent-guide.mjs

  This copy ships inside the @alexkroman1/aai tarball so an agent working in
  a user's project reads guidance that MATCHES the installed SDK. It is the
  only copy such a project has: `aai init` writes a short pointer at
  AGENT_GUIDE.md as the project's CLAUDE.md rather than a snapshot that goes
  stale on the next `pnpm update`. See packages/aai/skills/aai/SKILL.md.
-->
# Workflows — durable runs, steps and workflow apps

Part of the aai authoring guide. Start with the core guide (`AGENT_GUIDE.md` in
the SDK, `CLAUDE.md` in the scaffold); this file is the reference for
`workflow()`, `workflowApp()`, step code in `workflows/*.ts` and the page that
drives a run. Session tools that START a run are in `TOOLS.md`.

## Workflow apps — `workflowApp()`

Not every agent's front door is a microphone. When the product is a FORM —
submit a job, watch it run, read the result — declare it with `workflowApp()`
instead of `agent()`:

```ts no-check
import { workflowApp } from "@alexkroman1/aai";
import digest from "./workflows/digest.ts";

export default workflowApp({
  name: "Link Digest",
  workflows: { digest },
});
```

That is the whole declaration, and the fields it does NOT take are the point: a
workflow app has no session and no LLM loop, so `promptContext`, `maxSteps`,
`stt`/`llm`/`tts`/`s2s` and every voice knob are **compile errors** here, not
fields that quietly do nothing (and a `system-prompt.md` beside one is unread).
`greeting` stays; `requiredEnv` defaults to `["ASSEMBLYAI_API_KEY"]`, the one
key every step helper reads (`requiredEnv: []` opts out). `workflowApp()` is
`agent({ mode: "workflow-app", … })` with the discriminant already set — same
definition object out, so `aai build`, `aai dev` and `aai publish` treat it like
any other agent.

Reach for it when the user asks for something that outlives a request: an
overnight job, an upload that takes minutes, anything waiting on a third-party
callback. Reach for `agent()` when someone is on the line — a voice agent can
also START a workflow from a tool (`ctx.workflows.start(def, input)`) and answer
the turn, which is the other shape.

**Runs are DURABLE on the platform with no setup.** A deployed app's runs live
on the platform's own database, so they survive a restart, a redeploy and an
idle sandbox. There is nothing to enable.

Under `aai dev` without a `DATABASE_URL` they live in the process that started
them — you can submit the form, watch the run and read its result, and
everything in flight is lost when that process goes away. That is the honest
tradeoff, and it is what lets you build a workflow app before provisioning
anything.

**A workflow UPLOAD is durable with no setup either**, and this paragraph used
to say the opposite. An upload's record is a platform row and its bytes are
platform storage, so `api.upload`, `<FileField>` and the file-taking form hooks
outlive the sandbox exactly as the runs reading them do — a deployed app needs
no database of its own for either half. Under `aai dev` they are as temporary as
the runs above: the bytes go to a per-process temporary directory that a restart
abandons. There is no `ctx.db` at all — see "Persisting data" in `TOOLS.md`.

### A file in `workflows/` IS a workflow

**`workflows/<name>.ts` default-exporting a `workflow()` def is registered as
`<name>`**, the way a `tools/` file is a tool: a voice agent lists nothing on
`agent()`, a `workflowApp()` may list nothing either (`workflows` is optional —
the files ARE the product) or import the def into its `workflows` map to give
the page a typed name (below), and a tool imports `../workflows/digest.ts`
directly to start it. A file there with no default def — `prompts.ts`,
`media.ts` — is a helper and is skipped (a plain `{ description, run }` object
is a helper too: only `workflow()` makes a def); an explicit
`agent({ workflows })` entry wins a clash, with a warning, and the same def
declared under another name registers once, as declared. The declaration carries
the schema, the body is an ordinary exported async function of its input and a
`WorkflowContext`, and durability is a method call:

```ts
import { type WorkflowContext, type WorkflowInputOf, workflow } from "@alexkroman1/aai";
import { z } from "zod";

// workflows/digest.ts → registered as "digest". Declared in two phases so the
// body below can name `typeof digest` (see "Type the body's input").
const digest = workflow({
  description: "Summarize a link and file the digest",
  input: z.object({ url: z.url().describe("The link to digest"), limit: z.number().default(5) }),
  output: z.object({ url: z.string(), headline: z.string(), filedAt: z.string() }),
}).body(digestFlow);
export default digest;

export async function digestFlow(input: WorkflowInputOf<typeof digest>, ctx: WorkflowContext) {
  // `limit` is `number`, not `number | undefined` — the schema's default already ran.
  const summary = await ctx.step("summarize", () => summarize(input.url, input.limit));

  // Suspended, not blocked: the container is free to exit here and the run
  // resumes when it comes due. Six hours works the same as ten seconds.
  //
  // The first argument NAMES the wait, exactly as a step's name does, and for
  // the same reason: it is the wait's identity in the journal.
  await ctx.sleep("settle", 10_000);

  const filedAt = await ctx.step("file", () => file(summary));
  return { ...summary, filedAt };
}

async function summarize(url: string, limit: number) {
  // The whole Node runtime is available in a step: fetch, a model call, a
  // database. Not in the body.
  return { url, headline: `What ${new URL(url).hostname} says, in ${limit} points` };
}

async function file(_digest: { url: string }) {
  return new Date().toISOString();
}
```

`ctx.step(name, fn)` runs `fn` once, journals what it returned, and on every
later replay returns the journaled value without running it again. The step
functions themselves are ordinary functions — which is also what lets a spec
call one directly, with no engine in the path.

**Type the body's input from the SCHEMA, not by hand.** A hand-written parameter
is unchecked: `run` takes its input as a function PARAMETER, so it is
contravariant, and a body declaring a wider shape — or the same shape with one
field's optionality or default wrong — is assignable and compiles. A
`z.number().default(5)` against a body that writes `input.limit ?? 3` is the
sharp version: the schema guarantees `limit` is there, the `??` is dead, and the
two numbers disagree with nothing to report it. `WorkflowInputOf<…>` reads the
declaration instead, and in the body's own module it takes one of two spellings,
because `workflow({ input, run })` infers from the body while the body's
parameter names the def (`TS7022`):

- **The two-phase def**, as above:
  `workflow({ description, input, output }).body(digestFlow)` fixes
  `typeof digest` from the declaration alone, so the body may name it. Declare
  `output` — without one the completed run's result is `unknown`.
- **The schema itself**: `WorkflowInputOf<typeof digestInput>` for a named
  `z.object(…)` const, with the single-phase
  `workflow({ input: digestInput, run })` beside it.

`WorkflowRunOf<typeof digest>` types a `*_status` tool's snapshot (output
included); `WorkflowOutputOf` is on `@alexkroman1/aai/workflow-api`, for a
`client.tsx` parameterizing `useWorkflowRun<…>`.

Three rules, and all three fail silently if broken — nothing scans a body for
them:

- **The body replays from the top on every resume**, so it holds no live handle
  and makes no undurable decision — no `Date.now()`, no `Math.random()`, no
  `crypto.randomUUID()`, no `fetch`. The three commonest have methods of their
  own (`ctx.now()`, `ctx.random()`, `ctx.uuid()` — see below); anything else
  goes inside a `ctx.step`, whose result is journaled and returned unchanged on
  replay.
- **A step's arguments and return value cross a queue**, so they must be
  JSON-shaped and small. Put bytes in storage and pass the key.
- **A step gets no tool context.** There is no `ctx.db` and no `ctx.generate`
  inside one — see below for how it reaches the agent's env and a model anyway.
  A step reaches a database the way a tool does: its own client, its own
  credential from `requireStepEnv`.

**A step's NAME is its identity in the journal**, so write a string literal and
keep it stable: renaming one makes an in-flight run re-run that step. A single
call site inside a loop or a `mapConcurrent` fan-out is exactly what the scheme
is for — each reach gets its own entry — but two DIFFERENT call sites should not
share a name: the journal keys an entry by `(name, occurrence)`, so two sites
alias onto one counter and read each other's journaled results. Nothing detects
it.

**Per-step retries are an argument, not a property.** Pass `{ maxAttempts }`
where a step deserves more patience than the default three, and `{ maxWaits }`
where the expected failure is a RATE LIMIT: a `RetryableError` whose
`retryAfter` is still ahead (what `orFail(step*)` raises on a 429) is then a
wait, not an attempt, so the three attempts stay for the step's own failures:

```ts no-check
const digest = await ctx.step("summarize", () => summarize(input.url), {
  maxAttempts: 3,
  maxWaits: 6,
});
```

**And a step body can read which attempt it is on**, so a step may degrade
rather than fail — a smaller model on the last try beats a failed run:

```ts
import { stepInfo } from "@alexkroman1/aai/step";

declare function callModel(url: string, model: string): Promise<string>;

export async function summarize(url: string) {
  const step = stepInfo();
  // `undefined` outside a run — a spec calling this directly — which reads as
  // "not retrying", the same branch a first attempt takes.
  const model = step?.isLastAttempt === true ? "small" : "large";
  return await callModel(url, model);
}
```

Read `isLastAttempt` rather than comparing `attempt` against a number you have
written down: the ceiling lives at the `ctx.step` call site, and a body that
restates it degrades early on every run once the two disagree — silently, since
it still returns an answer. `stubStepInfo` from
`@alexkroman1/aai-runtime/testing` is how a test reaches the retry branch.

### A clock, a random number and a uuid: `ctx.now`, `ctx.random`, `ctx.uuid`

The three undurable reads a body most often wants, each journaled — read once at
the first reach, and the same value on every later walk:

```ts
import type { WorkflowContext } from "@alexkroman1/aai";

declare function charge(amount: number, idempotencyKey: string, jitter: number): Promise<void>;

export async function chargeFlow(input: { amount: number }, ctx: WorkflowContext) {
  const startedAt = await ctx.now(); // epoch ms, decided once
  const idempotencyKey = await ctx.uuid(); // still the same id after a crash
  const jitter = await ctx.random(); // one float in [0, 1), journaled per call

  await ctx.step("charge", () => charge(input.amount, idempotencyKey, jitter));
  return { elapsedMs: (await ctx.now()) - startedAt };
}
```

`ctx.uuid()` is what an idempotency key for a downstream API wants: minted once,
and the same value after a resume, so a retried request is recognisably the same
request rather than a second one. `ctx.random()` draws one float per CALL, so a
loop is correct as written; a BULK draw belongs in a step
(`ctx.step("jitter", () => Array.from({ length: 1000 }, Math.random))`), which
is one journal entry instead of a thousand.

Two rules:

- **Call them from the BODY, never inside a `ctx.step`** — the engine refuses
  one there and the message names the fix. Inside a step there is nothing to
  fix: a step's internals are not replayed, only its result, so a plain
  `Date.now()` in a step body is already durable and is what to write.
- **A `ctx.uuid()` is not a hook TOKEN.** `ctx.waitFor`'s token has to be
  DERIVED from the run's own input, because whoever signals is usually a tool
  and a tool cannot see the body's local variables. See below.

### Checking until it is done: `ctx.poll`

A body that submits a job and checks on it does not write the loop.
`ctx.poll(name, check, options)` runs each check as `ctx.step(name, check)` and
each wait as a durable `ctx.sleep(name, everyMs)`, journaled exactly as the
hand-written loop would be, and resolves `{ value, done, checks }` —
`done: false` with the latest reading once the budget (`floor(maxMs / everyMs)`
sleeps, a COUNT so a replay walks the same number) is spent:

```ts
import type { WorkflowContext } from "@alexkroman1/aai";

declare function checkJob(id: string): Promise<{ status: string; text?: string }>;

export async function awaitJob(id: string, ctx: WorkflowContext) {
  const job = await ctx.poll("job", () => checkJob(id), {
    everyMs: 10_000,
    maxMs: 60 * 60_000,
    done: (j) => j.status === "completed" || j.status === "error",
    // Park on the provider's callback FIRST, then poll — see the webhook rules.
    first: { waitFor: ctx.signalToken("job"), timeoutMs: 20 * 60_000 },
    // Said once, in its own journaled step, when the poll outlasts a minute.
    slowAfterMs: 60_000,
    onSlow: "Still waiting on the provider.",
  });
  if (!job.done) await ctx.report("gaveUp", `Gave up on job ${id} after ${job.checks} checks.`);
  return job.value;
}
```

`done` is called on the JOURNALED value, so it must be a pure function of it.
`ctx.report(name, line)` is one journaled step around `stepReport` — the
narration a body writes between steps. Transcription has this whole shape
packaged as `transcribeUploadDurably` (below).

### Waiting: `ctx.sleep` and `ctx.waitFor`

Both SUSPEND the run — the body stops, the container is free, and the engine
brings the run back — so a long wait costs nothing while it runs.

**How long a wait really survives is a property of the run STORE.** On the
platform it is durable with no setup, and a self-hosted deployment with a
`DATABASE_URL` is durable too — the wait outlives the body, the worker and the
process. Under `aai dev` without a `DATABASE_URL` the store is memory, so a wait
lives only as long as the dev server. The boot line reports which one is in
play.

```ts no-check
// A label, then a duration in milliseconds or an absolute Date. The label is
// also the sleep's correlation id, which is what `wakeUp` names.
await ctx.sleep("review-window", 6 * 60 * 60 * 1000);

// Until somebody outside the run answers — a tool's
// `ctx.workflows.signalRun(def, "session", "approval", payload)`, or a delivery
// to a webhook URL minted from `ctx.signalToken("approval")`. Both hops reach
// the same waitpoint.
const approval = await ctx.waitForSignal<{ approved: boolean }>("approval", {
  timeoutMs: 120_000,
});
if (approval === undefined) return { published: false, reason: "nobody approved" };
```

Five things worth knowing:

- **A wait's NAME is its identity, exactly like a step's.** A sleep's `label`
  and a `waitFor`'s token are what the journal keys the wait on
  (`sleep!<label>#<occurrence>`, `hook!<token>#<occurrence>`), so make a label a
  string literal, give two call sites two labels, and let a loop reuse one — the
  occurrence count separates the iterations. This is what makes a wait behind an
  `if` safe: the body can reach a different NUMBER of waits on two walks and
  each one still finds its own record.
- **Nobody spells the token.** `ctx.waitForSignal(label)` waits on
  `<workflow>:<key>:<label>`, minted from the run's declared name and its
  `StartOptions.key` (`ctx.key`); `ctx.signalToken(label)` hands the same token
  to a step, and `ctx.workflows.signalRun(def, key, label, payload)` answers it
  from a tool — `"session"` there is the session's key
  (`agent({ workflowKey })`, else the session id), the key a tool's `start` uses
  by default. A run started with NO key has no token, and both body methods
  throw rather than mint one from `undefined`. `signalRun` HOLDS a payload that
  lands before the body reaches its wait (`holdMs`), which is the tool that
  starts a run and answers its first question in the same turn.
  `ctx.waitFor(token)` remains for a token you own.
- **`timeoutMs` resolves `undefined` when the window closes unanswered.** A
  closing window is an outcome to branch on, not a failure, and the engine
  closes the hook as it shuts so a late answer cannot change what already
  happened.
- **Racing two independent waits WORKS** (the run suspends once, on the
  earliest), but a deadline ON a wait is `timeoutMs`: it CLOSES the hook before
  the body continues, so a late signal cannot change a window already timed out.
- **`ctx.workflows.wakeUp(runId, { correlationIds: [id] })`** ends a sleep
  early, which is how a "send it now" tool cuts a scheduled wait short. Naming
  no ids wakes every outstanding SLEEP and deliberately not a `waitFor`
  deadline, so cutting a schedule short cannot also close an approval window.
- **A SUSPEND is not free, so `ctx.sleep` is not a `setTimeout`.** A wait costs
  a journal write to record it, a queued delivery to bring the run back, and a
  fresh WALK of the body — measured on a deployed agent at roughly a second of
  overhead around the sleep itself, on top of whatever you asked for. A sleep
  shorter than the round trip that records it never suspends AT ALL —
  `ctx.sleep("beat", 100)` is as free as `0` — while anything longer pays the
  whole cost.

  So a sub-second pause is not what this is for. For a short backoff inside a
  step, use an ordinary timer (`sleep` from `@alexkroman1/aai/internal`) — a
  step body may not call `ctx.sleep` anyway, and the engine refuses one that
  does. Use `ctx.sleep` for a wait you want to SURVIVE the process, which is the
  thing a timer cannot do. A body that polls in a loop pays the suspend per
  iteration, which is the strongest argument for the next section: park on the
  callback.

#### A third-party callback is an OPTIMIZATION over a reconciling read

The webhook route is how a payment provider, a transcription service or an
approval mailer resumes a run, and `meeting-recap-agent` is the worked example —
it hands AssemblyAI a `webhook_url` and parks on the delivery instead of polling
for twenty minutes. Five things about that shape, every one a trap somebody has
already paid for:

- **Mint it with
  `stepWebhookUrl(ctx.signalToken("transcript"), { optional: true })`, from
  inside the step that hands it over.** That is the step-side half of
  `ctx.workflows.publicWebhookUrl` — the tool-side one needs a `ToolContext`,
  which a step is not handed. `optional` answers `undefined` when the deployment
  cannot mint one, so the step passes "no callback" on rather than failing a run
  over a missing optimization; without it the call THROWS. And note
  `requireStepEnv("AAI_PUBLIC_BASE_URL")` is NOT a substitute — the public base
  URL is a boot parameter of the deployment, not one of the agent's own secrets,
  so that read is `undefined` in production precisely where the value exists.
- **Return the callback FACT from the step, and branch on that.** Whether a
  callback was registered decides whether the body parks, and a body may only
  branch on values that came out of the journal. Mint inside the step's function
  — it runs once, on first execution, never on a replay — and answer
  `{ id, callback }`.
- **Keep the poll as the TIMEOUT arm.** A webhook is one HTTP POST from a third
  party with no delivery guarantee you control: the sender gives up after its
  own retry budget, a deployment may not know its public URL, and a delivery
  that lands before your body reaches its wait is answered `404` and dropped. So
  give the wait a `timeoutMs` and let an unanswered window fall through to the
  read — which is `ctx.poll` with `first: { waitFor, timeoutMs }` in one call,
  and `woken` on its result says which arm answered.
- **Wait for the EDGE, not the answer.** Treat the payload as "something
  happened, go look" and get the fact from the far side's own API under your own
  credential. That is what makes an unauthenticated callback route safe: a
  forged delivery on a guessed token costs one extra read and changes no
  outcome. The route authorizes on the TOKEN and reads no other header, so a
  sender's own auth-header option is ignored.
- **One token, ONE `waitFor` per run.** A token is claimed for the life of its
  run and given back when the run goes terminal, so a second `ctx.waitFor` on
  the same token — a wait written inside a loop — THROWS. A throw is not a
  suspend, so a body with a `catch` will treat it as a failed run and start
  compensating. Park once, outside the loop.
- **You cannot test it under `aai dev` without a tunnel.** `publicUrl` there is
  `http://localhost:<backend port>`, which no third party can reach — so the
  delivery never arrives and the run silently takes the fallback.
  `aai dev --tunnel` is what makes it reachable.

### Testing a workflow body

Steps are ordinary exported functions, so a spec imports and calls them. The
BODY needs an engine, and there are two, for two different questions.

**"What did the body ask for?"** — `createWorkflowContext` from
`@alexkroman1/aai-runtime/testing`. It runs the steps and records the names, the
retry policies and the sleeps, over one walk with no journal. Nothing replays,
so a spec built on it must not claim to test durability.

```ts no-check
import { createWorkflowContext } from "@alexkroman1/aai-runtime/testing";

const ctx = createWorkflowContext({ runSteps: false });
await digestFlow({ url: "https://example.com/a" }, ctx);

expect(ctx.steps.map((s) => s.name)).toEqual(["fetchArticle", "summarize", "file"]);
expect(ctx.steps.find((s) => s.name === "summarize")?.maxAttempts).toBe(6);
expect(ctx.slept).toEqual([{ until: 10_000 }]);
```

**"Is the run actually durable?"** — `runWorkflow` from
`@alexkroman1/aai-runtime/testing`. It starts the declared workflow on the real
replay engine over an in-memory journal, one delivery at a time, with a
suspension RECORDED rather than waited out. So a body that sleeps six hours
costs a spec nothing, and the run really suspends, really resumes off its
journal, and really survives a restart.

```ts no-check
import { runWorkflow } from "@alexkroman1/aai-runtime/testing";
import agentDef from "virtual:aai/agent";

// Parks on the wait instead of blocking, with the work before it journaled.
// Named through the AGENT, so the name is checked and the output typed.
const run = await runWorkflow(agentDef, "digest", { url: "https://example.com/a" });
expect(run.status).toBe("running");
expect(run.wakeAt).toBeGreaterThan(Date.now());
expect(run.steps.map((s) => s.name)).toEqual(["fetchArticle", "summarize"]);

// Ends the wait the way `ctx.workflows.wakeUp` does, and the body continues.
await run.advanceSleep();
expect(run.status).toBe("completed");
expect(run.deliveries).toBe(2);
```

Three more things it can do, each the thing a durable body is written for:

- `run.signal(token, payload)` answers a `ctx.waitFor`, so an approval gate is
  testable without a second process.
- `{ crashAt: "summarize" }` kills the first delivery that reaches that step,
  before its body runs — a worker that died mid-run. `await run.restart()` then
  boots a fresh engine over the same journal, and only the step that never
  settled runs again.
- `{ journal }` shares one store between runs, so a spec can assert what a
  second run sees.

Stub the steps' collaborators at the seams they really use — a step's HTTP goes
through ONE published `stepFetch` slot, so a model call, a page fetch and a
transcription are all answered there, and `installStubWorld` composes them in
the one order that works, seeds `ASSEMBLYAI_API_KEY`, and hands back every
fake's call log:

```ts no-check
import { installStubWorld } from "@alexkroman1/aai-runtime/testing/vitest";

const world = installStubWorld({
  model: '{"headline":"H","points":["a"]}',
  pages: { "https://example.com/a": { body: PAGE_HTML } },
});
expect(world.model[0]?.prompt).toContain("example.com");
```

### A step's env, and calling a model from one

A step has no `ctx`, so the two things tool code takes for granted come from
`@alexkroman1/aai/step` instead. Import them from THERE and not from
`@alexkroman1/aai` — a `workflows/*.ts` module is bundled separately, and the
root barrel would drag the whole SDK into that bundle.

```ts
import { stepEnv, stepGenerate } from "@alexkroman1/aai/step";
import { orFail } from "@alexkroman1/aai/step-errors";

async function summarize(text: string) {
  // The agent's env by name — the same values a tool reads from `ctx.env`.
  // `requireStepEnv` fails naming the key; `stepEnv` returns undefined.
  const style = stepEnv("DIGEST_STYLE") ?? "plain";

  // One model call, on the agent's own ASSEMBLYAI_API_KEY and default model.
  return await orFail(stepGenerate)(`${style} summary of:\n\n${text}`, {
    system: "Reply with two sentences and nothing else.",
  });
}
```

Two things to know. **The env is what `.env` and `aai secret put` declare** —
not your shell, even under `aai dev`, so that a step reads the same values
before and after a deploy. List what you read in `requiredEnv` and a deploy
checks it for you. And **`stepGenerate` is not `ctx.generate`**: it is one
request to the AssemblyAI LLM Gateway, with no tools and no structured output,
because bundling the AI SDK into a step artifact costs megabytes on every
deploy. Use `orFail(stepGenerateJson)` with a Zod `schema` if you need a shape.

### From a step, wrap the call in `orFail`

`orFail` (`@alexkroman1/aai/step-errors`) wraps any `/step` call that can fail
remotely, classifying its failure, and **inside a step the wrapped call is the
one to use**:

```ts
import { stepFetch, stepGenerateJson, stepTranscribeSubmit } from "@alexkroman1/aai/step";
import { orFail } from "@alexkroman1/aai/step-errors";
import { z } from "zod";

const Reply = z.object({ headline: z.string() });

export async function digest(url: string, audioUrl: string) {
  const page = await (await orFail(stepFetch)(url)).text(); // a 404 stops, a 503 retries
  const reply = await orFail(stepGenerateJson)(page, { schema: Reply });
  const job = await orFail(stepTranscribeSubmit)(audioUrl);
  return { headline: reply.headline, transcriptId: job.id };
}
```

It covers `stepGenerate`, `stepGenerateJson`, `stepFetch`, `stepTranscribeSync`,
`stepTranscribeUpload` / `Submit` / `Poll` and `sendToChannel` (`/channels`) —
and any call of your own that throws a `Response` or an error carrying
`retryable`. Around `stepFetch` it also turns a NON-2XX RESPONSE into a throw:
`stepFetch` resolves with a `404` rather than raising it.

The whole of what `orFail` adds is `throwStepError`, and that is worth having
because the engine's retry policy is decided by WHICH error a step throws. Raw,
every failure looks the same to it: a bad API key is retried until the attempts
run out, and a rate limit backs off for the engine's default one second while
the delay the gateway itself named sits unread on the error. Classified, a
terminal failure raises `FatalError` and stops, and a transient one raises
`RetryableError` carrying the far side's own `Retry-After`. That matters most
where this SDK encourages a fan-out, because N steps hit a rate limit together
and a second later all N ask again.

**Reach for the raw call when the failure is not simply a failure** — a `404`
that means "already deleted", a `4xx` whose body decides which advice to print.
Then classify it yourself: `throwStepError(err)`, `throwFatalStepError(err)` to
stop outright, `toStepError(cause, message)` to build the error without
throwing, or `throwFfmpegStepError(err)` for a media failure, whose default runs
the other way (only a `timeout` or an `aborted` is worth another attempt). **A
decision that is a pure function of the input is fatal on its first attempt**:
`orFatal(() => parseWav(head, size), { when: UnsupportedRecordingError })` makes
that one class terminal and passes everything else through unchanged;
`fatalOn((err) => …, fn)` is the same with a predicate.

**Why the split exists, since the wrapped call is what you usually want:**
importing from here is the OPT-IN, and `/step` is not written only for a step:
`mapConcurrent` bounds a rate-limited call anywhere, `stepFetch` is an ordinary
HTTP client, and your specs drive exported steps directly. None of those callers
has a retry budget to burn, so none should meet a vocabulary whose whole subject
is one. A step pays nothing for the extra import line.

### Media, big files, and transcription from a step

Three more subpaths a `workflows/*.ts` module can reach, all with the same
bundling rule as `/step` — import them there, never through the root barrel:

- **`@alexkroman1/aai/step`** —
  **`transcribeUploadDurably(ctx, uploadId, { params?, everyMs?, maxMs? })`** is
  the whole async job from the BODY: upload, submit and poll as three journaled
  steps under fixed names (`TRANSCRIBE_DURABLY_STEPS`), each call classified,
  and a budget that runs out throwing a `TranscribeError` naming the transcript
  id — the job is still finishing on the provider's side, so the sentence says
  where to read it rather than transcribing twice. It resolves the `Transcript`
  plus `source`, the upload's name. The primitives stay for another shape:
  `stepTranscribeSync(bytes)` for a short recording, or `stepTranscribeUpload`
  (resolving `{ audioUrl, source, size }`) → `stepTranscribeSubmit` →
  `stepTranscribePoll`, plus `TranscribeError` and the `TRANSCRIBE_*` limits.
  `stepTranscribeDelete(id)` removes a job afterwards — a saga's undo or a
  retention step — and resolves `{ deleted: false }` on a `404`, so a replayed
  undo is not a failure. (There is no `/transcribe` subpath.) Wrap each in
  `orFail` as above: a provider refusal — a container it will not read, a
  recording with no speech — arrives with `retryable: false`, and unclassified a
  step re-uploads the same bytes until its attempts run out.
- **`@alexkroman1/aai/ffmpeg`** — `transcodeToWav(bytes, { sampleRate })`,
  `runFfmpeg(args)`, `probeMedia(source)` for duration and stream info, and
  `FfmpegError`/`isFfmpegError`. Under `aai dev` it needs ffmpeg on your PATH; a
  `missing-binary` failure says so and carries the install line.
- **`@alexkroman1/aai/step-files`** — for a recording too big to hold in memory.
  **`transcodeUpload(uploadId, { args, output, probe? })`** — `args` is
  `(source, out) => string[]`, `output` is `{ name, type }` — is the whole
  materialize → ffmpeg → store shell as one step result
  (`{ id, size, bytes, info?, ffmpegMs, stderr }`), with the standing flags
  (`-nostdin`, the one whose absence hangs a guest) prepended for you.
  Underneath: `readUploadToFile(uploadId, path)` streams an upload to disk,
  `writeUploadFromFile(path)` streams one back, and `withTempDir(work)` gives
  both a directory that is cleaned up even when the step throws.

```ts no-check
import { probeMedia, runFfmpeg } from "@alexkroman1/aai/ffmpeg";
import { throwFfmpegStepError } from "@alexkroman1/aai/step-errors";
import { readUploadToFile, withTempDir } from "@alexkroman1/aai/step-files";

export async function measure(uploadId: string) {
  return await withTempDir(async (dir) => {
    const path = `${dir}/input`;
    // Read the upload ONCE. A five-step version reads it five times, and on a
    // 700 MB recording that is the expensive part by an order of magnitude.
    await readUploadToFile(uploadId, path);
    const media = await probeMedia(path).catch(throwFfmpegStepError);
    return { durationMs: media.durationMs };
  });
}
```

`call-audit-workflow` is the worked example for all three at once.

### Posting somewhere — `@alexkroman1/aai/channels`

A run that finishes while nobody is on the line needs somewhere to put the
result. `slackChannel({ webhookUrl })` (or `textbeltChannel({ key, to })`, an
SMS) names a destination and `orFail(sendToChannel)(channel, message)` posts to
it:

```ts no-check
import { type ChannelMessage, sendToChannel, slackChannel } from "@alexkroman1/aai/channels";
import { requireStepEnv } from "@alexkroman1/aai/step";
import { orFail } from "@alexkroman1/aai/step-errors";

export async function announce(headline: string, points: string[]) {
  const message: ChannelMessage = {
    text: headline,
    sections: points.map((point) => ({ body: point })),
  };
  return await orFail(sendToChannel)(slackChannel({ webhookUrl: requireStepEnv("SLACK_WEBHOOK_URL") }), message);
}
```

The webhook URL is a secret like any other — declare it in `requiredEnv` and set
it with `aai secret put`. A channel's credential is its DESTINATION and is
passed in, so no channel reads an env var of its own. `ChannelMessage` is
rendered per platform, so the same message is legal on a channel kind added
later; `isSlackWebhookUrl` / `isSlackWorkflowTriggerUrl` validate a pasted URL
before a run depends on it, and `explainChannelFailure` turns a refusal into a
sentence a person can act on. `podcast-digest-workflow` is the worked example.

### What a voice agent says about a run

Declare `describeRun(run)` and `cancelNote` on the def and the `workflow_status`
/ `workflow_progress` / `workflow_cancel` builtins speak them (`TOOLS.md`,
"Starting a run from a tool"): `describeRun` is handed the typed snapshot once
the run is terminal, and `cancelNote` is what a cancel says on top of the fact —
on this engine a cancel runs no compensations, so a note that says what stays
behind is honest. `describeRun(def, run)` (the function) is the same sentence
for a route handler.

### Placing a call from a run

`stepPlaceCall({ carrier, to, from, brief: { id, prompt } })` dials out through
this agent's `/phone`; the `brief` rides the call signed with `CALLS_API_KEY`
(`briefSecretEnv` names another variable), and the answering session reads it
back with `readCallBrief(call, secret)` — a stream that presents no valid
signature answers `undefined`, so a tool refuses it. How the call went is on
`onSessionEnd`'s `ctx.transcript`, keyed by nothing: every committed line of
that session, oldest first. The route that accepts the brief from the app's own
callers is `apiKeyRoute({ env: "CALLS_API_KEY" }, handler)` (`AGENT-API.md`).
`outbound-call-agent` is the worked example.

### Reaching a device after the call

A run reaches a device holding `WS /inbox?client=<id>` open: a tool passes
`sessionClientId(ctx)` to the run, and a step's `stepNotifyClient` throws a
retryable error until the device acks. Test: `stubClientInbox`. `?client=` also
makes a device one conversation across connects (self-hosted): `sessionContext`,
`onSessionEnd`, `stepClientTranscript`; its id is the only key. A page is a
device too: `mountClient({ client: "auto" })` keeps a per-browser id;
`useInbox({ onNotice })` holds the inbox (busy mid-call) and plays notices;
`useClientId()`/`useSessionId()` read the ids. Also: `useTapToTalk`,
`useConversationLog`, `useRoute`, `createStoredValue`.

### A step's HTTP: use `stepFetch`, not `fetch`

Any outbound request from a step goes through `stepFetch` (also
`@alexkroman1/aai/step`). Not a style preference: `fetch` is the wrong call from
a step, for a reason the call site does not show:

```ts no-check
import { multipartBody, stepFetch, StepTransportError } from "@alexkroman1/aai/step";

async function transcribeChunk(key: string, bytes: Uint8Array, index: number) {
  // Multipart as BYTES. Never a `FormData` — see below.
  const part = multipartBody({
    name: "audio",
    filename: `chunk-${index}.wav`,
    type: "audio/wav",
    bytes,
  });

  const response = await stepFetch("https://sync.assemblyai.com/transcribe", {
    method: "POST",
    headers: { Authorization: key, ...part.headers },
    body: part.body,
    // Nothing here has a deadline of its own, and a hung request inside a step
    // is a run that never finishes rather than one that retries.
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw stepFailure(response);
  return await response.json();
}
```

**`fetch` speaks HTTP/2, and a fan-out is the worst case for that.** Node's
global `fetch` offers `h2` in ALPN and the far side decides; a server that takes
it gets every concurrent request from your process multiplexed onto ONE TCP
connection, sharing one flow-control window: fine for small JSON, pathological
for `mapConcurrent` over large bodies (8 concurrent 17.66 MB uploads: `fetch`
landed 14 of 16 at p50 8094ms, HTTP/1.1 16 of 16 at p50 3037ms).

**The two it lost matter more than the latency.** On HTTP/2 a capacity limit
arrives as a _stream reset_ — `NGHTTP2_ENHANCE_YOUR_CALM` — and a stream error
carries no HTTP status, so `isTransientStatus` and `retryAfter` cannot see it.
Every sibling in the batch then retries in lockstep into the same reset,
exhausts the step's attempts, and fails the run with `TypeError: fetch failed`,
whose real cause is two `cause` hops down where nothing prints it. Over HTTP/1.1
the identical limit arrives as `503` with `retry-after`, which your retry policy
already reads.

Three rules come with it:

- **Bodies are BYTES or a string.** Never hand a `FormData`, `Blob`, `File`,
  `Headers` or `Request` to a step's fetch: those are branded objects, checked
  against the classes of whichever undici the fetch came from, and a foreign one
  is silently stringified — `Content-Type: text/plain` with the 17-byte body
  `[object FormData]`, answered `415`. `multipartBody()` is how a file becomes
  bytes.
- **A connection failure is a `StepTransportError`**, distinct from a response
  with a bad status because only the first is unclassifiable. It names its whole
  `cause` chain, and `err.codes` is what to branch on (`ECONNRESET`,
  `ETIMEDOUT`, …).
- **Test it with `stubStepFetch`** (`@alexkroman1/aai-runtime/testing`), not
  `vi.stubGlobal("fetch", …)`. The global stub passes — an unpublished slot
  falls back to it — while asserting a path production does not take, and it
  cannot see the request body as bytes.

`stepGenerate` already goes through this, so a step that only calls a model gets
it for free.

### A step can SPEAK, and store the file it made

A workflow whose answer is a FILE — a summary read aloud, a rendered image, a
generated PDF — needs two things a first draft reaches for and misses. Both are
on `@alexkroman1/aai/step`, and `spoken-summary-workflow` shows the whole round
trip.

```ts
import { stepSpeakToUpload } from "@alexkroman1/aai/step-files";

export async function narrate(script: string) {
  // Speak, master (wav, or mp3 through ffmpeg) and store, as ONE step result.
  const spoken = await stepSpeakToUpload(script, { voice: "aai-kyla", name: "summary.wav" });
  return { audio: spoken.id, durationMs: spoken.durationMs };
}
```

Underneath are `stepSpeak(text, { voice })` and
`stepWriteUpload(bytes, { name, type })` on `@alexkroman1/aai/step`, for a step
that does something with the audio between the two. **`stepSpeak` is
`stepGenerate` for the voice.** A step is handed no `ToolContext`, so the
provider stack your `agent()` declares is not in scope — and the session TTS
surface would not help anyway: it is an event stream wired into a live
pipeline's playback, and a step has no turn to be part of and has to return a
value. So this is the smaller thing: text in, the whole utterance out as a WAV,
on the same `ASSEMBLYAI_API_KEY` everything else uses. Voices come from
`ASSEMBLYAI_TTS_VOICES` (`@alexkroman1/aai`, or `/tts`) — read that list rather
than typing an id, because a wrong one is refused _after_ the socket opens and
produces silence rather than an error. The `AssemblyAITtsVoice` type gives you
autocomplete over it and nothing more: it accepts any string, so that a voice
the service adds after this release still compiles.

**`stepWriteUpload` is `stepReadUpload`'s other direction, and you need it.** A
run's output is read back as JSON, so audio cannot travel in one — the same rule
that keeps an uploaded recording's bytes out of a run's INPUT, arriving at the
other end of the run. Store the bytes, return the **id**, and let the page fetch
it with `api.download(id)`. A step that wants the record rather than the bytes
reads it with `stepUploadInfo(id)`, which answers an `UploadInfo` — the name,
the size stored so far, and whether that is all of it.

Three rules come with it:

- **Speak and store in ONE step.** A step is journaled by its return value, so
  an id is replayed on a resume and bytes are not. Split in two, the audio
  crosses the queue between them every time the run resumes.
- **A retried step writes a SECOND upload** and abandons the first — the store
  cannot know two calls meant one file. That is the price of the step being
  retryable at all, and it is the right trade.
- **Name and TYPE what you store.** The byte route serves the `type` it was
  given, and a browser will not play inline a file it was handed as
  `application/octet-stream`.

On the page, `api.download(id)` answers a `Blob`, not a URL — the byte route
takes the same bearer every other route does, and neither `<audio src>` nor
`<a href>` can send one, so a page built on a URL works in `aai dev` and 401s
once the agent has a token. `URL.createObjectURL(blob)` is what those elements
take; revoke it when the id changes.

Test both with `stubSpeech()` and `stubUploads(files, { writable: true })`
(`@alexkroman1/aai-runtime/testing`). The write half is opt-in on purpose: a
store that silently accepted writes could not fail a spec whose step stored a
file nobody meant it to.

### A builtin's failure is its RESULT, so narrow it

`webSearch`, `visitWebpage` and `fetchJson` (`@alexkroman1/aai/tools`) answer
their result `| ToolFailure` — `WebSearchHit[]`, `WebPage` (`{ url, content }`)
and your own `T` respectively. They do not throw on an HTTP failure, a bot
challenge or an oversized body, because a tool usually wants to hand the model
something useful rather than fail the turn:

```ts no-check
import { webSearch } from "@alexkroman1/aai/tools";
import { isToolFailure } from "@alexkroman1/aai/utils";

const found = await webSearch({ query, maxResults: 4 });
// NOT `found ?? []` — a REFUSED search would then read as an empty web.
if (isToolFailure(found)) return `That search failed: ${found.error}`;
// A top-level array of `{ title, url, description }` — there is no `.results`.
return found.map((one) => one.url);
```

**`?? []` is the mistake, and it is a quiet one.** Both shipped templates that
search wrote it, and one of them had a `catch` for this exact failure — which
never ran, because a `catch` cannot see a returned value. DuckDuckGo refuses
often enough that the empty answer is routine, and to the model "no results" and
"the search was blocked" are different facts: told the first, it concludes the
pages do not exist and tries again with different words until its budget is
gone.

`webSearch` and `visitWebpage` take no type argument: the SDK owns their shapes,
so a seam that fakes them is typed `typeof webSearch` rather than a restated
shape. An UNTYPED `fetchJson(url)` stays loose past the narrowing — naming a
shape is what asks the compiler to check the fields you read.

### The page

A workflow app's `client.tsx` mounts with `mountPage()` rather than
`mountClient()` — there is no session to build, so no socket, no audio graph and
no microphone request. Everything else is the same file, React and Tailwind
included.

```tsx no-check
import { mountPage, useWorkflowSubmit, WorkflowPendingNote } from "@alexkroman1/aai-ui";
import "@alexkroman1/aai-ui/styles.css";
import type agentDef from "./agent.ts";

export function App() {
  // Typed by the APP: "digest" is checked against what agent.ts DECLARES in
  // `workflows`, the input against its schema, and `run.output` by its output
  // schema. A def that declares none refuses every name here; a workflow the
  // build discovered from `workflows/<name>.ts` is not on the def's type, so
  // reach it by the untyped form — `useWorkflowSubmit("digest")` — or declare
  // it in `workflows` to type the page.
  const submission = useWorkflowSubmit<typeof agentDef>("digest");
  const { run, pending, submit } = submission;

  return (
    <main>
      <button type="button" onClick={() => submit({ url: "https://example.com" })}>
        Digest
      </button>
      <WorkflowPendingNote submission={submission} />
      {run?.status === "completed" && <h2>{run.output.headline}</h2>}
      {pending && <p>Working.</p>}
    </main>
  );
}

mountPage({ name: "Link Digest", component: App });
```

The run starts as soon as the RUN EXISTS, not when it finishes — that is the
whole mechanism. The run id is the entire client state, so it survives a reload
(the hook finds it again by a per-tab key; `{ key: { storage: "local" } }`
outlives the tab), a different device, or `curl`. The same page over raw
primitives is `createWorkflowApi()` + `api.start("digest", input)` +
`useWorkflowRun<WorkflowOutputOf<typeof digest>>(runId)`; `link-digest-workflow`
writes it that way. A run's snapshot carries `startedAt` and `settledAt`, so a
page needs no clock of its own.

The same routes are scriptable, which is the other half of having an API:

```text
GET    /workflows                 → the declared workflows, with input schemas
POST   /workflows/runs            → { runId }   body: { workflow, input?, key?, wait? }
GET    /workflows/runs/:id        → a run snapshot
DELETE /workflows/runs/:id        → cancel
GET    /workflows/runs/:id/events → SSE
```

// Copyright 2026 the AAI authors. MIT license.
/**
 * `ctx.workflows` — the {@link WorkflowClient} implementation, over whatever
 * engine {@link WdkAdapter} is backed by.
 *
 * There is no engine in this file and there is not meant to be one. Every method
 * is a translation between the authoring vocabulary and the adapter's:
 *
 * | ours | adapter |
 * | --- | --- |
 * | `start(def, input, { key })` | `start(name, [input])` + our key index |
 * | `get(runId)` | `getRun(runId)` |
 * | `find(def, key)` | key index → `getRun` per id |
 * | `recent(def)` | `listRuns(name)` |
 * | `cancel(runId)` | `cancel(runId)` |
 * | `wakeUp(runId)` | `wakeUp(runId)` |
 * | `stream(runId)` | `readStream(runId)` |
 * | `listing()` | the declared `workflows` record |
 *
 * That the adapter is injected rather than imported is what lets this module be
 * specified with no engine, no journal and no database — `workflow/client.test.ts`
 * passes a fake, and `eval/workflow-engine.ts` passes an in-process one.
 *
 * ## A workflow has ONE name now
 *
 * The DevKit recorded a run under its COMPILER's identifier while ours was the
 * key in `agent({ workflows })`, and the missing translation silently emptied
 * `recent` and mislabelled every snapshot. The engine now records the declared
 * name, so the declared map is the only index — read by IDENTITY through
 * `declaredWorkflowName` (`sdk/workflow-names.ts`), which is `resolve`'s to
 * explain. `findByKey`/`cancelAll` are composed of `find`/`cancel` in
 * `client-keyed.ts`.
 */

import {
  checkRunMeta,
  declaredWorkflowName,
  formatSchemaIssues,
  nearestNames,
  SESSION_KEY,
  toToolJsonSchema,
  workflowSignalToken,
} from "@alexkroman1/aai/host-internal";
import { mapConcurrent } from "@alexkroman1/aai/step";
import { errorMessage, omitUndefined } from "@alexkroman1/aai/utils";
import {
  type AnyWorkflowDef,
  DEFAULT_SIGNAL_HOLD_MS,
  type FindByKeyOptions,
  type FindOptions,
  type SignalOptions,
  type StartOptions,
  type StreamOptions,
  type WakeUpOptions,
  type WorkflowClient,
  type WorkflowDef,
  type WorkflowRunMeta,
  type WorkflowRunSnapshot,
  type WorkflowRunStatus,
  type WorkflowSummary,
  workflowNameOf,
} from "@alexkroman1/aai/workflow-api";
import type { Logger } from "../logger.ts";
import { WorkflowRequestError } from "./_request-error.ts";
import { cancelAllByKey, findByKeyAcross, keyedFind, liveByKey } from "./client-keyed.ts";
import { resolveFindLimit, type WorkflowKeyStore } from "./keys.ts";
import { normalizeRunLabel } from "./run-label.ts";
import { workflowWebhookUrl } from "./serve.ts";
import type { WdkAdapter, WdkRunRecord, WdkStreamOptions } from "./wdk-types.ts";

// The WDK seam's types live next door and are re-exported here, because this is
// the module whose parameter they are and the one `/runtime` publishes them from.
export type { WdkAdapter, WdkRunRecord, WdkStreamOptions } from "./wdk-types.ts";

/**
 * How many runs a listing reads at once.
 *
 * `find` and `recent` are bounded by `resolveFindLimit`, whose ceiling is
 * `MAX_WORKFLOW_FIND_LIMIT` (100) — so an unbounded `Promise.all` over the
 * result let ONE request put 100 concurrent reads on the app's Postgres, a pool
 * this shares with the runtime's other stores. The route is fail-open
 * unless the operator set `AAI_WORKFLOW_API_TOKEN`, so the caller does not have
 * to be trusted for that to matter.
 *
 * Eight rather than a tuned number: the reads are short and the point is a
 * CEILING, not a throughput target — the tail of a 100-run listing is dominated
 * by the slowest batch either way.
 */
const RUN_READ_CONCURRENCY = 8;

/**
 * `StartOptions.meta` as the engine is handed it: checked, frozen, `undefined`
 * for none. A refusal is a {@link WorkflowRequestError}, as a refused input is.
 */
function metaOf(meta: unknown): WorkflowRunMeta | undefined {
  try {
    return checkRunMeta(meta);
  } catch (err) {
    throw new WorkflowRequestError(errorMessage(err), { cause: err });
  }
}

/**
 * `FindOptions.statuses` as a predicate over the raw record — applied after the
 * `limit` newest are read, exactly as `findByKey` applies its own — or
 * `undefined` to keep every record.
 */
function statusFilter(
  statuses: readonly WorkflowRunStatus[] | undefined,
): ((record: WdkRunRecord) => boolean) | undefined {
  if (statuses === undefined) return undefined;
  const wanted = new Set<string>(statuses);
  return (record) => wanted.has(record.status);
}

/** What a client needs to serve `ctx.workflows`. */
export type WorkflowClientOptions = {
  /** The agent's declared workflows, keyed by the name they are declared under. */
  workflows: Readonly<Record<string, WorkflowDef>>;
  /**
   * Where correlation keys are recorded. One of the three stores in
   * `workflow/keys.ts` — the platform's index for a deployed guest, an app's own
   * Postgres for a self-hosted one, memory under `aai dev`; `selectKeyStore`
   * (`workflow/runtime.ts`) is what picks between them.
   */
  keys: WorkflowKeyStore;
  /**
   * The engine's entry points, injected rather than imported so this module can
   * be specified without one. Production passes `createInProcessWorkflowEngine`
   * (`workflow/in-process.ts`); an eval passes `eval/workflow-engine.ts`.
   */
  wdk: WdkAdapter;
  /**
   * This agent's own public base URL — origin plus, on the platform, the slug.
   * The only thing `publicWebhookUrl` can be built from; absent, it throws.
   *
   * Passed in rather than read from the environment, because the SDK must not
   * know the platform's vocabulary: `AAI_PUBLIC_BASE_URL` is a boot key of the
   * harness↔bundle contract, and sniffing it here would make the SDK's behaviour
   * depend on a variable only one of its three deployments sets.
   */
  publicUrl?: string | undefined;
  logger: Logger;
};

/**
 * Create the client tool code sees as `ctx.workflows`.
 *
 * @internal
 */
export function createWorkflowClient(opts: WorkflowClientOptions): WorkflowClient {
  const { workflows, keys, wdk, publicUrl, logger } = opts;

  /**
   * The declared name of a workflow, by IDENTITY against `agent({ workflows })`.
   *
   * Identity rather than a `name` field on the def is what keeps that record the
   * single source of the name: a workflow declared twice under two keys is a
   * legitimate (if odd) thing to write — the FIRST key wins, deterministically —
   * and the def cannot know which key a caller meant. It also means a rename is
   * one edit — the key — rather than two that can disagree. The lookup is
   * `declaredWorkflowName`'s: the name the lowering recorded on the def, when
   * this map agrees with it, else a scan of the map.
   *
   * **There used to be a second index here, and its disappearance is the shape
   * of the DevKit removal.** A workflow had two identities: the key an author
   * declared it under, and the `workflowId` a compile-time transform stamped
   * onto the body (`workflow//{file}//{export}`). Everything downstream — the
   * run record's `workflowName`, `listRuns`'s filter — spoke the second one, so
   * a map existed to translate back. The engine now takes the declared name
   * directly, the two identities are one, and the translation is gone with it.
   *
   * The reverse direction, name → def, is a plain lookup; `resolve` accepts
   * either so every overloaded method can take `WorkflowDef | string` without
   * restating this.
   */
  function resolve(workflow: AnyWorkflowDef | string): { name: string; def: WorkflowDef } {
    if (typeof workflow === "string") {
      const def = workflows[workflow];
      if (!def)
        throw new WorkflowRequestError(unknownWorkflowMessage(workflow, Object.keys(workflows)));
      return { name: workflow, def };
    }
    const name = declaredWorkflowName(workflows, workflow);
    const declared = name === undefined ? undefined : workflows[name];
    if (name !== undefined && declared) return { name, def: declared };
    // A def that is not in the record cannot be started: nothing maps it to a
    // name, so a run of it could never be found again. The message names the
    // declared set because the usual cause is a workflow written and not wired
    // into `agent({ workflows })`.
    throw new WorkflowRequestError(
      unknownWorkflowMessage(
        workflowNameOf(workflow) ?? workflow.description ?? "(unnamed)",
        Object.keys(workflows),
      ),
    );
  }

  /**
   * Validate `input` against the workflow's schema, resolving the parsed value.
   *
   * A workflow with no `input` schema accepts anything, matching `tool()`. The
   * validation is here rather than inside the body because the body runs on a
   * queue: a schema failure there is a FAILED RUN discovered later, where here it
   * is a rejected `start()` at the call site the model can be told about.
   */
  async function validate(name: string, def: WorkflowDef, input: unknown): Promise<unknown> {
    if (!def.input) return input;
    const result = await def.input["~standard"].validate(input);
    if (result.issues) {
      throw new WorkflowRequestError(
        `Invalid input for workflow "${name}": ${formatSchemaIssues(result.issues)}`,
      );
    }
    return result.value;
  }

  /**
   * The engine's run record as our discriminated snapshot.
   *
   * `output` comes off the RECORD: `completed` is terminal and the status and
   * the output are written by one statement, so the record already in hand
   * carries the final value, and a second `readOutput` would be a journal round
   * trip per snapshot for nothing.
   *
   * **It does NOT re-validate the output against `WorkflowDef.output`, and that
   * is a decision rather than an omission.** This runs on every poll — every
   * `useWorkflowRun` tick, every browser reload of a run that finished last
   * week, once per completed run in a `recent()` page — so a parse here is a
   * hot path for a value that was already checked at the one moment it could
   * have changed: where the engine wrote it (`workflow/output.ts`). A schema
   * that has since been EDITED is the case a read-side check would catch, and
   * it is the wrong verdict anyway — the run is finished, it kept the promise
   * its own code version made, and a new declaration cannot un-complete it.
   */
  async function toSnapshot(
    record: WdkRunRecord,
    key: string | undefined,
    withOutput = true,
  ): Promise<WorkflowRunSnapshot> {
    const base = {
      runId: record.runId,
      // The declared key, which is what `WorkflowRunBase.workflow` promises.
      // A run of a workflow this agent no longer declares (renamed, removed, or
      // read by id from another deployment) keeps the raw identifier: it is the
      // only true thing left to say, and it is still the string
      // `parseWorkflowName` takes.
      workflow: record.workflowName,
      createdAt: new Date(record.createdAt).getTime(),
      ...omitUndefined({
        key,
        label: record.label,
        meta: record.meta,
        startedAt: record.startedAt,
        settledAt: record.settledAt,
      }),
    };
    switch (record.status) {
      case "completed":
        return {
          ...base,
          status: "completed",
          output: withOutput ? record.output : undefined,
        };
      case "failed":
        // A run can be recorded `failed` with no message — a killed container,
        // a delivery that never got to write one. An empty `error` on a `failed`
        // snapshot would read as "no error", so name the status instead.
        return { ...base, status: "failed", error: record.error?.message ?? "Workflow run failed" };
      case "cancelled":
        return { ...base, status: "cancelled" };
      default:
        return { ...base, status: record.status };
    }
  }

  /** Snapshot a run id, resolving undefined for one that does not exist. */
  async function snapshotById(runId: string): Promise<WorkflowRunSnapshot | undefined> {
    const record = await wdk.getRun(runId);
    return record ? await toSnapshot(record, undefined) : undefined;
  }

  /** `find` for one declared name — shared with `findByKey` and `cancelAll`. */
  const findOne = keyedFind({ keys, wdk, toSnapshot, concurrency: RUN_READ_CONCURRENCY });

  /**
   * `signalRun`'s delivery: the hold stands ONLY for a run still going.
   *
   * A token carries no run id, so a hold outlives the run it was meant for and
   * the next run under the key took a stale answer as its own — a cancelled
   * approval re-approving the one started after it. With no `pending` or
   * `running` run under the key there is nothing the hold could be for, so
   * nothing is held and `false` ("nobody is waiting") is the honest answer. The
   * read is skipped when no hold was asked for.
   */
  async function signalLive(
    name: string,
    key: string,
    token: string,
    payload: unknown,
    holdMs: number,
  ): Promise<boolean> {
    const live = holdMs > 0 && (await liveByKey(name, findOne, key)) !== undefined;
    return await wdk.signal(token, payload, { holdMs: live ? holdMs : 0 });
  }

  return {
    async start(
      workflow: AnyWorkflowDef | string,
      input?: unknown,
      options?: StartOptions,
    ): Promise<string> {
      const { name, def } = resolve(workflow);
      const validated = await validate(name, def, input);
      // Normalized here, the one writer, so every store keeps the same string;
      // an unlabelled start calls the adapter exactly as it always did.
      const label = normalizeRunLabel(options?.label);
      // Checked, never normalized (`sdk/workflow-run-meta.ts` says why), and
      // before anything is created, so a refused `meta` starts nothing.
      const meta = metaOf(options?.meta);
      const args = [validated];
      // `"session"` means the session id, and THIS client has none — it is the
      // per-runtime client a body, a route or a script holds. A session-scoped
      // client (`workflow/client-session.ts`) has already resolved it, so what
      // reaches here as the literal is a key nobody can look up: dropped, as
      // `StartOptions.key` says, rather than indexed as five letters.
      const key = options?.key === SESSION_KEY ? undefined : options?.key;
      // The key-index write, handed to the engine to run beside its own
      // journaling of the key (`WdkStartOptions.index`). A failed key write
      // must not fail the `start`: the run is already created, so throwing
      // here would tell the caller nothing happened while the work proceeds
      // unreachably. Losing the index entry costs a later `find`, which is
      // recoverable; losing the runId the caller was about to be handed is not.
      const index =
        key === undefined
          ? undefined
          : (runId: string) =>
              keys.record(name, key, runId).catch((err: unknown) => {
                logger.warn?.("Workflow correlation key not recorded", {
                  workflow: name,
                  runId,
                  error: errorMessage(err),
                });
              });
      // `dedupeKey` is the ENGINE's to honour — it derives the run id from it, so
      // two racing starts meet at one `createRun` (`workflow/engine.ts`) — and so
      // is `key`, which it journals for the body to read back as `ctx.key`.
      const startOptions = omitUndefined({
        label,
        meta,
        dedupeKey: options?.dedupeKey,
        key,
        // Whose keys the run's steps spend — the engine journals it.
        client: options?.client,
        index,
      });
      return await (Object.keys(startOptions).length === 0
        ? wdk.start(name, args)
        : wdk.start(name, args, startOptions));
    },

    get(runId: string): Promise<WorkflowRunSnapshot | undefined> {
      return snapshotById(runId);
    },

    find(
      workflow: AnyWorkflowDef | string,
      key: string,
      options?: FindOptions,
    ): Promise<WorkflowRunSnapshot[]> {
      return findOne(
        resolve(workflow).name,
        key,
        resolveFindLimit(options?.limit),
        omitUndefined({ keep: statusFilter(options?.statuses) }),
      );
    },

    async latest(
      workflow: AnyWorkflowDef | string,
      key?: string,
    ): Promise<WorkflowRunSnapshot | undefined> {
      // `find` with a limit of one — newest first, so the head is the answer.
      return (await findOne(resolve(workflow).name, keyOnThisClient("latest", key), 1))[0];
    },

    // `async` so the key refusal is a rejection like every other failure here,
    // never a synchronous throw out of a promise-returning method.
    async live(
      workflow: AnyWorkflowDef | string,
      key?: string,
    ): Promise<WorkflowRunSnapshot | undefined> {
      return await liveByKey(resolve(workflow).name, findOne, keyOnThisClient("live", key));
    },

    findByKey(key: string, options?: FindByKeyOptions): Promise<WorkflowRunSnapshot[]> {
      return findByKeyAcross(Object.keys(workflows), findOne, key, options);
    },

    cancelAll(workflow: AnyWorkflowDef | string, key: string): Promise<number> {
      return cancelAllByKey(resolve(workflow).name, findOne, (id) => wdk.cancel(id), key);
    },

    async recent(
      workflow: AnyWorkflowDef | string,
      options?: FindOptions,
    ): Promise<WorkflowRunSnapshot[]> {
      const { name } = resolve(workflow);
      const records = await wdk.listRuns(name, resolveFindLimit(options?.limit));
      const keep = statusFilter(options?.statuses);
      const kept = keep ? records.filter(keep) : records;
      return await mapConcurrent(kept, RUN_READ_CONCURRENCY, (r) => toSnapshot(r, undefined));
    },

    cancel(runId: string): Promise<boolean> {
      return wdk.cancel(runId);
    },

    wakeUp(runId: string, options?: WakeUpOptions): Promise<number> {
      // An empty `correlationIds` is passed through as "none named", not as an
      // empty target set: WDK reads a present-but-empty list as a filter that
      // matches nothing, so a caller building the array from a filter that
      // happened to yield nothing would silently wake nothing at all while
      // reading as "wake everything".
      const ids = options?.correlationIds;
      return wdk.wakeUp(runId, ids && ids.length > 0 ? ids : undefined);
    },

    signal(token: string, payload?: unknown, options?: SignalOptions): Promise<boolean> {
      // `payload` defaults to `{}` rather than passing `undefined` through: a
      // hook resolves WITH its payload, so a body awaiting one and reading a
      // field off it would throw on a signal sent for its arrival alone. An
      // empty object is the "I am only telling you it happened" value, and it
      // survives the serialization a hook payload crosses.
      // The options bag carries only what was asked: a signal with no hold
      // reaches the adapter with an empty one, which it reads as none.
      return wdk.signal(token, payload ?? {}, omitUndefined({ holdMs: options?.holdMs }));
    },

    signalRun(
      workflow: AnyWorkflowDef | string,
      key: string,
      label: string,
      payload?: unknown,
      options?: SignalOptions,
    ): Promise<boolean> {
      // The token the body derived — `ctx.waitForSignal(label)` — from the
      // same three parts, so neither side spells it (`sdk/workflow-signals.ts`).
      // Resolved SYNCHRONOUSLY, so an undeclared workflow is refused at the
      // call as `find`'s is.
      const { name } = resolve(workflow);
      const token = workflowSignalToken(name, key, label);
      // Held by default: the ordinary caller is a tool answering a run it has
      // just started, which has not reached its wait yet.
      const holdMs = options?.holdMs ?? DEFAULT_SIGNAL_HOLD_MS;
      return signalLive(name, key, token, payload ?? {}, holdMs);
    },

    streamTail(runId: string, options?: StreamOptions): Promise<number> {
      return wdk.streamTail(runId, streamOptions(options));
    },

    async lastLine(runId: string, options?: StreamOptions): Promise<unknown | undefined> {
      const opts = streamOptions(options);
      // The tail FIRST, and never conditionally: a progress channel is never
      // closed, so a stream with nothing in it does not end — it waits. This
      // is the whole reason the method exists rather than being composed at
      // each call site. See `WorkflowClient.lastLine`.
      const tail = await wdk.streamTail(runId, opts);
      if (tail < 0) return undefined;
      // A non-negative `startIndex` is a floor the caller has already read
      // past; a negative one already means "from the end", which is where this
      // reads from regardless.
      const floor = opts.startIndex;
      if (floor !== undefined && floor >= 0 && tail < floor) return undefined;
      // `-1` is the last chunk alone — the alternative replays the whole log to
      // throw all but its final entry away.
      const stream = wdk.readStream(runId, { ...opts, startIndex: -1 });
      // Returning from inside `for await` cancels the reader, so the one chunk
      // is read and nothing is left draining.
      for await (const chunk of stream) return chunk;
      return undefined;
    },

    stream(runId: string, options?: StreamOptions): Promise<ReadableStream<unknown>> {
      // Async to match every other method here even though WDK's own read is
      // synchronous — the laziness is what makes that free, and a uniform
      // surface is what lets `rejectingWorkflows` cover this with one rejector.
      return Promise.resolve(wdk.readStream(runId, streamOptions(options)));
    },

    publicWebhookUrl(token: string): string {
      // Composed by `workflow/serve.ts` and not here: base + prefix + encoding is
      // one behaviour with three independently-wrong-able parts, and the URL
      // handed out has to match the path that parses it or a run waits on a hook
      // that 404s forever. Its blank-base throw stays FIRST, ahead of the token
      // check below, which is the order this door has always had — an
      // unconfigured deployment is the more fundamental fault. NOT a
      // `WorkflowRequestError`: that class is for something the model can recover
      // from by asking differently, and no rewording of a tool call configures a
      // deployment.
      const url = workflowWebhookUrl(publicUrl ?? "", token);
      // An empty token IS the model's business — a tool derived one from
      // something absent — so this half is the recoverable class.
      if (token === "") throw new WorkflowRequestError("A webhook token cannot be empty.");
      return url;
    },

    listing(): WorkflowSummary[] {
      return Object.entries(workflows).map(([name, def]) => ({
        name,
        ...omitUndefined({
          description: def.description,
          // Converted here rather than stored, because the reader is a browser
          // rendering a form and a Standard Schema does not survive the wire.
          // A schema that cannot convert is omitted rather than fatal: the
          // listing is also what `workflow_status` reads, and a form that cannot
          // be rendered must not take the status tool down with it. `def.input &&`
          // rather than a bare call: the guard is what makes the argument
          // present, so it stays in front of it.
          inputSchema: def.input && safeJsonSchema(def.input, "input", name, logger),
          // The same conversion in the other DIRECTION, in the same place and
          // for the same reason — a page rendering RESULTS needs the shape of
          // one, and a Standard Schema does not survive the wire either way.
          // See `safeJsonSchema` for why the direction differs.
          outputSchema: def.output && safeJsonSchema(def.output, "output", name, logger),
          // Forwarded rather than derived: which properties are uploads is the
          // author's declaration, and the page is the reader that acts on it.
          uploads: def.uploads,
        }),
      }));
    },
  } satisfies WorkflowClient as WorkflowClient;
}

/** One spelling of the stream options both read methods pass through. */
function streamOptions(options: StreamOptions | undefined): WdkStreamOptions {
  return { namespace: options?.namespace, startIndex: options?.startIndex };
}

/**
 * Convert a declared schema for the wire, warning rather than throwing.
 *
 * **The direction is not a setting, it is which END of the run this is**, and
 * `io` names both at once: the conversion direction and the half of the
 * declaration being described.
 *
 * `"input"` feeds {@link WorkflowSummary.inputSchema} — "the input schema to
 * render" — and `validate` above runs the SAME schema over what the caller then
 * sends, so whatever a `.default()` fills in is exactly what the caller may
 * omit. Under zod's own default (`"output"`, the PARSED value) every defaulted
 * field is advertised `required`, so a rendered form marked as mandatory the
 * fields whose author had supplied a fallback while the validator beside it
 * accepted the submission without them. Two shipped templates were living with
 * it.
 *
 * `"output"` is the mirror image, and takes zod's default for exactly the reason
 * the input half rejects it: what a page renders results from is the value the
 * run PRODUCED, which is the parsed one — the engine journals what the schema
 * returned (`workflow/output.ts`), so a defaulted field really is always
 * present, and advertising it optional would be the same lie pointing the other
 * way.
 *
 * Two other things move with the direction on the input side, and neither costs
 * that surface anything. A plain `z.object()` stops claiming
 * `additionalProperties: false` — honest, since zod ACCEPTS an unknown key on
 * the way in and silently drops it, and no reader of this schema
 * (`WorkflowFields`, the studio's sampler) looks at the keyword. And a
 * `.transform()` field reports its PRE-transform type instead of failing
 * conversion, which is the type a caller actually has to send.
 *
 * A schema that cannot convert is omitted rather than fatal, on either side:
 * the listing is also what `workflow_status` reads, and a form — or a result —
 * that cannot be rendered must not take the status tool down with it.
 */
function safeJsonSchema(
  schema: NonNullable<WorkflowDef["input"] | WorkflowDef["output"]>,
  io: "input" | "output",
  name: string,
  logger: Logger,
): unknown {
  try {
    return toToolJsonSchema(schema, io);
  } catch (err: unknown) {
    logger.warn?.(`Workflow ${io} schema could not be converted to JSON Schema`, {
      workflow: name,
      error: errorMessage(err),
    });
  }
}

/**
 * One message for both directions of `createWorkflowClient`'s name resolution,
 * and for `runWorkflow`'s agent form — naming the declared set and, when one
 * is a slip away, the name that was probably meant.
 *
 * @internal
 */
export function unknownWorkflowMessage(named: string, declared: readonly string[]): string {
  const list = declared.length > 0 ? declared.join(", ") : "(none)";
  const [near] = nearestNames(named, declared, { maxNames: 1 });
  const hint = near === undefined ? "" : ` Did you mean "${near}"?`;
  return `Workflow "${named}" is not declared on this agent. Declared workflows: ${list}.${hint}`;
}

/**
 * The key `latest`/`live` look up on THIS client, which has no session.
 *
 * Both default to the literal `"session"`, which a session-scoped client
 * (`workflow/client-session.ts`) resolves to its session id before the call
 * reaches here; `start` DROPS the same literal here for the same reason. A
 * route, a body or a script holding this per-runtime client and calling
 * either keyless was answered `undefined` — a silent nothing, indistinguishable
 * from "no such run". Refused by name instead, as `signalTokenFor` refuses a
 * missing key.
 */
function keyOnThisClient(method: "latest" | "live", key: string | undefined): string {
  if (key !== undefined && key !== SESSION_KEY) return key;
  throw new Error(
    `workflows.${method}(): the key "session" means the session id, and this client has no ` +
      "session — it is the per-runtime client a route, a body or a script holds. Pass the key " +
      'the run was started with; a tool\'s ctx.workflows resolves "session" itself.',
  );
}

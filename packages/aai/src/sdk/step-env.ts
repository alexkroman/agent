// Copyright 2026 the AAI authors. MIT license.
/**
 * The agent's env, reachable from inside a step.
 *
 * This is the one thing a durable workflow could not do. A step is handed no
 * `ToolContext` — a body is replayed and may hold nothing live, so there is
 * nothing to hang one on — and so had no way to read the agent's own secrets,
 * which meant no step anywhere
 * could authenticate an outbound call, and every workflow template's I/O was a
 * fixture with a comment explaining why. `AgentDef.requiredEnv`'s own doc said a
 * step "reads keys like any other Node code", which was a claim about
 * `process.env` and false in the two places it mattered: the guest reads the
 * agent env into memory and DELETES the file (`harness/agent-mode.ts`), and
 * `aai dev` resolves `.env` without exporting it.
 *
 * ## Why a global slot rather than a module-level one
 *
 * The PUBLISHER and the READER are two different module instances. The agent
 * bundle is self-contained — `aai build` bundles this module into it along with
 * the `workflows/*.ts` that read it — while the host that publishes (the guest
 * harness, `aai dev`) imports the SDK from its own graph. So a module-level `let`
 * would be published into one instance and read from the other, and the reader
 * would see nothing. `Symbol.for` is registry-wide, so both instances name the
 * same slot; the two run in the same process and the same realm, which is what
 * makes a global work at all here.
 *
 * This used to be argued from the Workflow DevKit's separate step artifact. That
 * artifact is gone — a step is ordinary code in the agent bundle now — and the
 * property it rested on is not: there are still two graphs and still one realm.
 *
 * ## Publishing REPLACES; an unpublished slot falls back to `process.env`
 *
 * Once a host has published an env, that record is the whole answer — there is
 * no per-key fallback, deliberately, because the parity rule `ctx.env` already
 * follows is the one an author has to be able to reason about: what a step can
 * read is exactly what `.env` and `aai secret put` declare, so a key that works
 * under `aai dev` still works after a deploy.
 *
 * An UNPUBLISHED slot is a different situation and not the same tradeoff: it
 * means no agent env exists in this process at all — a spec calling an exported
 * step directly, or a script — and answering `undefined` there would make every
 * step untestable without reaching for the publisher. So that case reads
 * `process.env`, which is what such a caller already controls.
 */

import { globalSlot } from "./_boundary.ts";
import { MissingEnvError } from "./missing-env-error.ts";
import { omitUndefined } from "./omit-undefined.ts";
import { stepInfo } from "./step-attempt.ts";

/**
 * The registry-wide slot. Prefixed with the package name so a second copy of
 * this SDK in the same process (a linked workspace, a mismatched install) shares
 * it rather than shadowing it.
 */
const STEP_ENV_SLOT = globalSlot<Readonly<Record<string, string>>>("stepEnv");

/**
 * What the RUNNING step reads IN PLACE of the published env for the names it
 * holds — the provider keys of the client its run works for
 * (`StartOptions.client`), when the server holds per-client credentials. A
 * name mapped to `undefined` is ABSENT, never the published value: a client
 * with no key of its own must not read the operator's. Undefined outside such
 * a run.
 *
 * @internal
 */
export type StepEnvOverlayReader = () => Readonly<Record<string, string | undefined>> | undefined;

/**
 * A READER, not a value, for the reason `stepInfoReader` is one: the answer
 * changes per run while the slot is filled once, by the host's workflow
 * support. Read per call, so a fan-out's steps each see their own run's.
 */
const STEP_ENV_OVERLAY_SLOT = globalSlot<StepEnvOverlayReader>("stepEnvOverlay");

/**
 * Publish the overlay reader — `aai-runtime`'s workflow support, once per
 * server. `undefined` unpublishes.
 *
 * @internal — a host concern.
 */
export function publishStepEnvOverlay(reader: StepEnvOverlayReader | undefined): void {
  STEP_ENV_OVERLAY_SLOT.set(reader);
}

/** The running step's overlay, or undefined. */
function overlay(): Readonly<Record<string, string | undefined>> | undefined {
  return STEP_ENV_OVERLAY_SLOT.get()?.();
}

/**
 * `process.env` where there is a process, an empty record otherwise.
 *
 * Reached off `globalThis` rather than named directly because this module is in
 * `sdk/`, which the browser client's bundle pulls: a bare `process.env` there is
 * a `ReferenceError` at load, not a missing key.
 */
function processEnv(): Record<string, string | undefined> {
  return (
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}
  );
}

/**
 * Publish the agent env for this process's steps.
 *
 * Called by whatever assembled the env and is about to serve workflows — the
 * guest harness at bundle load, `aai dev` on every rebuild. Publishing again
 * REPLACES, which is what a redeploy or a dev-server restart means; a step
 * reads the slot per call, so a step already in flight during a replace sees
 * whichever value it reads and there is nothing to reconcile.
 *
 * Values that are `undefined` are dropped rather than stored, so
 * {@link stepEnv} cannot answer with a key that is present and empty of
 * meaning — the same rule `resolveServerEnv` applies to a declared-but-unset
 * `.env` entry.
 *
 * Passing `undefined` for the whole record UNPUBLISHES — the slot returns to
 * "nothing has published at all", which is a different state from an empty
 * record (that one publishes, and so switches off the `process.env` fallback).
 * It is the same shape as `publishStepFetch(undefined)` /
 * `publishStepReporter(undefined)` / `publishUploadReader(undefined)`, and it
 * exists because without it the only way back was for a caller to hand-copy
 * this module's private `Symbol.for` key and `delete` the global — which two
 * specs did, and which a rename of the constant would have turned into a
 * silent no-op.
 *
 * @internal — a host concern, exported from `@alexkroman1/aai-runtime`. An
 * agent author calls {@link stepEnv}.
 */
export function publishStepEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
): void {
  if (env === undefined) {
    STEP_ENV_SLOT.set(undefined);
    return;
  }
  const published: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) published[key] = value;
  }
  STEP_ENV_SLOT.set(Object.freeze(published));
}

/**
 * Read one key of the agent's env from inside a step.
 *
 * @example
 * ```ts
 * import { stepEnv } from "@alexkroman1/aai/step";
 *
 * export async function fetchReport(id: string): Promise<string> {
 *   const base = stepEnv("REPORT_BASE_URL") ?? "https://reports.example.com";
 *   return await (await fetch(`${base}/${id}`)).text();
 * }
 * ```
 *
 * @param name - The env key, as declared in `.env` or set with
 *   `aai secret put`. Listing it in `agent({ requiredEnv })` is what makes a
 *   deploy check it is there.
 * @returns The value, or `undefined` when the agent env does not declare it.
 * @public
 */
export function stepEnv(name: string): string | undefined {
  // The run's own client's keys first, and authoritative for every name they
  // hold — including one they hold as absent.
  const own = overlay();
  if (own !== undefined && Object.hasOwn(own, name)) return own[name];
  const published = STEP_ENV_SLOT.get();
  // See the module doc: no per-key fallback once an env is published, so a key
  // absent from the agent's env reads the same in dev as it does deployed.
  return published ? published[name] : processEnv()[name];
}

/**
 * {@link stepEnv}, failing by name when the key is not set.
 *
 * The failure a step wants for a credential: an absent key is not transient, so
 * it should say which key and how to set it rather than surface three layers
 * down as an HTTP 401 the engine then retries.
 *
 * It throws a {@link MissingEnvError} — the same class `requireEnv` throws, so a
 * catch can tell it from any other failure — rather than a `FatalError` on
 * purpose: that class is `/step-errors`' and this module must stay importable
 * from a tool body and a spec, neither of which has a workflow around it. A step that wants the retries
 * skipped wraps the call:
 *
 * ```ts
 * import { MissingEnvError, requireStepEnv } from "@alexkroman1/aai/step";
 * import { FatalError } from "@alexkroman1/aai/step-errors";
 *
 * export function apiKey(): string {
 *   try {
 *     return requireStepEnv("ASSEMBLYAI_API_KEY");
 *   } catch (err) {
 *     if (err instanceof MissingEnvError) throw new FatalError(err.message);
 *     throw err;
 *   }
 * }
 * ```
 *
 * @public
 */
export function requireStepEnv(name: string): string {
  const value = stepEnv(name);
  if (!value) {
    throw new MissingEnvError(name);
  }
  return value;
}

/**
 * The part of a context a helper needs to reach an outside service: the agent's
 * env, and a signal to stop on.
 *
 * **What a helper shared between a TOOL and a STEP should take.** A
 * `ToolContext` and a `RouteContext` both satisfy it as they are, and
 * {@link stepEnvContext} builds one inside a step — so a `supabase.ts` or an
 * `apps.ts` written against this runs unchanged in all three, instead of every
 * app hand-building `{ env: { KEY: stepEnv("KEY"), … } }` per workflow and
 * forgetting a key the helper later grew.
 *
 * @sealed
 * @public
 */
export type EnvContext = {
  /** The agent's env — `ctx.env` in a tool, the published agent env in a step. */
  env: Readonly<Partial<Record<string, string>>>;
  /**
   * Aborted when the caller goes away — the tool call, the request, or (in a
   * step) the run being cancelled. Absent where nothing can cancel.
   */
  signal?: AbortSignal;
};

/**
 * The whole agent env, plus the running step's cancel signal, as an
 * {@link EnvContext} — what a helper shared with tools is handed inside a step.
 *
 * `env` is the same record {@link stepEnv} reads key by key, so the parity rule
 * is the same: exactly what `.env` and `aai secret put` declare once a host has
 * published it, `process.env` in a process where nothing has (a spec, a
 * script). It is a frozen SNAPSHOT: a copy of `process.env` in the fallback
 * case, so a helper cannot write back through it.
 *
 * `signal` is present inside a step of a running workflow, and aborts when the
 * run is cancelled; outside one (a spec calling the step directly) it is
 * absent.
 *
 * @example
 * ```ts
 * import { type EnvContext, stepEnvContext } from "@alexkroman1/aai/step";
 *
 * // Shared with tools, which pass their own `ctx`.
 * async function readProfile(ctx: EnvContext, id: string): Promise<unknown> {
 *   const res = await fetch(`${ctx.env.PROFILE_API ?? ""}/profiles/${id}`, {
 *     ...(ctx.signal ? { signal: ctx.signal } : {}),
 *   });
 *   return await res.json();
 * }
 *
 * export async function loadProfile(id: string): Promise<unknown> {
 *   return await readProfile(stepEnvContext(), id);
 * }
 * ```
 *
 * @public
 */
export function stepEnvContext(): EnvContext {
  const published = STEP_ENV_SLOT.get();
  const base: Readonly<Partial<Record<string, string>>> =
    published ?? Object.freeze({ ...processEnv() });
  const own = overlay();
  const env = own === undefined ? base : Object.freeze(omitUndefined({ ...base, ...own }));
  return { env, ...omitUndefined({ signal: stepInfo()?.signal }) };
}

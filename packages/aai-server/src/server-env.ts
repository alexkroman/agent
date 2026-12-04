// Copyright 2026 the AAI authors. MIT license.
/**
 * The platform server's environment catalog: one record per variable an
 * operator sets, with its description, default and parser.
 *
 * ## Why one catalog
 *
 * The deployment's tuning knobs used to be read straight from `process.env` by
 * the module that used them, at import time, in eight places. Nothing listed
 * them, so `.env.example` described variables nothing read and omitted ones boot
 * required (issue #1903), and `WORKFLOW_QUEUE_INTERVAL_MS` was parsed twice with
 * two copies of its default. Now:
 *
 * - {@link SERVER_ENV_VARS} is the list, and the repo-root `.env.example` is
 *   GENERATED from it (`pnpm sync:env-example`; `check:env-example` fails a
 *   stale copy). A variable documented there is one this list holds.
 * - {@link parseServerTuning} is the one parser for the numeric knobs, a Zod
 *   schema per knob carrying its default, so an override is validated the same
 *   way everywhere. {@link SERVER_TUNING} is that parse over `process.env`,
 *   done ONCE, and the module constants (`DEPLOY_BODY_CONCURRENCY`,
 *   `WORKFLOW_QUEUE_INTERVAL_MS`, …) are its fields.
 * - A spec tests an override by calling {@link parseServerTuning} with its own
 *   env, never by stubbing `process.env` and re-importing a module.
 *
 * Variables read through an injected `env` parameter (`hasPlatformDb`,
 * `resolveSandboxBackend`, `resolvePublicOrigin`, …) keep their own readers —
 * they are already testable without a re-import — but the ones an operator is
 * expected to set are listed here so the example documents them.
 *
 * **This module imports nothing from the package**, so `constants.ts` and every
 * other leaf can import it without a cycle, and `scripts/sync-env-example.mjs`
 * can load it under Node's type stripping.
 */

import { z } from "zod";

/** Blank or whitespace-only reads as unset, so `FOO=` in a `.env` means "default". */
function blankAsUnset(raw: unknown): unknown {
  return typeof raw === "string" && raw.trim() === "" ? undefined : raw;
}

/**
 * A millisecond override where `0` is meaningful (so `|| default` would swallow
 * it): unset, blank or unparseable falls back; an explicit non-negative finite
 * number — including 0 — is honored. Without the finite check
 * `SANDBOX_RETIRE_DRAIN_MS="10m"` becomes NaN, every comparison against the
 * deadline is false, and the drain window silently collapses to zero.
 */
export function msSetting(fallback: number) {
  return z.preprocess(blankAsUnset, z.coerce.number().finite().min(0)).catch(fallback);
}

/** A positive-integer override (a count, not a duration) — {@link msSetting}'s companion. */
export function countSetting(fallback: number) {
  return z.preprocess(blankAsUnset, z.coerce.number().int().min(1)).catch(fallback);
}

/** Where a variable sits in the generated `.env.example`. */
export type ServerEnvGroup = "basics" | "platform" | "sandbox" | "tuning";

/** One documented variable. */
export type ServerEnvVar = {
  readonly name: string;
  readonly group: ServerEnvGroup;
  /** One paragraph, wrapped by the renderer. */
  readonly doc: string;
  /** The commented-out value the example shows (a default, or a placeholder). */
  readonly example?: string;
};

/**
 * The numeric knobs: name → schema with its default. The defaults' reasoning
 * stays on the constant each one feeds (named in the doc below), because that is
 * where a reader changing the number will be.
 */
const TUNING = {
  DEPLOY_BODY_CONCURRENCY: countSetting(2),
  DEPLOY_BODY_WAIT_MS: msSetting(15_000),
  DEPLOY_BLOB_CONCURRENCY: countSetting(12),
  SANDBOX_RETIRE_DRAIN_MS: msSetting(600_000),
  BROKER_READY_TIMEOUT_MS: msSetting(20_000),
  SANDBOX_TEARDOWN_READY_MS: msSetting(5000),
  SHUTDOWN_TEARDOWN_TIMEOUT_MS: msSetting(20_000),
  WORKFLOW_QUEUE_INTERVAL_MS: msSetting(1000),
  WORKFLOW_QUEUE_MAX_PER_TICK: countSetting(32),
  WORKFLOW_QUEUE_DELIVER_CONCURRENCY: countSetting(8),
  WORKFLOW_PROXY_TIMEOUT_MS: msSetting(30_000),
  WORKFLOW_PROXY_TRANSFER_TIMEOUT_MS: msSetting(120_000),
  TRUSTED_PROXY_HOPS: countSetting(1),
} as const;

const TuningSchema = z.object(TUNING);

/** Every numeric knob, parsed and defaulted. */
export type ServerTuning = z.infer<typeof TuningSchema>;

/** Parse the numeric knobs out of `env`. Never throws: a malformed value is its default. */
export function parseServerTuning(env: Record<string, string | undefined>): ServerTuning {
  return TuningSchema.parse(env);
}

/** {@link parseServerTuning} over `process.env`, once, at first import. */
export const SERVER_TUNING: ServerTuning = parseServerTuning(process.env);

const TUNING_DOCS: Record<keyof ServerTuning, string> = {
  DEPLOY_BODY_CONCURRENCY:
    "Deploy bodies buffered and parsed at once (DEPLOY_BODY_CONCURRENCY in constants.ts).",
  DEPLOY_BODY_WAIT_MS: "How long a deploy waits for one of those slots before answering 503.",
  DEPLOY_BLOB_CONCURRENCY: "Blob writes one deploy overlaps (bundle-store.ts).",
  SANDBOX_RETIRE_DRAIN_MS:
    "How long a sandbox superseded by a deploy keeps serving the sessions it already had. 0 terminates it immediately.",
  BROKER_READY_TIMEOUT_MS:
    "How long a broker call waits for a booting sandbox before answering 503. 0 waits for the full boot budget.",
  SANDBOX_TEARDOWN_READY_MS:
    "How long a teardown (drain, shutdown) waits on a sandbox that has not finished booting.",
  SHUTDOWN_TEARDOWN_TIMEOUT_MS:
    "The whole service teardown's deadline at process shutdown. 0 disables the net.",
  WORKFLOW_QUEUE_INTERVAL_MS:
    "The workflow queue's sweep interval (workflow-queue-sweep.ts). 0 disables delivery entirely, and a durable run then never advances.",
  WORKFLOW_QUEUE_MAX_PER_TICK: "Queue messages one sweep tick may claim.",
  WORKFLOW_QUEUE_DELIVER_CONCURRENCY: "Queue deliveries in flight at once, per replica.",
  WORKFLOW_PROXY_TIMEOUT_MS:
    "Inactivity deadline for a /:slug/workflows/* forward (workflow-proxy-constants.ts).",
  WORKFLOW_PROXY_TRANSFER_TIMEOUT_MS: "The same deadline, for a forward carrying a request body.",
  TRUSTED_PROXY_HOPS:
    "Trailing X-Forwarded-For entries appended by proxies we run (client-ip.ts). 1 is Modal's own.",
};

/** The defaults, read from the schemas so the example cannot disagree with them. */
const TUNING_DEFAULTS: ServerTuning = parseServerTuning({});

/**
 * Every variable the generated `.env.example` documents, in its order. Group
 * intros are in {@link GROUP_INTROS}.
 */
export const SERVER_ENV_VARS: readonly ServerEnvVar[] = [
  {
    name: "PORT",
    group: "basics",
    doc: "Listen port (`DEFAULT_PORT` in packages/aai-server/src/constants.ts).",
    example: "8080",
  },
  {
    name: "AAI_LOCAL_DEV",
    group: "basics",
    doc: "Set by dev-server.mjs: declares a local run, which permits the local sandbox backends and skips AssemblyAI key verification. Never set it in production.",
    example: "1",
  },
  {
    name: "AAI_PUBLIC_ORIGIN",
    group: "basics",
    doc: "The origin browsers reach this server on (`https://<host>`, no trailing slash). REQUIRED on the platform tier (`PLATFORM_TIER_ENV` in _boot.ts); dev-server.mjs derives `http://localhost:<PORT>` when unset.",
  },
  {
    name: "SUPABASE_DB_URL",
    group: "platform",
    doc: "Service-role Postgres connection string (platform state, Vault secrets).",
  },
  {
    name: "SUPABASE_URL",
    group: "platform",
    doc: "The Supabase project URL.",
    example: "https://<project-ref>.supabase.co",
  },
  {
    name: "SUPABASE_SERVICE_ROLE_KEY",
    group: "platform",
    doc: "Service-role key (`sb_secret_...`): Realtime change streams AND Supabase Storage (deploy blobs).",
  },
  {
    name: "SUPABASE_STORAGE_BUCKET",
    group: "platform",
    doc: "The private Storage bucket holding deploy blobs and workflow uploads.",
  },
  {
    name: "PLATFORM_POOLER_URL",
    group: "platform",
    doc: "Supavisor TRANSACTION-mode URL for the admin pool. Unset means DIRECT connections (boot warns); dev-server.mjs derives it for the local stack.",
  },
  {
    name: "SUPABASE_PUBLISHABLE_KEY",
    group: "platform",
    doc: "Publishable key (`sb_publishable_...`) for studio browser login via Supabase Auth. Missing means browser login is disabled (boot warning); raw API-key bearers still work.",
  },
  {
    name: "SANDBOX_BACKEND",
    group: "sandbox",
    doc: "Guest sandbox backend: modal | microsandbox | subprocess. Defaults to microsandbox under AAI_LOCAL_DEV=1, modal otherwise (sandbox/backend.ts).",
  },
  {
    name: "MODAL_TOKEN_ID",
    group: "sandbox",
    doc: "Modal credentials, for SANDBOX_BACKEND=modal (a ~/.modal.toml profile also works).",
  },
  { name: "MODAL_TOKEN_SECRET", group: "sandbox", doc: "The secret half of the Modal token." },
  ...(Object.keys(TUNING) as (keyof ServerTuning)[]).map(
    (name): ServerEnvVar => ({
      name,
      group: "tuning",
      doc: TUNING_DOCS[name],
      example: String(TUNING_DEFAULTS[name]),
    }),
  ),
];

const HEADER = [
  "AAI platform server (`pnpm dev:aai-server`). Copy to `.env` at the REPO ROOT.",
  "",
  "GENERATED from packages/aai-server/src/server-env.ts by `pnpm sync:env-example`: edit the catalog there, not this file (`check:env-example` fails a stale copy).",
  "",
  "`scripts/dev-server.mjs` loads only this repo-root `.env` (shell variables still win), then fills anything left unset from the local Supabase stack (`supabase start`). With no stack and nothing set here, the server runs on in-memory stores and a restart erases every deployed agent.",
  "",
  "Every value below is optional for local dev. Production values live in the `aai-server` Modal Secret, documented in packages/aai-server/modal_deploy.py.",
];

const GROUP_INTROS: Record<ServerEnvGroup, string> = {
  basics: "Basics.",
  platform:
    "Platform tier. Setting SUPABASE_DB_URL selects it, and then SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_STORAGE_BUCKET and AAI_PUBLIC_ORIGIN are required too. Leave them unset to have dev-server.mjs resolve them from the local stack.",
  sandbox: "Guest sandboxes.",
  tuning:
    "Tuning. Each shows its default; a malformed value is ignored in favour of it. Parsed once by parseServerTuning (server-env.ts).",
};

const WIDTH = 78;

/** `text` as `# `-prefixed lines no wider than {@link WIDTH} (a long word overflows). */
function comment(text: string): string[] {
  if (text === "") return ["#"];
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line !== "" && line.length + 1 + word.length > WIDTH - 2) {
      lines.push(`# ${line}`);
      line = word;
    } else {
      line = line === "" ? word : `${line} ${word}`;
    }
  }
  if (line !== "") lines.push(`# ${line}`);
  return lines;
}

/** The repo-root `.env.example`, rendered from {@link SERVER_ENV_VARS}. */
export function renderEnvExample(): string {
  const out = HEADER.flatMap(comment);
  for (const group of Object.keys(GROUP_INTROS) as ServerEnvGroup[]) {
    out.push("", ...comment(GROUP_INTROS[group]));
    for (const v of SERVER_ENV_VARS.filter((e) => e.group === group)) {
      out.push("", ...comment(v.doc), `#${v.name}=${v.example ?? ""}`);
    }
  }
  return `${out.join("\n")}\n`;
}

// Copyright 2026 the AAI authors. MIT license.
/**
 * The slots a process must publish before a step can do its job: somewhere to
 * read uploads from, somewhere to report to, which attempt this is, something to
 * speak with, the HTTP/1.1-pinned fetch a step's outbound call goes through, the
 * subagent runner behind `stepDelegate`, and the MCP connector behind `stepMcp`.
 *
 * (This said "the four" for as long as there were five, and adding the sixth is
 * what made the count worth not writing down: the LIST below is the inventory,
 * and each `publish*` call carries its own reason.)
 *
 * Every one is a `Symbol.for` slot rather than an import, for the reason
 * `sdk/step-env.ts` states — the agent bundle carries its own copy of the SDK,
 * so the publisher and the reader are two module instances in one realm — and
 * all of them are published HERE, in one call, because they have one correct
 * wiring point: `createServerForRuntime`. That is the front door `aai dev`, a
 * self-hosted server and every deployed guest all go through, which is what
 * makes a step behave identically in all three.
 *
 * Publishing at the SERVER rather than at the runtime is deliberate. A guest
 * builds its runtime lazily, on the first request that needs one, while the
 * platform's queue can deliver a run the moment the process boots — a run that
 * was mid-flight when the last container went away resumes exactly then. A
 * reader published from the runtime would therefore be missing for precisely
 * the steps that matter most.
 */

import {
  MAX_UPLOAD_BYTES_ENV,
  publishSpeechSynthesizer,
  publishStepDelegate,
  publishStepEnvOverlay,
  publishStepFetch,
  publishStepInfoReader,
  publishStepMcp,
  publishStepReporter,
  publishUploadReader,
} from "@alexkroman1/aai/host-internal";
import { omitUndefined } from "@alexkroman1/aai/utils";
import { closeEgressFetch } from "../_egress-fetch.ts";
import { openAppDb } from "../app-db.ts";
import { resolveDbSchema } from "../db-schema.ts";
import { type ClientInbox, installChannelOutbox, installClientInbox } from "../inbox/index.ts";
import type { Logger } from "../logger.ts";
import { closePlatformSockets, ensurePlatformSocket } from "../platform/index.ts";
import type { CloseableDb } from "../postgres-db.ts";
import { createStepDelegate } from "../step-delegate.ts";
import { createStepFetch } from "../step-fetch.ts";
import { createStepMcp } from "../step-mcp.ts";
import { speakOverWebSocket } from "../step-speak.ts";
import { isPerProcessDataDir, localWorkflowDataDir } from "./data-dir.ts";
import { createStepInfoReader, createStepReporter } from "./report.ts";
import { currentRun } from "./run-context.ts";
import { resolveStorageHome } from "./storage-home.ts";
import {
  createUploadStore,
  resolveUploadBlobs,
  type UploadStore,
  uploadBytesAreRemote,
} from "./uploads.ts";

/**
 * What one server's workflow support OWNS, so it can give it back.
 *
 * The `close` half is the whole reason this is an object rather than the store
 * on its own. `aai dev` re-runs `createServerForRuntime` on every file save and
 * `AgentServer.close()` closed the runtime and the sockets and nothing else, so
 * each rebuild stranded a Postgres pool (2 connections, against a role limit of
 * 4 at the time — two saves that touched uploads exhausted it) and an undici
 * keep-alive pool. `runtime.ts` fixed exactly this shape for `ownedDb`, with a
 * comment naming the same cause; the same rule applies here, and for the same
 * reason it is stated as OWNERSHIP: what this call opened is what it closes, and
 * a caller-injected handle would stay the caller's. What it opens is now a LEASE
 * on a shared pool (`host/app-db.ts`), which is what makes that rule survive the
 * sharing: releasing this one closes the pool only if nobody else holds one.
 *
 * Not exported from `/runtime`: `createServerForRuntime` is the only caller and takes it
 * by inference.
 *
 * @internal
 */
type WorkflowSupport = {
  /** Where uploaded files go — what `createWorkflowApi` mounts. */
  uploads: UploadStore;
  /**
   * Whether {@link uploads} reads the bytes the PLATFORM stored, i.e. whether the
   * `directParts` claim may be made. Reported from here rather than re-derived by
   * the caller, because only this call sees both halves the arm is chosen from —
   * see {@link uploadBytesAreRemote} for what deriving it from the broker alone
   * cost.
   */
  directParts: boolean;
  /**
   * The `WS /inbox` sockets `stepNotifyClient` pushes to — a step slot like the
   * others, and built here for their reason: one per server, published before
   * the first run can resume. `server.ts` hands it the upgrades.
   */
  inbox: ClientInbox;
  /** Release what this call opened — its database lease and its fetch pool. Never rejects. */
  close(): Promise<void>;
};

/**
 * Build the upload store for one server and publish every step slot.
 *
 * **The store's home IS the runs' home.** `resolveStorageHome` (`storage-home.ts`)
 * is the one decision between platform, Postgres and local, and both this and
 * `buildWorkflowClient` (`workflow/runtime.ts`) build their stores off it, so an
 * upload's record and a run's journal can only ever agree — the invariant
 * `workflow/uploads.ts` states and the one the deleted file backend broke. A durable
 * home needs a bucket for the bytes (no bucket, no store: a refusal naming it); a
 * local one keeps both halves in the local world's own data directory, so a
 * databaseless agent has working uploads exactly as durable as its runs.
 *
 * @internal
 */
export function installWorkflowSupport(options: {
  /**
   * The agent's env. Read for `DATABASE_URL`, the upload cap, and the three
   * `AAI_UPLOAD_STORAGE_*` keys — nothing else. Taking the RECORD rather than the
   * values keeps the key names in one module; the caller would otherwise spell them
   * at the call site, which is where they drift.
   */
  env?: Record<string, string> | undefined;
  /**
   * Base URL of a platform serving this agent's upload bytes, when there is one.
   *
   * Its PRESENCE selects the brokered byte path, which is the security boundary rather
   * than a preference — see `resolveUploadBlobs`, and `RuntimeServerOptions.uploadBroker` for
   * why this is not `publicUrl`.
   */
  uploadBroker?: string | undefined;
  logger: Logger;
}): WorkflowSupport {
  // A LEASE on the process's one pool for this URL rather than a pool of its
  // own. It cannot be the runtime's handle — the runtime is built lazily and may
  // not exist yet (see the module doc) — but it can be, and now is, the same
  // CONNECTIONS: the app role's `connection limit` counts pools, not intentions,
  // and this one used to be two of the guest's ten (`sdk/app-db-budget.ts`).
  // Connections open on first query, so an agent that never uploads anything
  // still pays nothing for holding the lease.
  //
  // Sharing the app pool's connections would have been WRONG before the bytes left
  // the database: a part was a `bytea` row held for a megabyte, and it was
  // measured slowing every non-upload query on the guest to p50 1.34s against
  // 0.43s (`../uploads/blobs.ts`, "The pool"). What is left here is one small
  // `update` naming a window that landed — a round trip, like every other
  // statement on this pool.
  const databaseUrl = options.env?.DATABASE_URL;
  // Pinned to `AAI_DB_SCHEMA` exactly as the runtime's lease is (`runtime/runtime.ts`),
  // so both leases are one pool and an upload's record lands beside the runs.
  const db: CloseableDb | undefined = databaseUrl
    ? openAppDb(databaseUrl, { schema: resolveDbSchema(options.env) })
    : undefined;
  // A value that is not a positive number is IGNORED rather than treated as zero: a
  // typo'd env var must not make every upload fail as "too large". An operator knob
  // rather than a tuning one: what it bounds is how much of their storage one upload
  // may take, and only they know that.
  const maxBytes = positiveBytes(options.env?.[MAX_UPLOAD_BYTES_ENV]);
  // The local directory is resolved WHETHER OR NOT it is used, because asking for it
  // is free and the alternative is a conditional whose two arms drift. The HOME is
  // what decides: `createUploadStore` ignores `localDir` for a durable one, and a
  // bucket for a local one (its own doc carries why each is right).
  const localDir = localWorkflowDataDir();
  const blobs = resolveUploadBlobs(
    omitUndefined({ env: options.env, broker: options.uploadBroker }),
  );
  // The same resolution the run journal is built from, so an upload's record and a
  // run's queue can never disagree about whether this guest is deployed — which they
  // DID, when this read the agent's own env for the platform pair and announced
  // "workflow uploads are LOCAL … no platform" one line after the harness announced
  // the platform world. See `storage-home.ts`.
  const home = resolveStorageHome(db);
  // ONE socket per process, opened here because this is the one composition root
  // that runs once per `AgentServer` and already owns the egress pools' lifetime
  // (see `close()` below). Every platform client prefers it and falls back to
  // HTTP until it is open, so this is a latency decision rather than a
  // durability one — `../platform/socket.ts` carries the argument.
  if (home.kind === "platform") ensurePlatformSocket(home.platform, { logger: options.logger });
  const store = createUploadStore({
    home,
    localDir,
    ...omitUndefined({ blobs, maxBytes }),
  });
  if (home.kind === "local") {
    // ANNOUNCED, once, at construction. A store that quietly loses an upload with
    // its container is the shape this repo keeps paying for; a store that says which
    // directory it is using is a documented tradeoff. `buildWorkflowClient`'s
    // "Workflows resolved" line reports the matching run store.
    //
    // It has been wrong THREE times, which is why it is worth reading before
    // editing. It first said an upload lives "exactly as long as the runs that read
    // it" and recommended `aai storage enable` — a command that no longer exists,
    // and a claim that stopped being true when a DEPLOYED app's runs became the
    // platform's. Then it branched on `resolvePlatformQueue` to say the right thing
    // in each case. Then, a deployed guest's uploads having become the platform's
    // too, it was made UNCONDITIONAL on the reasoning that the only branch left was
    // "`aai dev` on a project that configured neither" — and it asserted, of that
    // branch, that an upload "does not outlive this process".
    //
    // Both halves of that were wrong, and measurably. The branch is reachable from
    // TWO compositions, and they differ in exactly the property the sentence
    // claimed: `aai dev` passes the PROJECT's `.workflow-data` — "where a restart is
    // a save rather than a new deployment", `defaultLocalDataDir`'s own words — so
    // an upload's bytes come back byte-identical across a restart and so does its
    // run, while the scaffold's `server.mjs` takes the per-process default and gets
    // a fresh `tmpdir()/aai-workflow-data-<pid>`. Both measured directly.
    //
    // So it is conditional again, on the one thing that actually decides it, and
    // the predicate is DERIVED from the default rather than sniffed — see
    // `isPerProcessDataDir`. What stays unconditional is the recommendation: a
    // directory beside the project is a save, not durability.
    options.logger.info(
      `workflow uploads are LOCAL (${localDir}): no platform and no DATABASE_URL. ` +
        (isPerProcessDataDir(localDir)
          ? "That directory belongs to this process, so an upload does not outlive it — " +
            "and neither do the runs that read it, since the world is local too. "
          : "They live in that directory, so they survive a restart of this process — " +
            "but nothing replicates or prunes them, and an agent started elsewhere " +
            "sees none of them. ") +
        "Set DATABASE_URL in this project's .env for durable runs and uploads.",
    );
  }
  publishUploadReader(store);
  publishStepReporter(createStepReporter(options.logger));
  // The reader behind `stepInfo()`, published beside the reporter because both
  // read the same `AsyncLocalStorage` and both are filled once per server. An
  // unpublished one answers `undefined`, which a body reads as "not retrying" —
  // see `sdk/step-attempt.ts`.
  publishStepInfoReader(createStepInfoReader());
  // The run's client's own provider keys, read by `stepEnv` before the
  // published env — the same `AsyncLocalStorage`, filled per walk by the
  // engine (`RuntimeOptions.credentials`). Outside such a run it answers
  // nothing and a step reads `.env` as it always did.
  publishStepEnvOverlay(() => currentRun()?.credentials);
  // The speech slot. Nothing to close and nothing to pool: `stepSpeak` opens
  // one socket per utterance and drops it — see `host/step-speak.ts` for why a
  // step has nothing for a connection to be reused by.
  publishSpeechSynthesizer(speakOverWebSocket);
  // The third step slot, and the one whose absence is silent: an unpublished
  // `stepFetch` degrades to `globalThis.fetch`, which WORKS and speaks HTTP/2 —
  // so a fan-out that lost this line would collect stream resets rather than an
  // error naming the gap. See `sdk/step-fetch.ts`.
  const stepFetch = createStepFetch();
  publishStepFetch(stepFetch.fetch);
  // The subagent runner behind `stepDelegate` — the LOOP beside `stepGenerate`'s
  // one-shot. Published here rather than from `setupTools` because a WORKFLOW APP
  // has no runtime and no session at all, and a step in one still delegates; the
  // parent bag it binds is the sessionless one `step-delegate.ts` argues for.
  publishStepDelegate(
    createStepDelegate({ ...omitUndefined({ env: options.env }), logger: options.logger }),
  );
  // The MCP connector behind `stepMcp`, for the reason the delegate slot is
  // here: a run that resumes on boot reaches it before any runtime exists.
  // Nothing to close: each call owns its connections and closes them itself.
  publishStepMcp(createStepMcp({ ...omitUndefined({ env: options.env }), logger: options.logger }));
  // `stepNotifyClient`'s slot: the device sockets this server holds.
  const inbox = installClientInbox(options.logger);
  // The channel outbox, when `AAI_CHANNEL_OUTBOX` names a file: every text and
  // post is captured there instead of sent. Here because this is the one call
  // every `createServerForRuntime` makes, workflows or not — and it has to cover
  // both senders: `text_me` runs in the host's copy of the SDK, a step's
  // `sendToChannel` in the bundle's, and the slot is global to both.
  installChannelOutbox(options.logger);
  return {
    uploads: store,
    inbox,
    // The BROKER is still required — a self-hosted agent with its own bucket holds
    // the credential itself, and no platform route serves its windows — but it is no
    // longer sufficient: the store has to be the arm that reads that bucket.
    directParts: Boolean(options.uploadBroker?.trim()) && uploadBytesAreRemote(home, blobs),
    async close(): Promise<void> {
      // Settled rather than awaited in sequence, and never rejecting: this runs
      // inside `AgentServer.close()`, where one pool refusing to drain must not
      // leave the other one open — nor turn an orderly shutdown into a throw.
      // The socket close is synchronous, and goes with the pools for the reason
      // they are here: `aai dev` builds a new server on every save, and a socket
      // the old one left connected holds one of the platform's Modal inputs.
      closePlatformSockets();
      inbox.close();
      await Promise.allSettled([db?.close(), stepFetch.close(), closeEgressFetch()]);
    },
  };
}

/** A byte count out of an env value, or `undefined` for anything unusable. */
function positiveBytes(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

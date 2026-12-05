// Copyright 2026 the AAI authors. MIT license.
/**
 * Per-client provider keys: what a server's `credentials` lookup answers for
 * one signed-in client, and the provider env that answer makes.
 *
 * One lookup serves both surfaces that spend keys — a client's sessions (STT,
 * LLM, TTS, S2S, a tool's `ctx.generate` / `ctx.delegate`) and the workflow
 * runs started for it (a step's `stepEnv`). It is held by the runtime
 * (`RuntimeOptions.credentials`), screened once here, and read by the server
 * before each session's handshake.
 *
 * An answer is one of three things, and the third is why this is not a plain
 * record laid over the server's env:
 *
 * - `undefined` — the server's own keys (a dev sign-in, an operator account).
 * - `{ keys }` — THIS client's keys, IN PLACE of the server's: every provider
 *   credential the answer does not name reads as absent, never as the
 *   operator's. A merge would let any name the app forgot fall through to the
 *   house key.
 * - `{ refuse }` — this client has no keys: a session is refused with the
 *   reason (the caller is told why), and a run's steps read no provider key.
 *
 * @module
 */

import { ALL_PROVIDER_ENV_VARS } from "./resolve.ts";

/**
 * One client's provider keys, as a `credentials` lookup answers them — see the
 * module doc for the three cases.
 *
 * @public
 */
export type ClientCredentials =
  | { readonly keys: Readonly<Record<string, string>> }
  | { readonly refuse: string }
  | undefined;

/**
 * Where each signed-in client's provider keys come from: called with the
 * client the server's `gate` identified (a session's, or a run's
 * `StartOptions.client`). A throw refuses the session or fails the walk.
 *
 * A lookup may build a fresh `{ keys }` on every call: provider clients are
 * memoized on the keys' CONTENT, so an unchanged key reuses its models without
 * the lookup holding its answers stable.
 *
 * @public
 */
export type ServerCredentials = (client: string) => ClientCredentials | Promise<ClientCredentials>;

/**
 * The provider credentials an answer stands for, as a PATCH over a base env:
 * every provider credential name, set to the client's key or to `undefined`
 * (absent — never the base's). `undefined` for "the server's own keys".
 *
 * @internal
 */
export type ProviderKeys = Readonly<Record<string, string | undefined>>;

/**
 * The first credential name in `credentials` that is not a provider
 * credential, or `undefined` when all are.
 *
 * Bounded by {@link ALL_PROVIDER_ENV_VARS} — the same vocabulary that bounds
 * `withHostCredentialFallback`, and for the same reason: these records reach
 * envs that read far more than provider keys. An unbounded one would let a
 * `?host=1` client (or a lookup) set `DATABASE_URL` and have the server open
 * the runtime's own stores against a Postgres it controls, or set
 * `AAI_ALLOW_HOST` and self-approve.
 *
 * Unknown names are REJECTED rather than dropped. Silently ignoring them turns
 * a typo (`ASSEMBLYAI_KEY`) into a confusing provider-resolution failure two
 * layers down, and turns a genuine attempt to smuggle `DATABASE_URL` into
 * something the operator never hears about.
 *
 * @internal
 */
export function unknownCredentialName(
  credentials: Readonly<Record<string, string>> | undefined,
): string | undefined {
  if (!credentials) return;
  return Object.keys(credentials).find((name) => !ALL_PROVIDER_ENV_VARS.includes(name));
}

/**
 * `lookup`, screened: an answer naming anything but a provider credential, or
 * one that is not one of the three shapes, throws.
 *
 * @internal
 */
export function screenedCredentials(lookup: ServerCredentials): ServerCredentials {
  return async (client) => {
    const answer = await lookup(client);
    if (answer === undefined) return;
    if ("refuse" in answer && typeof answer.refuse === "string") return answer;
    if (!("keys" in answer)) throw new Error("credentials answered neither `keys` nor `refuse`");
    const unknown = unknownCredentialName(answer.keys);
    if (unknown !== undefined) {
      throw new Error(`credentials named ${unknown}, not a provider credential`);
    }
    return answer;
  };
}

/** The reason an answer refuses, if it does. */
export function refusalOf(answer: ClientCredentials): string | undefined {
  return answer !== undefined && "refuse" in answer ? answer.refuse : undefined;
}

/**
 * How many distinct key sets {@link providerKeysOf} remembers. Past it the
 * least recently used patch is forgotten, and the next answer carrying those
 * keys builds a new one (and so new models) — a cost, never a wrong key.
 */
export const PROVIDER_KEYS_CACHE_MAX = 256;

/**
 * Per key CONTENT, least recently used first: a lookup that builds a fresh
 * `{ keys }` on every call gets the same patch — and so the same memoized
 * models downstream, which key on the patch — walk after walk and session after
 * session. Keyed on content rather than on the answer object, so stable
 * identity is not a requirement a lookup has to know about.
 */
const patches = new Map<string, ProviderKeys>();

/**
 * The {@link ProviderKeys} patch `answer` stands for, or `undefined` for the
 * server's own keys. Every provider credential name is present: the client's
 * key, or `undefined` for one it has none of.
 *
 * Two answers holding the same provider keys get the SAME frozen patch, so a
 * cache keyed on the patch (the session's models, `stepDelegate`'s runner) is
 * hit whether or not the lookup reuses its answer objects.
 *
 * @internal
 */
export function providerKeysOf(answer: ClientCredentials): ProviderKeys | undefined {
  if (answer === undefined) return undefined;
  const keys: Readonly<Record<string, string>> = "keys" in answer ? answer.keys : {};
  const values = ALL_PROVIDER_ENV_VARS.map((name) => keys[name] ?? null);
  const digest = JSON.stringify(values);
  const known = patches.get(digest);
  if (known) {
    patches.delete(digest);
    patches.set(digest, known);
    return known;
  }
  const patch: Record<string, string | undefined> = {};
  for (const name of ALL_PROVIDER_ENV_VARS) patch[name] = keys[name];
  const frozen = Object.freeze(patch);
  patches.set(digest, frozen);
  if (patches.size > PROVIDER_KEYS_CACHE_MAX) {
    const oldest = patches.keys().next().value;
    if (oldest !== undefined) patches.delete(oldest);
  }
  return frozen;
}

/**
 * `env` with `patch` applied: each name the patch sets is the client's, and
 * each it marks absent is left out. A copy of `env` when there is no patch.
 *
 * @internal
 */
export function withProviderKeys(
  env: Readonly<Record<string, string>>,
  patch: ProviderKeys | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (patch === undefined || !Object.hasOwn(patch, name)) out[name] = value;
  }
  for (const [name, value] of Object.entries(patch ?? {})) {
    if (value !== undefined) out[name] = value;
  }
  return out;
}

/** A run nobody owns, under a runtime with per-client keys: it spends none. */
const NO_CLIENT: ClientCredentials = Object.freeze({ refuse: "the run has no client" });

/**
 * The provider keys one walk of a run reads: `undefined` (the runtime's own)
 * only when the runtime keeps no per-client `lookup`. With one, a run with NO
 * client reads no provider key — failing closed, so a start that forgot its
 * `client` never spends the operator's keys — and a client's answer is its
 * patch.
 *
 * @internal
 */
export async function runProviderKeys(
  lookup: ServerCredentials | undefined,
  client: string | undefined,
): Promise<ProviderKeys | undefined> {
  if (lookup === undefined) return undefined;
  return providerKeysOf(client === undefined ? NO_CLIENT : await lookup(client));
}

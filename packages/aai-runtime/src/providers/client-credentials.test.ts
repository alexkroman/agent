// Copyright 2026 the AAI authors. MIT license.
/**
 * A `credentials` answer's three cases, the screen over a lookup, and the
 * provider env each answer makes: a client's keys REPLACE the base's provider
 * keys (one it has none of is absent, never the operator's), and nothing but
 * provider keys is touched.
 */

import { describe, expect, test } from "vitest";
import {
  PROVIDER_KEYS_CACHE_MAX,
  providerKeysOf,
  refusalOf,
  runProviderKeys,
  screenedCredentials,
  unknownCredentialName,
  withProviderKeys,
} from "./client-credentials.ts";

const base = { ASSEMBLYAI_API_KEY: "house", ANTHROPIC_API_KEY: "house", SUPABASE_URL: "db" };

describe("withProviderKeys over providerKeysOf", () => {
  test("a client's keys replace the base's provider keys, leaving the rest", () => {
    const keys = providerKeysOf({ keys: { ASSEMBLYAI_API_KEY: "alice" } });
    expect(withProviderKeys(base, keys)).toEqual({
      ASSEMBLYAI_API_KEY: "alice",
      SUPABASE_URL: "db",
    });
  });

  test("a refusal leaves no provider key at all", () => {
    expect(withProviderKeys(base, providerKeysOf({ refuse: "no key" }))).toEqual({
      SUPABASE_URL: "db",
    });
  });

  test("the server's own keys are a copy of the base", () => {
    expect(providerKeysOf(undefined)).toBeUndefined();
    const same = withProviderKeys(base, undefined);
    expect(same).toEqual(base);
    expect(same).not.toBe(base);
  });

  test("the same answer object is the same patch, so models memoized on it are reused", () => {
    const answer = { keys: { ASSEMBLYAI_API_KEY: "alice" } };
    expect(providerKeysOf(answer)).toBe(providerKeysOf(answer));
    expect(Object.isFrozen(providerKeysOf(answer))).toBe(true);
  });

  test("a FRESH answer holding the same keys is the same patch, so a per-call lookup still reuses models", () => {
    const first = providerKeysOf({ keys: { ASSEMBLYAI_API_KEY: "alice" } });
    expect(providerKeysOf({ keys: { ASSEMBLYAI_API_KEY: "alice" } })).toBe(first);
    expect(providerKeysOf({ keys: { ASSEMBLYAI_API_KEY: "bob" } })).not.toBe(first);
    // A refusal and an empty key set both mean "no provider key": one patch.
    expect(providerKeysOf({ refuse: "no key" })).toBe(providerKeysOf({ keys: {} }));
  });

  test("the cache is bounded: a key set pushed out builds a new, equal patch", () => {
    const first = providerKeysOf({ keys: { ASSEMBLYAI_API_KEY: "evicted" } });
    for (let i = 0; i < PROVIDER_KEYS_CACHE_MAX; i++) {
      providerKeysOf({ keys: { ASSEMBLYAI_API_KEY: `filler-${i}` } });
    }
    const again = providerKeysOf({ keys: { ASSEMBLYAI_API_KEY: "evicted" } });
    expect(again).not.toBe(first);
    expect(again).toEqual(first);
  });
});

describe("screenedCredentials", () => {
  test("passes the three shapes through", async () => {
    for (const answer of [undefined, { refuse: "x" }, { keys: { ASSEMBLYAI_API_KEY: "k" } }]) {
      await expect(screenedCredentials(() => answer)("u_1")).resolves.toEqual(answer);
    }
  });

  test("refuses a non-provider name, and a bare record that is not an answer", async () => {
    const smuggled = screenedCredentials(() => ({ keys: { DATABASE_URL: "postgres://x" } }));
    await expect(smuggled("u_1")).rejects.toThrow(/DATABASE_URL, not a provider credential/);
    const bare = screenedCredentials(() => JSON.parse(`{"ASSEMBLYAI_API_KEY":"k"}`));
    await expect(bare("u_1")).rejects.toThrow(/neither `keys` nor `refuse`/);
  });
});

describe("runProviderKeys", () => {
  test("no lookup: the runtime's own keys", async () => {
    await expect(runProviderKeys(undefined, "u_1")).resolves.toBeUndefined();
  });

  test("a lookup but no client: no provider key — never the operator's", async () => {
    const keys = await runProviderKeys(() => ({ keys: { ASSEMBLYAI_API_KEY: "k" } }), undefined);
    expect(withProviderKeys(base, keys)).toEqual({ SUPABASE_URL: "db" });
  });

  test("a client: its answer's patch", async () => {
    const keys = await runProviderKeys((c) => ({ keys: { ASSEMBLYAI_API_KEY: `of-${c}` } }), "u_1");
    expect(keys?.ASSEMBLYAI_API_KEY).toBe("of-u_1");
  });
});

test("refusalOf names the reason only for a refusal", () => {
  expect(refusalOf({ refuse: "sign in again" })).toBe("sign in again");
  expect(refusalOf({ keys: {} })).toBeUndefined();
  expect(refusalOf(undefined)).toBeUndefined();
});

test("unknownCredentialName names the first non-provider name", () => {
  expect(unknownCredentialName({ ASSEMBLYAI_API_KEY: "a", DATABASE_URL: "b" })).toBe(
    "DATABASE_URL",
  );
  expect(unknownCredentialName(undefined)).toBeUndefined();
});

/**
 * The half of `fda.ts` that `agent.test.ts` cannot reach.
 *
 * That spec hands the tools a `vi.fn()` in place of `fetchFdaLabel`, which is
 * right for what it is about — the cross-mention scan, the refuse-on-a-missing-
 * drug rule — and leaves the lookup itself, the cache and the section readers untested. This
 * file drives the REAL function, with no module mocking at all: `CallOptions`
 * carries a `fetch`, documented as being for exactly this, so the query openFDA
 * receives and the signal it is cancelled by are both observable from here
 * while `fetchJson`'s own screening, deadline and byte cap stay in the path.
 *
 * Drug names are unique per test on purpose — the cache in `fda.ts` is module
 * state shared by every test in this file, which is the same thing it is in a
 * session and is the reason it exists.
 */

import type { CallOptions } from "@alexkroman1/aai/tools";
import { describe, expect, test, vi } from "vitest";
import { fetchFdaLabel, first, MAX_CACHED_LABELS, sectionText, toDrugInfo } from "./fda.ts";

/** `CallOptions` whose `fetch` answers one JSON body; its `mock.calls` are the requests. */
function stubFetch(body: unknown, status = 200) {
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () => new Response(JSON.stringify(body), { status }),
  );
  return { fetch } satisfies CallOptions;
}

const ASPIRIN = {
  results: [
    {
      openfda: { generic_name: ["ASPIRIN"], manufacturer_name: ["SMITH &amp; NEPHEW"] },
      purpose: ["Pain reliever"],
    },
  ],
};

describe("fetchFdaLabel", () => {
  test("asks openFDA for the generic OR brand match and answers the first result", async () => {
    const options = stubFetch(ASPIRIN);

    const label = await fetchFdaLabel("Aspirin", options);
    const url = String(options.fetch.mock.calls[0]?.[0]);

    expect(label).toMatchObject({ purpose: ["Pain reliever"] });
    // Lowercased and URL-encoded, and BOTH fields searched — a caller who says
    // "Advil" has to reach the same label as one who says "ibuprofen".
    expect(url).toContain('openfda.generic_name:"aspirin"');
    expect(url).toContain('openfda.brand_name:"aspirin"');
  });

  test("a second question about the same drug does not go back to the network", async () => {
    // The whole reason the cache is in this module rather than in either tool:
    // a session that looks a drug up and then checks it for interactions would
    // otherwise pay the round-trip twice.
    const options = stubFetch({ results: [{ purpose: ["Anticoagulant"] }] });

    await fetchFdaLabel("dabigatran", options);
    await fetchFdaLabel("DABIGATRAN", options);

    expect(options.fetch).toHaveBeenCalledTimes(1);
  });

  test("a failed lookup is NOT cached, so the next turn retries", async () => {
    // openFDA answers 404 for a search that matches nothing, which `fetchJson`
    // reports as a `ToolFailure` rather than throwing. Caching it would pin a
    // transient outage for the rest of the call.
    const options = stubFetch({ error: { code: "NOT_FOUND" } }, 404);

    expect(await fetchFdaLabel("sparkleforin", options)).toBeNull();
    expect(await fetchFdaLabel("sparkleforin", options)).toBeNull();

    expect(options.fetch).toHaveBeenCalledTimes(2);
  });

  test("a caller's abort answers that caller null at once", async () => {
    // What `CallOptions.signal` buys this template: `check_drug_interaction`
    // fires one of these per drug, and a hang-up mid-check must not wait on any.
    let answer: (response: Response) => void = () => {};
    const fetch = vi.fn<typeof globalThis.fetch>(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const controller = new AbortController();

    const pending = fetchFdaLabel("rosuvastatin", { fetch, signal: controller.signal });
    controller.abort();

    expect(await pending).toBeNull();
    answer(new Response(JSON.stringify({ results: [{ purpose: ["Statin"] }] })));
  });

  test("one session's abort does not answer another session's lookup null", async () => {
    // The cache is per SANDBOX: session A and session B can both be waiting on
    // the one request for a drug. A's hang-up must not tell B the drug does not
    // exist, so the shared request carries neither caller's signal.
    let answer: (response: Response) => void = () => {};
    const fetch = vi.fn<typeof globalThis.fetch>(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const a = new AbortController();
    const b = new AbortController();

    const forA = fetchFdaLabel("warfarin", { fetch, signal: a.signal });
    const forB = fetchFdaLabel("warfarin", { fetch, signal: b.signal });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);

    a.abort();
    expect(await forA).toBeNull();
    // The shared request is still running for B.
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);

    answer(new Response(JSON.stringify({ results: [{ purpose: ["Anticoagulant"] }] })));
    expect(await forB).toMatchObject({ purpose: ["Anticoagulant"] });
  });

  test("the cache holds at most MAX_CACHED_LABELS names, dropping the oldest", async () => {
    const options = stubFetch({ results: [{ purpose: ["Filler"] }] });
    await fetchFdaLabel("cap-first", options);
    for (let i = 0; i < MAX_CACHED_LABELS; i++) await fetchFdaLabel(`cap-${i}`, options);
    const calls = options.fetch.mock.calls.length;

    // The first name was evicted to make room, so asking again goes back out.
    await fetchFdaLabel("cap-first", options);
    expect(options.fetch).toHaveBeenCalledTimes(calls + 1);
  });
});

describe("label section readers", () => {
  test("first decodes the entities SPL leaves in the text", () => {
    // Read ALOUD by a voice agent: "SMITH ampersand-a-m-p" is the failure.
    expect(first(["SMITH &amp; NEPHEW"])).toBe("SMITH & NEPHEW");
    expect(first("it&#39;s a bare string, not an array")).toBe("it's a bare string, not an array");
  });

  test("first answers undefined for anything that is not a string", () => {
    // The runtime half of dropping the `as string[] | undefined` casts: openFDA
    // serves `effective_time` and `id` as bare values and a section can be
    // missing entirely, and neither may crash a lookup.
    expect(first(undefined)).toBeUndefined();
    expect(first([])).toBeUndefined();
    expect(first([{ not: "a string" }])).toBeUndefined();
    expect(first(20_240_101)).toBeUndefined();
  });

  test("sectionText joins every entry, so a split section is scanned whole", () => {
    // A Drug Interactions section split across entries with the cross-mention
    // in the second one is exactly the case where reading only the first would
    // report "no interaction found".
    expect(sectionText(["Ask a doctor.", "Do not use with WARFARIN."])).toBe(
      "Ask a doctor. Do not use with WARFARIN.",
    );
    expect(sectionText(undefined)).toBe("");
  });

  test("toDrugInfo scans the whole decoded section, not just its first entry", () => {
    const info = toDrugInfo("ibuprofen", {
      openfda: { generic_name: ["IBUPROFEN"] },
      drug_interactions: ["Ask a doctor before use.", "Taking with WARFARIN &amp; aspirin."],
    });

    expect(info.interactionsText).toContain("warfarin & aspirin");
    expect(info.aliases).toEqual(["ibuprofen"]);
  });
});

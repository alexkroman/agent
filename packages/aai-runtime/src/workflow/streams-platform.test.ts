// Copyright 2026 the AAI authors. MIT license.
/**
 * The platform progress client's side of the wire: the request it sends and what
 * it does with an answer. The `StreamStore` CONTRACT over this client is
 * `streams-conformance.test.ts`; the route that answers it is `aai-server`'s.
 */

import { describe, expect, test } from "vitest";
import { createPlatformStreams } from "./streams-platform.ts";

type Body = Record<string, unknown>;

const BASE = "https://platform.test/conformance";

/** A client over a fake platform answering `result`, recording each request. */
function clientAnswering(result: unknown, status = 200) {
  const requests: { url: string; body: Body }[] = [];
  const streams = createPlatformStreams({
    base: BASE,
    token: "sandbox-token",
    fetch: async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) as Body });
      return status === 200 ? Response.json({ result }) : new Response("nope", { status });
    },
  });
  return { streams, requests };
}

describe("createPlatformStreams", () => {
  test("POSTs to the progress route with the value encoded", async () => {
    const { streams, requests } = clientAnswering(0);
    expect(await streams.write("wrun_wire", "default", new Uint8Array([7]))).toBe(0);
    expect(requests[0]?.url).toBe(`${BASE}/workflow-progress`);
    expect(requests[0]?.body).toEqual({
      method: "write",
      runId: "wrun_wire",
      namespace: "default",
      // TEXT, so the platform never sees a decoded author value.
      value: expect.stringContaining('"__type":"Uint8Array"'),
    });
  });

  test("a read sends an absent startIndex as null, and a blank namespace as the default", async () => {
    const { streams, requests } = clientAnswering([]);
    await streams.read("wrun_wire", { namespace: "" });
    expect(requests[0]?.body).toMatchObject({
      method: "read",
      namespace: "default",
      startIndex: null,
    });
  });

  test("a write the platform REFUSES (-1) rejects, so stepReport sees a lost line", async () => {
    const { streams } = clientAnswering(-1);
    await expect(streams.write("wrun_wire", "default", "line")).rejects.toThrow(/refused/);
  });

  test("decodes the rows it can read and drops the ones it cannot", async () => {
    const { streams } = clientAnswering([
      { idx: 0, value: '{"__type":"Uint8Array","data":"Bw=="}' },
      { idx: "1", value: '"wrong index type"' },
      { idx: 2, value: { decoded: true } },
      null,
      { idx: 3, value: '"ok"' },
    ]);
    expect(await streams.read("wrun_wire", { startIndex: 0 })).toEqual([
      { index: 0, value: new Uint8Array([7]) },
      { index: 3, value: "ok" },
    ]);
  });

  test("a read answer that is not a list is an empty read", async () => {
    const { streams } = clientAnswering({ not: "a list" });
    expect(await streams.read("wrun_wire", {})).toEqual([]);
  });

  test("a failed write REJECTS — swallowing it is stepReport's call, not the store's", async () => {
    const { streams } = clientAnswering(undefined, 500);
    await expect(streams.write("wrun_wire", "default", "line")).rejects.toThrow();
  });

  test("a non-integer index off the wire is refused rather than believed", async () => {
    const { streams } = clientAnswering("3");
    await expect(streams.tail("wrun_wire", "default")).rejects.toThrow(/non-integer/);
  });
});

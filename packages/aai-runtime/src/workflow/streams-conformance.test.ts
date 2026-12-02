// Copyright 2026 the AAI authors. MIT license.

import { createMemoryStreams, type StreamStore } from "./streams.ts";
import { streamConformance, streamRunIds } from "./streams-conformance.ts";
import { createPlatformStreams } from "./streams-platform.ts";

/* -------------------------------------------------------------------------- */
/* The memory arm — the reference                                             */
/* -------------------------------------------------------------------------- */

const memoryStore = createMemoryStreams();
streamConformance({ label: "memory", streams: () => memoryStore, uid: streamRunIds("mem") });

/* -------------------------------------------------------------------------- */
/* The platform arm, over a handler-shaped transport                          */
/* -------------------------------------------------------------------------- */

type Body = Record<string, unknown>;

function str(body: Body, key: string): string {
  const value = body[key];
  if (typeof value !== "string") throw new Error(`${key} is required`);
  return value;
}

/**
 * What `aai-server`'s handler does, over a memory store of ENCODED text — the
 * platform stores the codec's text without interpreting it, so the fake does too,
 * and the round trip through the client's codec is real.
 */
async function serve(store: StreamStore, body: Body): Promise<unknown> {
  const runId = str(body, "runId");
  const namespace = str(body, "namespace");
  switch (body.method) {
    case "write":
      return store.write(runId, namespace, str(body, "value"));
    case "read": {
      const startIndex = body.startIndex;
      if (startIndex !== null && typeof startIndex !== "number") {
        throw new Error("startIndex must be an integer or null");
      }
      const chunks = await store.read(runId, { namespace, startIndex: startIndex ?? undefined });
      return chunks.map((chunk) => ({ idx: chunk.index, value: chunk.value }));
    }
    case "tail":
      return store.tail(runId, namespace);
    default:
      throw new Error("unknown workflow-progress method");
  }
}

function platformStreamsOver(store: StreamStore): StreamStore {
  const fetchFn: typeof globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as Body;
    try {
      const result = await serve(store, body);
      return new Response(JSON.stringify({ result }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    } catch (err: unknown) {
      return new Response(err instanceof Error ? err.message : "failed", { status: 500 });
    }
  };
  return createPlatformStreams({
    base: "https://platform.test/conformance",
    token: "sandbox-token",
    fetch: fetchFn,
  });
}

const platformStore = platformStreamsOver(createMemoryStreams());
streamConformance({
  label: "platform (handler-shaped transport)",
  streams: () => platformStore,
  uid: streamRunIds("plat"),
});

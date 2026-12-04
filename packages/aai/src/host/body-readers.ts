// Copyright 2026 the AAI authors. MIT license.
/**
 * The two size-capped body readers every host-side surface shares, on
 * `/host-internal`: {@link readBody} for a Node request a server is ANSWERING,
 * and {@link readStreamCapped} for a web stream a process is PULLING.
 *
 * There were four copies — the workflow API's (`aai-runtime`), the guest
 * studio's, `aai-server`'s `_read-capped.ts`, and one in the studio's project
 * tools — and the two node-request copies disagreed on both of the decisions
 * that matter, each with a comment explaining why the other was wrong. Here
 * rather than on `aai-runtime/internal` for the reason `bearer.ts` gives: the
 * guest harness holds no copy of `aai-runtime`, so a helper it calls on its own
 * must come from the SDK.
 *
 * Both count **per chunk, never from `Content-Length`** — a client controls that
 * header independently of what it sends, and a chunked body has none.
 *
 * @module body-readers
 */

import type { Readable } from "node:stream";

/** Raised by {@link readBody} when the stream ran past its cap. */
export class BodyTooLargeError extends Error {
  constructor(limit: number) {
    super(`body exceeds ${limit} bytes`);
    this.name = "BodyTooLargeError";
  }
}

/** The message {@link readBody} rejects with when the request closes before `end`. */
export const BODY_CLOSED_MESSAGE: string = "Request closed before body completed";

/**
 * Read a request body, refusing anything past `limit` with a
 * {@link BodyTooLargeError} — which every caller maps to a 413.
 *
 * An over-limit body is **discarded as it arrives rather than answered by
 * destroying the socket**. What the cap has to bound is MEMORY, and dropping the
 * chunks does that completely; destroying the request additionally stops the
 * upload, which sounds strictly better and costs the thing that matters — the
 * client gets a socket error instead of the 413. So the bytes already in flight
 * are allowed to arrive and be thrown away, and the rejection lands at `end`. An
 * endless upload is bounded by Node's own `server.requestTimeout`.
 *
 * A **`close` without `end`** — the client went away mid-upload — rejects too.
 * Node does not reliably emit `error` for an aborted request, so without it the
 * promise parks forever and the chunks read so far are retained with it.
 * `close` also follows `end` on every completed read; the first settle wins, so
 * on the happy path it is a no-op.
 */
export function readBody(req: Readable, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let chunks: Buffer[] | null = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        // Released here, not at `end`: holding a limit's worth of buffer for the
        // rest of a large body is the allocation this is meant to prevent.
        chunks = null;
        return;
      }
      chunks?.push(chunk);
    });
    req.on("end", () => {
      if (chunks === null) reject(new BodyTooLargeError(limit));
      else resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
    req.on("close", () => reject(new Error(BODY_CLOSED_MESSAGE)));
  });
}

/**
 * Buffer a web stream, or answer `null` the moment the running total passes
 * `maxBytes`. An absent body reads as empty.
 *
 * Unlike {@link readBody} the stream is **cancelled at the cap**, not drained:
 * these are bodies this process PULLS (a fetched response, a request it is
 * proxying), so no peer is waiting on a 413 and stopping the transfer is pure
 * gain — it is what releases the connection.
 *
 * Preallocating from `Content-Length` is deliberately NOT done: it would let a
 * caller trigger a large allocation with a declared length and an empty body.
 * One chunk is the ordinary case for a small body, and `Buffer.concat` copies
 * even then, so that case wraps the existing memory instead.
 */
export async function readStreamCapped(
  body: ReadableStream<Uint8Array> | null | undefined,
  maxBytes: number,
): Promise<Buffer | null> {
  if (!body) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const only = chunks.length === 1 ? chunks[0] : undefined;
  if (only) return Buffer.from(only.buffer, only.byteOffset, only.byteLength);
  return Buffer.concat(chunks, total);
}

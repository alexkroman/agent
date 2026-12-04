// Copyright 2026 the AAI authors. MIT license.
/**
 * The shared capped readers.
 *
 * `readBody` is fed by `push` into a real `IncomingMessage` over an unconnected
 * socket — no listener, no port. Its two decisions are the ones the guest
 * studio's former copy made the other way round: a close without `end` must
 * SETTLE (a leak like that has no later symptom to assert on), and a body past
 * the cap must leave the request ALIVE so the caller can still answer 413.
 */

import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { describe, expect, test } from "vitest";
import { tick } from "./_test-utils.ts";
import {
  BODY_CLOSED_MESSAGE,
  BodyTooLargeError,
  readBody,
  readStreamCapped,
} from "./body-readers.ts";

const request = (): IncomingMessage => new IncomingMessage(new Socket());

describe("readBody", () => {
  test("concatenates the request's chunks", async () => {
    const req = request();
    const body = readBody(req, 1024);
    req.push(Buffer.from('{"a":"é'));
    req.push(Buffer.from('ü"}'));
    req.push(null);
    expect((await body).toString("utf8")).toBe('{"a":"éü"}');
  });

  test("a body exactly at the cap is admitted", async () => {
    const req = request();
    const body = readBody(req, 4);
    req.push(Buffer.from("abcd"));
    req.push(null);
    expect((await body).toString("utf8")).toBe("abcd");
  });

  test("past the cap: BodyTooLargeError at end, and the request is NOT destroyed", async () => {
    const req = request();
    const body = readBody(req, 4);
    let settled = false;
    body.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    // Counted across chunks, so a cap cannot be split past.
    req.push(Buffer.from("abc"));
    req.push(Buffer.from("de"));
    await tick();
    // Alive and unsettled after the crossing chunk: destroying here is what
    // turned the 413 into a socket error for the client.
    expect(req.destroyed).toBe(false);
    expect(settled).toBe(false);
    req.push(null);
    await expect(body).rejects.toBeInstanceOf(BodyTooLargeError);
  });

  test("a close without end SETTLES rather than parking forever", async () => {
    const req = request();
    const body = readBody(req, 1024);
    req.push(Buffer.from("half a payl"));
    // The aborted upload: no `end`, and Node does not reliably emit `error`.
    req.destroy();
    await expect(body).rejects.toThrow(BODY_CLOSED_MESSAGE);
  });

  test("a close after the cap was crossed but before end still settles", async () => {
    const req = request();
    const body = readBody(req, 2);
    req.push(Buffer.from("abc"));
    req.destroy();
    await expect(body).rejects.toThrow(BODY_CLOSED_MESSAGE);
  });

  test("a stream error rejects with the stream's own error", async () => {
    const req = request();
    const body = readBody(req, 1024);
    req.destroy(new Error("ECONNRESET"));
    await expect(body).rejects.toThrow("ECONNRESET");
  });

  test("the close guard does not spoil a completed read", async () => {
    const req = request();
    const body = readBody(req, 1024);
    const closed = new Promise<void>((resolve) => req.on("close", () => resolve()));
    req.push(Buffer.from("done"));
    req.push(null);
    // `close` follows `end` on every completed request; the first settle wins.
    // Wait for the event so the guard has fired before the assertion.
    await closed;
    expect((await body).toString("utf8")).toBe("done");
  });
});

/** A stream of `chunks` byte arrays, counting how many the reader pulled. */
function chunked(chunks: number[]) {
  let pulled = 0;
  let cancelled = false;
  const queue = [...chunks];
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const n = queue.shift();
      if (n === undefined) {
        controller.close();
        return;
      }
      pulled += 1;
      controller.enqueue(new Uint8Array(n).fill(0x61));
    },
    cancel() {
      cancelled = true;
    },
  });
  return { stream, pulled: () => pulled, cancelled: () => cancelled };
}

describe("readStreamCapped", () => {
  test("an absent body is empty, not refused", async () => {
    await expect(readStreamCapped(null, 10)).resolves.toEqual(Buffer.alloc(0));
    await expect(readStreamCapped(undefined, 10)).resolves.toEqual(Buffer.alloc(0));
  });

  test("returns every byte when the total is within the cap, the cap included", async () => {
    const body = chunked([4, 3, 3]);
    const read = await readStreamCapped(body.stream, 10);
    expect(read?.toString()).toBe("a".repeat(10));
  });

  test("a single chunk comes back intact", async () => {
    const read = await readStreamCapped(chunked([5]).stream, 10);
    expect(read?.toString()).toBe("aaaaa");
  });

  test("refuses past the cap and cancels the rest unread", async () => {
    const body = chunked([6, 6, 6, 6]);
    await expect(readStreamCapped(body.stream, 10)).resolves.toBeNull();
    expect(body.pulled()).toBe(2);
    expect(body.cancelled()).toBe(true);
  });
});

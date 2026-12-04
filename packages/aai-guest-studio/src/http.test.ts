// Copyright 2026 the AAI authors. MIT license.
/**
 * The HTTP primitive both `/studio/*` surfaces share. Their bounded body read
 * is `readBody` on `@alexkroman1/aai/host-internal`, specced beside it
 * (`aai/src/host/body-readers.test.ts`).
 *
 * UNIT tier: real `IncomingMessage`/`ServerResponse` objects over an
 * unconnected socket — no listener, no port, no filesystem. The stream is fed
 * by `push`, which is the typed seam that keeps a fake request out of this
 * file (and any cast with it).
 */

import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { describe, expect, test } from "vitest";
import { CORS_HEADERS, sendJson } from "./http.ts";

/**
 * A real request whose bytes this test pushes in, plus the response wired to
 * it.
 *
 * `assignSocket` is what makes a detached `ServerResponse` writable at all,
 * and intercepting the socket's `write` is what lets the assertions read the
 * bytes without a peer to send them to — the same shape `studio/chat.test.ts`
 * uses for the surface one layer up.
 */
function exchange(): {
  req: IncomingMessage;
  res: ServerResponse;
  written: () => string;
} {
  const req = new IncomingMessage(new Socket());
  const res = new ServerResponse(req);
  const chunks: Buffer[] = [];
  const socket = new Socket();
  socket.write = (chunk: Uint8Array | string): boolean => {
    // Narrowed rather than cast: `Buffer.from` has no overload for the union,
    // and a cast here would be a laundered value in place of two branches.
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
    return true;
  };
  res.assignSocket(socket);
  return { req, res, written: () => Buffer.concat(chunks).toString("utf8") };
}

describe("sendJson", () => {
  test("writes the status, the JSON body and this surface's CORS policy", () => {
    const { res, written } = exchange();
    sendJson(res, 423, { error: "a turn is already running" });
    const out = written();
    expect(out).toContain("HTTP/1.1 423");
    expect(out).toContain("Content-Type: application/json");
    expect(out.endsWith('{"error":"a turn is already running"}')).toBe(true);
    // The browser talks to `/studio/chat` from the studio origin, so every
    // answer — errors included — has to carry these three.
    for (const [name, value] of Object.entries(CORS_HEADERS)) {
      expect(out).toContain(`${name}: ${value}`);
    }
  });

  test("the CORS policy is the narrow one both surfaces expect", () => {
    // POST plus the preflight, and exactly the two headers the chat surface
    // sends (a bearer and a JSON content type). Widening this is a decision,
    // not a detail.
    expect(CORS_HEADERS).toEqual({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "authorization, content-type",
    });
  });
});

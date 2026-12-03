// Copyright 2026 the AAI authors. MIT license.
/**
 * The one reading of `X-Forwarded-Proto`: its FIRST entry, trimmed and
 * lowercased, or `undefined` when absent or blank.
 *
 * Whether the header may be TRUSTED is each caller's decision — the telephony
 * webhook reads it to name the origin the carrier dialled, `cookieSignIn` only
 * under `trustProxy`.
 */

import type http from "node:http";

/** The first `X-Forwarded-Proto` entry, lowercased. */
export function forwardedProto(req: Pick<http.IncomingMessage, "headers">): string | undefined {
  const raw = req.headers["x-forwarded-proto"];
  const first = (Array.isArray(raw) ? raw[0] : raw)?.split(",")[0]?.trim().toLowerCase();
  return first === "" ? undefined : first;
}

// Copyright 2026 the AAI authors. MIT license.
/**
 * The small HTTP primitives the guest's `/studio/*` surfaces share.
 *
 * There are two of them now — the PUBLIC chat surface (`studio/chat.ts`,
 * gated by the per-session `chatToken`) and the PLATFORM session-install
 * surface (`studio/session-init.ts`, gated by the per-sandbox host token) —
 * and they must answer with the same CORS policy. The bounded body read they
 * share is `readBody` on `@alexkroman1/aai/host-internal`, the one copy the
 * workflow API uses too. This package kept its own until the two disagreed: this one destroyed the socket at the cap (so a client got a
 * connection error instead of a 413), the other had no `close` guard.
 */

import type { ServerResponse } from "node:http";
import { writeJson } from "aai-guest-core/http";

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type",
};

/** The `/studio/*` responder: {@link writeJson} plus this surface's CORS policy. */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  writeJson(res, status, body, CORS_HEADERS);
}

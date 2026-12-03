// Copyright 2026 the AAI authors. MIT license.
/**
 * The IANA time zone a CLIENT reported for its session — `?tz=` on
 * `WS /websocket`, which `@alexkroman1/aai-ui` sends from the browser's own
 * `Intl.DateTimeFormat().resolvedOptions().timeZone` unless told not to — so
 * "remind me at five" and "what time is it" mean the caller's five and the
 * caller's now, not the server's.
 *
 * Checked and canonicalized at the upgrade (`normalizeTimeZone`: a zone this
 * runtime does not know is dropped), recorded under the session id before the
 * session exists (beside `?location=`, `?phone=` and `?client=`), and read by a
 * tool with {@link sessionClientTimeZone}. The runtime also states the
 * session's local time in the system prompt when a zone is known.
 *
 * Stored like `session-phone.ts` and for its reason: the runtime records the
 * zone and a tool in the agent bundle reads it, which are two copies of this
 * module, so the map hangs off `globalThis` under a `Symbol.for` key. The map,
 * the rule and the one writer (which applies it) are
 * `_session-identity-store.ts`.
 *
 * @module
 */

import {
  liveSessionEntry,
  recordSessionIdentity,
  sessionTimeZoneEntries,
} from "./_session-identity-store.ts";
import type { ToolContext } from "./tool-context.ts";

export { normalizeTimeZone } from "./_session-identity-store.ts";

/**
 * Record the zone a session's socket reported, canonical (`normalizeTimeZone`;
 * one this runtime does not know is not recorded). A resume that reports none
 * keeps the previous one: the caller only calls this with a zone.
 *
 * @internal — the runtime's half; `recordSessionIdentity` records every field at once.
 */
export function setSessionTimeZone(sessionId: string, timeZone: string): void {
  recordSessionIdentity(sessionId, { timeZone });
}

/**
 * The IANA time zone this session's client reported (`?tz=` on
 * `WS /websocket` — sent automatically by `createBrowserSession` and
 * `mountClient` unless their `timeZone` option is `false`), canonical —
 * `"America/New_York"` — or `undefined` when it reported none or one this
 * runtime does not know. A phone call has none.
 *
 * Pass it to the `@alexkroman1/aai/experimental` zoned-time helpers so a time
 * the caller SAID becomes the right instant:
 *
 * ```ts
 * import { sessionClientTimeZone, tool } from "@alexkroman1/aai";
 * import { nextClockTime } from "@alexkroman1/aai/experimental";
 * import { z } from "zod";
 *
 * export default tool({
 *   description: "When is the next HH:MM on the caller's clock?",
 *   inputSchema: z.object({ time: z.string() }),
 *   execute({ time }, ctx) {
 *     const zone = sessionClientTimeZone(ctx);
 *     if (!zone) return { error: "I don't know the caller's time zone." };
 *     return { at: new Date(nextClockTime(ctx.now(), time, zone)).toISOString() };
 *   },
 * });
 * ```
 *
 * **Trust model: it is whatever the connecting client CLAIMED.**
 */
export function sessionClientTimeZone(ctx: Pick<ToolContext, "sessionId">): string | undefined {
  return liveSessionEntry(sessionTimeZoneEntries(), ctx.sessionId)?.timeZone;
}

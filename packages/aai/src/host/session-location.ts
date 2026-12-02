// Copyright 2026 the AAI authors. MIT license.
/**
 * The location-aware BUILTINS' view of a session's location — `google_places`
 * and `open_meteo` default to "here" without the caller saying where here is.
 *
 * The location itself lives in `sdk/session-location.ts`, on a global slot a
 * custom tool in the agent bundle can read too (`sessionClientLocation`); what
 * this module adds is what only the builtins need: the coordinate cache, so a
 * geocode is paid once per location rather than once per call, and the town
 * extraction a place-name geocoder wants.
 *
 * The value is an address or a browser's "lat,lng" fix — treat it as PII: never log it.
 */

import {
  type SessionCoords,
  sessionClientLocation,
  sessionLocationEntry,
} from "../sdk/session-location.ts";

export type { SessionCoords } from "../sdk/session-location.ts";
export { setSessionLocation } from "../sdk/session-location.ts";

/** The session's effective location, if any — see `sessionClientLocation`. */
export function getSessionLocation(ctx: { sessionId: string }): string | undefined {
  return sessionClientLocation(ctx);
}

/**
 * The session location's coordinates, resolved once with `resolve` and
 * cached. `undefined` when the session has no location or it did not resolve.
 */
export async function sessionCoords(
  ctx: { sessionId: string },
  resolve: (location: string) => Promise<SessionCoords | undefined>,
): Promise<SessionCoords | undefined> {
  const entry = sessionLocationEntry(ctx.sessionId);
  if (!entry) return;
  if (entry.coords !== undefined) return entry.coords ?? undefined;
  const coords = coordsOf(entry.location) ?? (await resolve(entry.location));
  // Re-read: the session may have reported a new location while this awaited.
  const now = sessionLocationEntry(ctx.sessionId);
  if (now?.location === entry.location) now.coords = coords ?? null;
  return coords;
}

/**
 * A location that already IS coordinates — `"41.8781,-87.6298"`, what a page reporting
 * the browser's geolocation sends — as coordinates; `undefined` for an address or a
 * place name, and for numbers off the globe. Never handed to a geocoder: Places text
 * search answers a coordinate pair with a 400 ("Coordinates are not valid input"), which
 * left a located session with no bias and no drive distances.
 */
export function coordsOf(location: string): SessionCoords | undefined {
  const match = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(location.trim());
  if (!match) return;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return;
  return { latitude, longitude };
}

/**
 * The town part of a street address, for a geocoder that matches place names
 * only: "123 Example St, Portland, OR 97201" → "Portland, OR". Drops a
 * leading street segment (one that starts with a house number) and postal
 * codes; an address with no commas is returned as it is.
 */
export function townOf(location: string): string {
  const parts = location.split(",").map((p) => p.trim());
  // The street goes first — and every part of it: a five-digit house number looks like a
  // postcode, and Google's formatting leads with the place ("Infinite Loop 1, 1 Infinite
  // Loop, Cupertino, CA 95014, USA"), a number either side of the name. So drop leading
  // parts with a digit in them until the first plain name, the town.
  while (parts.length > 1 && /\d/.test(parts[0] ?? "")) parts.shift();
  const town = parts.map((p) => p.replace(/\b\d{4,}(-\d+)?\b/g, "").trim()).filter(Boolean);
  return town.join(", ") || location;
}

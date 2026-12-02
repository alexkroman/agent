// Copyright 2026 the AAI authors. MIT license.
/**
 * `browserLocation` — the browser's own position as the `location` a session
 * carries, so "near me" and "the weather" answer for where the person IS
 * rather than a saved address. `open_meteo` and `google_places` read a
 * `"lat,lng"` fix like any other place.
 *
 * The browser's permission prompt is the hard part, and this is where it is
 * handled once: never on page load (a prompt nobody asked for is a prompt
 * people decline), but on the gesture that starts a conversation — and read
 * silently after that, once permission is granted. A declined or unavailable
 * fix sends no `location`, so whatever else the agent knows stands.
 *
 * @module
 */

/**
 * Options for {@link browserLocation}.
 *
 * @input
 * @public
 */
export type BrowserLocationOptions = {
  /**
   * How old a fix may be before it is read again, in ms. Defaults to ten
   * minutes: plenty for weather and "near me".
   */
  maxAgeMs?: number | undefined;
  /** How long one read may take before it is given up on, in ms. Defaults to 8000. */
  timeoutMs?: number | undefined;
};

/**
 * The browser's position, read on your terms. See {@link browserLocation}.
 *
 * @sealed
 * @public
 */
export type BrowserLocation = {
  /**
   * The latest fix as `"lat,lng"` (four decimals, about 10 m), or `undefined`
   * when there is none. Pass it as `mountClient({ location })` — a getter, so
   * every connection attempt carries the newest fix.
   */
  readonly current: () => string | undefined;
  /**
   * Read the position WITHOUT prompting: only when permission was already
   * granted. Call it on page load.
   */
  readonly refresh: () => Promise<void>;
  /**
   * Call it from the gesture that starts a conversation, and await it before
   * connecting. The first time, it shows the browser's prompt and waits for
   * the answer, so this very connection already carries the fix; later, it
   * refreshes a stale fix in the background without waiting. Once declined,
   * it never asks again.
   */
  readonly request: () => Promise<void>;
};

const DEFAULT_MAX_AGE_MS = 10 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 8000;

/**
 * A handle on the browser's position for the session's `location` option.
 *
 * @example Weather for where the person is, asked when they press start
 * ```tsx
 * import { browserLocation, mountClient } from "@alexkroman1/aai-ui";
 *
 * const here = browserLocation();
 * void here.refresh(); // silent: only if they already allowed it
 *
 * mountClient({ location: here.current });
 * // In the start button's handler, before `session.start()`:
 * //   await here.request();
 * ```
 *
 * @param options - How stale a fix may get, and how long a read may take.
 * @returns The handle: `current`, `refresh` and `request`.
 *
 * @public
 */
export function browserLocation(options: BrowserLocationOptions = {}): BrowserLocation {
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let fix: string | undefined;
  let fixedAt = 0;

  const read = (): Promise<void> =>
    new Promise((resolve) => {
      const geolocation = globalThis.navigator?.geolocation;
      if (!geolocation) return resolve();
      geolocation.getCurrentPosition(
        (p) => {
          fix = `${p.coords.latitude.toFixed(4)},${p.coords.longitude.toFixed(4)}`;
          fixedAt = Date.now();
          resolve();
        },
        () => resolve(), // declined or unavailable: no location is sent
        { timeout: timeoutMs, maximumAge: maxAgeMs, enableHighAccuracy: false },
      );
    });

  const permission = async (): Promise<PermissionState | "unknown"> => {
    try {
      return (await globalThis.navigator.permissions.query({ name: "geolocation" })).state;
    } catch {
      return "unknown"; // no Permissions API (older Safari): only a read can tell
    }
  };

  return {
    current: () => fix,
    async refresh() {
      if ((await permission()) === "granted") await read();
    },
    async request() {
      const state = await permission();
      if (state === "denied") return;
      if (state === "prompt" || (state === "unknown" && fix === undefined)) {
        await read();
        return;
      }
      if (Date.now() - fixedAt > maxAgeMs) void read();
    },
  };
}

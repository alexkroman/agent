// Copyright 2026 the AAI authors. MIT license.
/**
 * `@alexkroman1/aai-ui/testing` — a session for a `client.tsx`'s specs.
 *
 * A component under test reads its session through the hooks (`useSession`,
 * `useSessionId`, `useEvent`, `useInbox`, …), and a real one needs a
 * microphone, an `AudioContext` and the agent's socket before it reaches
 * `"listening"`. {@link createTestSession} is a session with none of them:
 * its snapshot is whatever the spec sets with `update`, its methods are
 * recorded in `calls`, and its `wrapper` puts it where every hook looks — so the hooks under test are the REAL ones, not a `vi.mock` of
 * them that has to be kept in step with this package by hand.
 *
 * `BrowserSession` is sealed (only this package can make one), which is why
 * this is published rather than left for each project to write: an object
 * literal standing in for it does not type-check, and a cast one silently
 * misses each member the session gains.
 *
 * {@link stubGeolocation} is the rest of a page's browser that a spec has to
 * fake: a `navigator.geolocation` that answers only when the spec says so,
 * and a `navigator.permissions.query` that reports the permission the spec
 * sets, for a page that reads `browserLocation()`.
 *
 * Framework-agnostic: it imports neither `vitest` nor Testing Library, so a
 * stub that replaces a global returns a `restore()` that the caller must call.
 *
 * @module testing
 */

import { createElement, type ReactElement, type ReactNode } from "react";
import type { SessionIdentity } from "./client-identity.ts";
import { SessionProvider } from "./context.ts";
import {
  type BrowserSession,
  type browserSessionBrand,
  buildWsUrl,
  CLEARED_SESSION_STATE,
  type SessionSnapshot,
} from "./session/index.ts";

/**
 * One method call a {@link TestSession} recorded.
 *
 * @sealed
 * @public
 */
export type TestSessionCall = {
  /**
   * The member called: a `SessionActions` name (`"start"`, `"sendText"`, …),
   * `"connect"`, `"sendToolResult"`, or a push-to-talk edge as
   * `"userTurn.start"`, `"userTurn.commit"` or `"userTurn.clear"`.
   */
  readonly method: string;
  /** Its arguments, as passed. */
  readonly args: readonly unknown[];
};

/**
 * What {@link createTestSession} returns: a {@link BrowserSession} with a
 * snapshot the spec moves, and a log of what was called on it.
 *
 * @sealed
 * @public
 */
export type TestSession = BrowserSession & {
  /**
   * Move the snapshot and notify subscribers, so mounted hooks re-render.
   * Bumps `contentVersion` as the real session does for content, unless
   * `patch` names one.
   */
  update(patch: Partial<SessionSnapshot>): void;
  /** Every method call, oldest first. */
  readonly calls: readonly TestSessionCall[];
  /**
   * Puts this session where the session hooks read it — the provider
   * `mountClient()` installs around a real page. Shaped as Testing Library's
   * `wrapper`: `render(<Page />, { wrapper: session.wrapper })`.
   */
  readonly wrapper: (props: { children?: ReactNode }) => ReactElement;
};

/**
 * Options for {@link createTestSession}.
 *
 * @input
 * @public
 */
export type TestSessionOptions = {
  /**
   * The starting snapshot, over an idle, never-started one: `"disconnected"`,
   * `started` and `running` false, no messages, no error, and the `apiUrl` a
   * real session would dial for `identity.platformUrl`.
   */
  snapshot?: Partial<SessionSnapshot> | undefined;
  /**
   * Who the session is, over one that names no client, no server session and
   * no ticket. A getter (`sessionId: () => id`) is read each time a hook
   * reads it. With no `clientId`, `useInbox()` never dials.
   */
  identity?: Partial<SessionIdentity> | undefined;
};

/**
 * A session for a component spec, with no socket and no audio.
 *
 * The lifecycle methods move the snapshot as the real ones would at the
 * flags a page reads: `start()` sets `started` and `running`, `toggle()` flips
 * `running`, `end()` clears `started`, `running` and `recording`, `restart()`
 * and `resume()` call `end()` then `start()` (so `calls` holds all three), and `setMicMuted(m)` sets
 * `micMuted`. Nothing ever connects: move `state` with `update`. Every other
 * method only records.
 *
 * @example
 * ```ts
 * import { createTestSession } from "@alexkroman1/aai-ui/testing";
 *
 * const session = createTestSession();
 * // In a spec: render(<Page />, { wrapper: session.wrapper }), then click its button.
 * session.start();
 * session.getSnapshot().started; // true
 * session.calls; // [{ method: "start", args: [] }]
 * session.update({ state: "listening" }); // mounted hooks re-render
 * session.update({ customEvents: [{ id: 1, event: "order", data: { total: 18 } }] }); // reaches useEvent("order", …)
 * ```
 *
 * @public
 */
export function createTestSession(options: TestSessionOptions = {}): TestSession {
  const identity: SessionIdentity = {
    platformUrl: "http://localhost/",
    clientId: () => undefined,
    holderId: () => "holder-test",
    sessionId: () => undefined,
    ticket: () => undefined,
    ...options.identity,
  };
  let snapshot: SessionSnapshot = {
    state: "disconnected",
    contentVersion: 0,
    // The production definition of "nothing has happened yet", not a second
    // copy of it: a snapshot field added there must appear here too.
    ...CLEARED_SESSION_STATE,
    started: false,
    running: false,
    recording: false,
    micMuted: false,
    // Derived the way a real session derives it, so a page reading the scheme
    // or the path sees what production gives it: `ws://…/websocket`.
    apiUrl: buildWsUrl(identity.platformUrl).toString(),
    ...options.snapshot,
  };
  const subscribers = new Set<() => void>();
  const calls: TestSessionCall[] = [];
  const notify = () => {
    for (const sub of subscribers) sub();
  };
  const set = (patch: Partial<SessionSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    notify();
  };
  const record =
    (method: string, effect?: (...args: never[]) => void) =>
    (...args: never[]): void => {
      calls.push({ method, args });
      effect?.(...args);
    };

  // `restart` and `resume`, composed from the two methods THROUGH the session
  // rather than given an effect of their own, so neither can claim one the
  // real pair does not have, and a spy on `end`/`start` sees the pair.
  const cycle = () => {
    session.end();
    session.start();
  };
  const session: Omit<TestSession, typeof browserSessionBrand> = {
    getSnapshot: () => snapshot,
    subscribe(callback) {
      subscribers.add(callback);
      return () => {
        subscribers.delete(callback);
      };
    },
    identity,
    userTurn: {
      start: record("userTurn.start"),
      commit: record("userTurn.commit"),
      clear: record("userTurn.clear"),
    },
    connect: record("connect"),
    cancel: record("cancel"),
    sendText: record("sendText"),
    sendToolResult: record("sendToolResult"),
    setMicMuted: record("setMicMuted", (muted: boolean) => set({ micMuted: muted })),
    resetState: record("resetState"),
    reset: record("reset"),
    disconnect: record("disconnect"),
    start: record("start", () => set({ started: true, running: true })),
    toggle: record("toggle", () => set({ running: !snapshot.running })),
    end: record("end", () => set({ started: false, running: false, recording: false })),
    restart: record("restart", cycle),
    resume: record("resume", cycle),
    update(patch) {
      set({ contentVersion: snapshot.contentVersion + 1, ...patch });
    },
    calls,
    wrapper: ({ children }) =>
      createElement(SessionProvider, { value: session as TestSession }, children),
    [Symbol.dispose]() {
      /* nothing to release */
    },
  };
  // The seal is this package's to grant: built without it, cast once here.
  return session as TestSession;
}

/**
 * The geolocation permission a {@link GeolocationStub} reports: a browser's
 * `PermissionState`, or `"unsupported"` for a browser with no Permissions API
 * (older Safari), where `navigator.permissions` is `undefined`.
 *
 * @public
 */
export type StubPermission = PermissionState | "unsupported";

/**
 * Options for {@link stubGeolocation}.
 *
 * @input
 * @public
 */
export type StubGeolocationOptions = {
  /**
   * Whether `navigator.geolocation` exists. With `false` it reads
   * `undefined`, as in an insecure context. Defaults to `true`.
   */
  geolocation?: boolean | undefined;
};

/**
 * One `getCurrentPosition` call a {@link GeolocationStub} is holding. The
 * spec answers it when it is ready. Only the first answer counts, as in a
 * browser.
 *
 * @sealed
 * @public
 */
export type GeolocationAnswer = {
  /**
   * Call the success callback with a position at `latitude`,`longitude`
   * (`accuracy` in metres, default 10). Answering this way while the
   * permission is `"prompt"` grants it, as accepting the browser's prompt
   * would.
   */
  readonly ok: (latitude: number, longitude: number, accuracy?: number) => void;
  /**
   * Call the error callback with a `GeolocationPositionError` of `code`:
   * `1` permission denied, `2` position unavailable (the default), `3`
   * timeout. `1` while the permission is `"prompt"` denies it, as declining
   * the browser's prompt would.
   */
  readonly fail: (code?: 1 | 2 | 3) => void;
};

/**
 * What {@link stubGeolocation} returns.
 *
 * @sealed
 * @public
 */
export type GeolocationStub = {
  /** The `options` of every `getCurrentPosition` call, oldest first. */
  readonly asks: readonly PositionOptions[];
  /** One answer per call, in the order of `asks`, answered ones included. */
  readonly pending: readonly GeolocationAnswer[];
  /**
   * The permission `navigator.permissions.query({ name: "geolocation" })`
   * reports. Assign to it to change it, as a person would in site settings.
   */
  permission: StubPermission;
  /**
   * Put back exactly what `navigator` had before. Safe to call more than
   * once. It is also the stub's `Symbol.dispose`, so
   * `using geo = stubGeolocation(…)` restores it too.
   */
  readonly restore: () => void;
  readonly [Symbol.dispose]: () => void;
};

const PERMISSION_DENIED = 1;
const POSITION_UNAVAILABLE = 2;
const POSITION_ERROR_CODES = { PERMISSION_DENIED, POSITION_UNAVAILABLE, TIMEOUT: 3 } as const;

/**
 * Replace `navigator.geolocation` and `navigator.permissions` with fakes that
 * answer on cue, for a page that reads `browserLocation()`.
 *
 * Only those two members change. The rest of `navigator` stays the same
 * object, including `userAgent` (react-dom reads it) and `language`. Each
 * `getCurrentPosition` call is recorded in `asks` and held in `pending` until
 * the spec answers it: nothing answers by itself, whatever the permission.
 * `permissions.query` reports `permission` for `"geolocation"`. It passes any
 * other name to the `navigator.permissions` it replaced, and rejects if there
 * was none. Call `restore()` when the spec is done.
 *
 * @example
 * ```ts
 * import { browserLocation } from "@alexkroman1/aai-ui";
 * import { stubGeolocation } from "@alexkroman1/aai-ui/testing";
 *
 * const geo = stubGeolocation("granted");
 * const here = browserLocation();
 * const done = here.refresh();
 * // Once the page has asked, geo.asks has one entry.
 * await Promise.resolve();
 * geo.pending[0]?.ok(48.8566, 2.3522);
 * await done;
 * here.current(); // "48.8566,2.3522"
 * geo.permission = "denied"; // as if revoked in site settings
 * geo.restore();
 * ```
 *
 * @param permission - The geolocation permission to report at first.
 * @param options - Whether `navigator.geolocation` exists at all.
 * @returns The stub: `asks`, `pending`, a settable `permission`, and `restore`.
 *
 * @public
 */
export function stubGeolocation(
  permission: StubPermission,
  options: StubGeolocationOptions = {},
): GeolocationStub {
  const asks: PositionOptions[] = [];
  const pending: GeolocationAnswer[] = [];

  // Node before 21 has no `navigator`, so the stub provides one for its
  // lifetime and removes it on restore.
  const createdNavigator = globalThis.navigator === undefined;
  if (createdNavigator) {
    Object.defineProperty(globalThis, "navigator", {
      value: {},
      configurable: true,
      writable: true,
    });
  }
  const target: Navigator = globalThis.navigator;
  const replaced = target.permissions as Permissions | undefined;
  const saved = {
    geolocation: Object.getOwnPropertyDescriptor(target, "geolocation"),
    permissions: Object.getOwnPropertyDescriptor(target, "permissions"),
  };

  const geolocation = {
    getCurrentPosition(
      success: PositionCallback,
      error?: PositionErrorCallback | null,
      positionOptions?: PositionOptions,
    ): void {
      asks.push(positionOptions ?? {});
      let answered = false;
      const once = (answer: () => void) => {
        if (answered) return;
        answered = true;
        answer();
      };
      pending.push({
        ok: (latitude, longitude, accuracy = 10) =>
          once(() => {
            if (stub.permission === "prompt") stub.permission = "granted";
            success({
              coords: {
                latitude,
                longitude,
                accuracy,
                altitude: null,
                altitudeAccuracy: null,
                heading: null,
                speed: null,
              },
              timestamp: Date.now(),
            } as GeolocationPosition);
          }),
        fail: (code = POSITION_UNAVAILABLE) =>
          once(() => {
            if (code === PERMISSION_DENIED && stub.permission === "prompt") {
              stub.permission = "denied";
            }
            error?.({ ...POSITION_ERROR_CODES, code, message: "" } as GeolocationPositionError);
          }),
      });
    },
    watchPosition(): number {
      throw new Error("stubGeolocation: watchPosition is not stubbed");
    },
    clearWatch(): void {
      /* nothing is ever watched */
    },
  };

  const permissions = {
    query(descriptor: PermissionDescriptor): Promise<PermissionStatus> {
      if (descriptor.name !== "geolocation") {
        return replaced
          ? replaced.query(descriptor)
          : Promise.reject(new TypeError(`no permission named "${descriptor.name}"`));
      }
      return Promise.resolve({ name: "geolocation", state: stub.permission } as PermissionStatus);
    },
  };

  Object.defineProperty(target, "geolocation", {
    configurable: true,
    get: () => (options.geolocation === false ? undefined : geolocation),
  });
  Object.defineProperty(target, "permissions", {
    configurable: true,
    get: () => (stub.permission === "unsupported" ? undefined : permissions),
  });

  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    for (const key of ["geolocation", "permissions"] as const) {
      const descriptor = saved[key];
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    }
    if (createdNavigator) Reflect.deleteProperty(globalThis, "navigator");
  };

  const stub: GeolocationStub = { asks, pending, permission, restore, [Symbol.dispose]: restore };
  return stub;
}

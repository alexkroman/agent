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
 * Framework-agnostic: it imports neither `vitest` nor Testing Library.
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

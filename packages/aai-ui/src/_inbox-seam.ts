// Copyright 2026 the AAI authors. MIT license.
/**
 * Where `useInbox()` finds an inbox other than a real socket: a seam keyed by
 * the SESSION it reads, so it reaches the hook however the session was
 * provided (`session.wrapper`, or a hand-written `<SessionProvider>`).
 *
 * Only `createTestSession()` registers one (`testing.ts`); every real session
 * has none, and `useInbox()` then calls `createInbox()`. A `WeakMap` rather
 * than a member of `BrowserSession`, so the seam is on no public type and
 * dies with its session.
 *
 * @module
 */

import type { CreateInboxOptions, Inbox } from "./inbox.ts";
import type { BrowserSession } from "./session/index.ts";
import type { UseInboxOptions } from "./use-inbox.ts";

/** What a session's seam supplies to the `useInbox()` mounted over it. */
export type InboxSeam = {
  /** Stands in for `createInbox`: called with exactly what it would be. */
  create(options: CreateInboxOptions): Inbox;
  /** Told the hook's options after every render that commits. */
  observe(options: UseInboxOptions): void;
};

const seams = new WeakMap<BrowserSession, InboxSeam>();

/** Have `useInbox()` over `session` use `seam` instead of a real socket. */
export function registerInboxSeam(session: BrowserSession, seam: InboxSeam): void {
  seams.set(session, seam);
}

/** The seam registered for `session`, if any. */
export function inboxSeamFor(session: BrowserSession): InboxSeam | undefined {
  return seams.get(session);
}

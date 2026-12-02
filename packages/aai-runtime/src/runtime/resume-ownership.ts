// Copyright 2026 the AAI authors. MIT license.
/**
 * Who may RESUME a session: only the client it is bound to.
 *
 * `?sessionId=<id>` on `WS /websocket` resumes a session — its own log is
 * replayed into the new connection and whatever still holds the id is evicted
 * (`../session/attach.ts`). The id is all the URL has to say, so a connection
 * naming `?client=B` with A's session id used to be handed A's whole
 * conversation, evict A's live socket, and (through a re-bind) move the session
 * into B's client history. A server that signs users in and forces `?client=`
 * per user was still open to it through `?sessionId=`; aai-ui keeps the id in
 * `sessionStorage`, so on a shared browser the next user to sign in resumed the
 * previous user's conversation.
 *
 * So before a resume is attached, the session's bound client
 * (`session-state/clients.ts` — the FIRST client to bind it owns it) is compared
 * with the connecting one ({@link mayResumeSession}). On a mismatch the
 * connection gets a NEW session: a fresh id, nothing replayed, a greeting, and
 * the original session and its live connection untouched. Not a refusal: a
 * fatal close would stop aai-ui's reconnect loop and strand the page, where a
 * fresh session is both safe and usable.
 *
 * It runs BEFORE the handshake, in `createServerForRuntime`, for the reason the
 * session gate does (`../server/session-auth.ts`): the check is a database read,
 * and a frame that arrived while it was in flight would reach no listener. The
 * session id is claimed synchronously once the socket is wired, so there is no
 * later point at which a resume can still be turned into a new session.
 *
 * A `WeakMap` keyed by the handle, like `connect.ts`'s: the check needs the
 * runtime's session-state backend, which no public type carries. A runtime this
 * module never saw (one not built by `createRuntime`) resumes unchecked, as
 * before — the platform's sandbox facade, whose guest runtime keeps no client log.
 */

import { type ClientHistoryDeps, mayResumeSession } from "../session/index.ts";
import type { SessionStartOptions } from "./types.ts";

const checks = new WeakMap<object, Pick<ClientHistoryDeps, "backend" | "logger">>();

/** Record what {@link resolveResume} checks for `runtime`. Called once, by `createRuntime`. */
export function registerResumeOwnership(
  runtime: object,
  deps: Pick<ClientHistoryDeps, "backend" | "logger">,
): void {
  checks.set(runtime, deps);
}

/**
 * `options` as they may be started on `runtime`: unchanged unless they resume a
 * session bound to another client, in which case they start a new one instead
 * (no `resumeFrom`, and the greeting a new session gets). Never rejects.
 *
 * @internal
 */
export async function resolveResume<
  T extends Pick<SessionStartOptions, "resumeFrom" | "clientId" | "skipGreeting">,
>(runtime: object, options: T): Promise<T> {
  const { resumeFrom, clientId } = options;
  const deps = checks.get(runtime);
  if (resumeFrom === undefined || deps === undefined) return options;
  if (await mayResumeSession(deps, resumeFrom, clientId)) return options;
  deps.logger?.warn?.("Resume of a session bound to another client; starting a new session", {
    sid: resumeFrom.slice(0, 8),
  });
  const { resumeFrom: _dropped, ...rest } = options;
  return { ...rest, skipGreeting: false } as T;
}

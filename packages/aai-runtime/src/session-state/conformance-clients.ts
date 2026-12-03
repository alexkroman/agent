// Copyright 2026 the AAI authors. MIT license.
/**
 * The CLIENT half of the session-state contract — the cases every backend that
 * keeps a client log (`clients.ts`) must answer the same way.
 *
 * Its own file for the reason the slot and event halves are: one concern per
 * case list, and `conformance.ts` composes them. Run only on an arm that
 * declares `clientLog`, because the platform backend deliberately has none.
 *
 * The case worth reading first is the second: a bound session's EVENTS survive
 * `discard` while its slots do not. That is the one place this half changes the
 * other two — `conformance-events.ts` asserts that discard reclaims both, and
 * that stays true of every session nobody bound.
 */

import { sleep } from "@alexkroman1/aai/internal";
import { describe, expect, test } from "vitest";
import { json, type SessionStateArm } from "./conformance-slots.ts";

/** One event at an index, as the log records it. */
const at = (index: number) => ({ index, json: json({ type: "x", index }) });

/** A client id no other case (or run) shares — the backend is one per arm. */
const clientOf = (arm: SessionStateArm) => `client-${arm.uid()}`;

/** The clock both backends compare `since` against has millisecond grain. */
const tick = () => sleep(5);

/**
 * Register the client cases for one arm.
 *
 * @internal
 */
export function sessionStateClientConformance(arm: SessionStateArm): void {
  describe(`session-state conformance (clients): ${arm.label}`, () => {
    test("a bound session is listed under its client, and nobody else's", async () => {
      const backend = arm.backend();
      const mine = clientOf(arm);
      const theirs = clientOf(arm);
      const sessionId = arm.uid();
      await backend.bindClient?.(sessionId, mine);

      const listed = await backend.clientSessions?.(mine, { limit: 10 });
      expect(listed?.map((s) => s.sessionId)).toEqual([sessionId]);
      expect(await backend.clientSessions?.(theirs, { limit: 10 })).toEqual([]);
    });

    test("rewriteEvents edits stored events in place and never inserts one", async () => {
      const backend = arm.backend();
      const sessionId = arm.uid();
      await backend.bindClient?.(sessionId, clientOf(arm));
      await backend.appendEvents(sessionId, [at(0), at(2)]);

      await backend.rewriteEvents?.(sessionId, [
        { index: 2, json: json({ type: "x", index: 2, erased: true }) },
        { index: 1, json: json({ type: "x", index: 1 }) },
      ]);

      const stored = await backend.readEvents(sessionId, 0, 10);
      expect(stored.map((e) => e.index)).toEqual([0, 2]);
      expect(JSON.parse(stored[1]?.json ?? "null")).toEqual({ type: "x", index: 2, erased: true });
      expect(await backend.countEvents(sessionId)).toBe(3);
    });

    test("discard keeps a bound session's EVENTS and reclaims its slots", async () => {
      const backend = arm.backend();
      const sessionId = arm.uid();
      await backend.bindClient?.(sessionId, clientOf(arm));
      await backend.commit(sessionId, new Map([["cart", json({ n: 1 })]]));
      await backend.appendEvents(sessionId, [at(0), at(1)]);

      await backend.discard(sessionId);

      expect((await backend.load(sessionId)).size).toBe(0);
      expect((await backend.readEvents(sessionId, 0, 10)).map((e) => e.index)).toEqual([0, 1]);
    });

    test("newest first, capped by `limit`", async () => {
      const backend = arm.backend();
      const client = clientOf(arm);
      const first = arm.uid();
      const second = arm.uid();
      await backend.bindClient?.(first, client);
      await tick();
      await backend.bindClient?.(second, client);

      const all = await backend.clientSessions?.(client, { limit: 10 });
      expect(all?.map((s) => s.sessionId)).toEqual([second, first]);
      const one = await backend.clientSessions?.(client, { limit: 1 });
      expect(one?.map((s) => s.sessionId)).toEqual([second]);
    });

    test("a re-bind by the same client keeps `startedAt`", async () => {
      const backend = arm.backend();
      const client = clientOf(arm);
      const sessionId = arm.uid();
      await backend.bindClient?.(sessionId, client);
      const [original] = (await backend.clientSessions?.(client, { limit: 1 })) ?? [];
      await tick();
      await backend.bindClient?.(sessionId, client);

      const [again] = (await backend.clientSessions?.(client, { limit: 10 })) ?? [];
      expect(again?.startedAt).toBe(original?.startedAt);
    });

    test("a bind by ANOTHER client changes nothing: the session stays with its first client", async () => {
      // The first client to bind a session owns it. A bind that moved it is what
      // let a resume of someone else's session id carry their transcript into
      // the resumer's client history (`runtime/resume-ownership.ts`).
      const backend = arm.backend();
      const owner = clientOf(arm);
      const other = clientOf(arm);
      const sessionId = arm.uid();
      await backend.bindClient?.(sessionId, owner);
      const before = await backend.clientSessions?.(owner, { limit: 10 });
      await tick();
      await backend.bindClient?.(sessionId, other);

      expect(await backend.sessionClient?.(sessionId)).toBe(owner);
      expect(await backend.clientSessions?.(owner, { limit: 10 })).toEqual(before);
      expect(await backend.clientSessions?.(other, { limit: 10 })).toEqual([]);
    });

    test("`sessionClient` answers the bound client, and nothing for an unbound session", async () => {
      const backend = arm.backend();
      const client = clientOf(arm);
      const bound = arm.uid();
      await backend.bindClient?.(bound, client);

      expect(await backend.sessionClient?.(bound)).toBe(client);
      expect(await backend.sessionClient?.(arm.uid())).toBeUndefined();
    });

    test("`since` filters on the last APPEND, not the bind", async () => {
      const backend = arm.backend();
      const client = clientOf(arm);
      const quiet = arm.uid();
      const active = arm.uid();
      await backend.bindClient?.(quiet, client);
      await backend.bindClient?.(active, client);
      await tick();
      const cutoff = Date.now();
      await tick();
      await backend.appendEvents(active, [at(0)]);

      const since = await backend.clientSessions?.(client, { since: cutoff, limit: 10 });
      expect(since?.map((s) => s.sessionId)).toEqual([active]);
    });

    test("a SETTLED session's `since` covers its last append, however soon after the first", async () => {
      // The Postgres backend throttles the touch (`client-touch.ts`), so the
      // second append here is skipped while live; `settle` is the stop that
      // must write it. A backend without `settle` must be exact already.
      const backend = arm.backend();
      const client = clientOf(arm);
      const sessionId = arm.uid();
      await backend.bindClient?.(sessionId, client);
      await backend.appendEvents(sessionId, [at(0)]);
      await tick();
      const cutoff = Date.now();
      await tick();
      await backend.appendEvents(sessionId, [at(1)]);
      await backend.settle?.(sessionId);

      const since = await backend.clientSessions?.(client, { since: cutoff, limit: 10 });
      expect(since?.map((s) => s.sessionId)).toEqual([sessionId]);
    });
  });
}

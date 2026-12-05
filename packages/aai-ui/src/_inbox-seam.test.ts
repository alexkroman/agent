// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { type InboxSeam, inboxSeamFor, registerInboxSeam } from "./_inbox-seam.ts";
import type { BrowserSession } from "./session/index.ts";

describe("inbox seam", () => {
  test("answers the seam registered for a session, and none for another", () => {
    const session = {} as BrowserSession;
    const other = {} as BrowserSession;
    const seam: InboxSeam = {
      create: () => {
        throw new Error("unused");
      },
      observe: () => undefined,
    };
    expect(inboxSeamFor(session)).toBeUndefined();
    registerInboxSeam(session, seam);
    expect(inboxSeamFor(session)).toBe(seam);
    expect(inboxSeamFor(other)).toBeUndefined();
  });
});

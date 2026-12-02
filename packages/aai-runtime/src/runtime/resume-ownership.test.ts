// Copyright 2026 the AAI authors. MIT license.

import { describe, expect, test } from "vitest";
import { makeLogger } from "../_logger-test-utils.ts";
import { createMemoryStateBackend } from "../session-state/store.ts";
import { registerResumeOwnership, resolveResume } from "./resume-ownership.ts";

/** A runtime handle with a fresh memory backend, `sessionId` bound to `owner`. */
async function runtimeWith(sessionId: string, owner: string) {
  const runtime = {};
  const backend = createMemoryStateBackend();
  await backend.bindClient?.(sessionId, owner);
  const logger = makeLogger();
  registerResumeOwnership(runtime, { backend, logger });
  return { runtime, logger };
}

describe("resolveResume", () => {
  test("the owner's resume is passed through untouched", async () => {
    const { runtime } = await runtimeWith("s1", "alice");
    const options = { resumeFrom: "s1", clientId: "alice", skipGreeting: true };
    expect(await resolveResume(runtime, options)).toBe(options);
  });

  test("another client's resume becomes a NEW, greeted session, and says so", async () => {
    const { runtime, logger } = await runtimeWith("s1", "alice");
    const resolved = await resolveResume(runtime, {
      resumeFrom: "s1",
      clientId: "bob",
      skipGreeting: true,
      clientLocation: "Paris",
    });
    expect(resolved).toEqual({ clientId: "bob", skipGreeting: false, clientLocation: "Paris" });
    expect(logger.warn).toHaveBeenCalledWith(
      "Resume of a session bound to another client; starting a new session",
      { sid: "s1" },
    );
  });

  test("a resume of an unbound id, and a runtime it never saw, pass through", async () => {
    const { runtime } = await runtimeWith("s1", "alice");
    const unbound = { resumeFrom: "s2", clientId: "bob", skipGreeting: true };
    expect(await resolveResume(runtime, unbound)).toBe(unbound);
    const foreign = { resumeFrom: "s1", clientId: "bob", skipGreeting: true };
    expect(await resolveResume({}, foreign)).toBe(foreign);
  });
});

// Copyright 2026 the AAI authors. MIT license.
/**
 * `resolveWorkflowKey`: the resolver's answer when it gives one, the session id
 * when it does not, and the resolver handed only what its type promises.
 */

import { describe, expect, test, vi } from "vitest";
import { resolveWorkflowKey } from "./workflow-key.ts";

const ctx = { sessionId: "sess-1", env: { TENANT: "acme" } };

describe("resolveWorkflowKey", () => {
  test("no resolver is the session id", () => {
    expect(resolveWorkflowKey(undefined, ctx)).toBe("sess-1");
  });

  test("a resolver's non-empty answer is the key", () => {
    expect(resolveWorkflowKey((c) => c.env.TENANT, ctx)).toBe("acme");
  });

  test("undefined and the empty string fall back to the session id", () => {
    expect(resolveWorkflowKey(() => undefined, ctx)).toBe("sess-1");
    expect(resolveWorkflowKey(() => "", ctx)).toBe("sess-1");
  });

  test("the resolver sees the session id and env, and nothing else of a wider context", () => {
    const resolver = vi.fn(() => "k");
    resolveWorkflowKey(resolver, { ...ctx, extra: true } as typeof ctx);
    expect(resolver).toHaveBeenCalledWith({ sessionId: "sess-1", env: { TENANT: "acme" } });
  });

  test("a throw is not swallowed", () => {
    expect(() =>
      resolveWorkflowKey(() => {
        throw new Error("lookup down");
      }, ctx),
    ).toThrow("lookup down");
  });
});

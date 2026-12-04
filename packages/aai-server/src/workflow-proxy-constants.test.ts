// Copyright 2026 the AAI authors. MIT license.

import { describe, expect, test } from "vitest";
import { parseServerTuning } from "./server-env.ts";
import { GUEST_PROXY_TOKEN_HEADER } from "./workflow-proxy-constants.ts";

describe("workflow proxy constants", () => {
  test("the proxy header is the literal the guest verifies", () => {
    // Duplicated across the boundary by design (aai-guest's workflow-gate.ts);
    // a drift 401s every workflow request.
    expect(GUEST_PROXY_TOKEN_HEADER).toBe("x-aai-guest-token");
  });

  test("defaults: 30s head deadline, 120s transfer deadline", () => {
    const tuning = parseServerTuning({});
    expect(tuning.WORKFLOW_PROXY_TIMEOUT_MS).toBe(30_000);
    expect(tuning.WORKFLOW_PROXY_TRANSFER_TIMEOUT_MS).toBe(120_000);
    expect(tuning.WORKFLOW_PROXY_TRANSFER_TIMEOUT_MS).toBeGreaterThan(
      tuning.WORKFLOW_PROXY_TIMEOUT_MS,
    );
  });

  test("each honours its own override, and ignores a malformed one", () => {
    const tuning = parseServerTuning({
      WORKFLOW_PROXY_TIMEOUT_MS: "5000",
      WORKFLOW_PROXY_TRANSFER_TIMEOUT_MS: "two minutes",
    });
    expect(tuning.WORKFLOW_PROXY_TIMEOUT_MS).toBe(5000);
    expect(tuning.WORKFLOW_PROXY_TRANSFER_TIMEOUT_MS).toBe(120_000);
  });
});

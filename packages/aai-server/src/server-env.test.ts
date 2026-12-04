// Copyright 2026 the AAI authors. MIT license.

import { describe, expect, test } from "vitest";
import { PLATFORM_TIER_ENV } from "./_boot.ts";
import {
  BROKER_READY_TIMEOUT_MS,
  DEPLOY_BODY_CONCURRENCY,
  DEPLOY_BODY_WAIT_MS,
  SANDBOX_RETIRE_DRAIN_MS,
  SANDBOX_TEARDOWN_READY_MS,
  SHUTDOWN_TEARDOWN_TIMEOUT_MS,
} from "./constants.ts";
import {
  parseServerTuning,
  renderEnvExample,
  SERVER_ENV_VARS,
  SERVER_TUNING,
} from "./server-env.ts";
import { QUEUE_DUE_SOON_MS } from "./workflow-queue-store.ts";
import { WORKFLOW_QUEUE_INTERVAL_MS } from "./workflow-queue-sweep.ts";

describe("parseServerTuning", () => {
  test("an empty env yields every default", () => {
    expect(parseServerTuning({})).toEqual({
      DEPLOY_BODY_CONCURRENCY: 2,
      DEPLOY_BODY_WAIT_MS: 15_000,
      DEPLOY_BLOB_CONCURRENCY: 12,
      SANDBOX_RETIRE_DRAIN_MS: 600_000,
      BROKER_READY_TIMEOUT_MS: 20_000,
      SANDBOX_TEARDOWN_READY_MS: 5000,
      SHUTDOWN_TEARDOWN_TIMEOUT_MS: 20_000,
      WORKFLOW_QUEUE_INTERVAL_MS: 1000,
      WORKFLOW_QUEUE_MAX_PER_TICK: 32,
      WORKFLOW_QUEUE_DELIVER_CONCURRENCY: 8,
      WORKFLOW_PROXY_TIMEOUT_MS: 30_000,
      WORKFLOW_PROXY_TRANSFER_TIMEOUT_MS: 120_000,
      TRUSTED_PROXY_HOPS: 1,
    });
  });

  test("a millisecond knob honours 0 and ignores a malformed value", () => {
    const tuning = parseServerTuning({
      SANDBOX_RETIRE_DRAIN_MS: "0",
      BROKER_READY_TIMEOUT_MS: "10m",
      DEPLOY_BODY_WAIT_MS: " ",
    });
    expect(tuning.SANDBOX_RETIRE_DRAIN_MS).toBe(0);
    expect(tuning.BROKER_READY_TIMEOUT_MS).toBe(20_000);
    expect(tuning.DEPLOY_BODY_WAIT_MS).toBe(15_000);
  });

  test("a count knob takes positive integers only", () => {
    const tuning = parseServerTuning({
      DEPLOY_BODY_CONCURRENCY: "4",
      DEPLOY_BLOB_CONCURRENCY: "0",
      WORKFLOW_QUEUE_MAX_PER_TICK: "1.5",
    });
    expect(tuning.DEPLOY_BODY_CONCURRENCY).toBe(4);
    expect(tuning.DEPLOY_BLOB_CONCURRENCY).toBe(12);
    expect(tuning.WORKFLOW_QUEUE_MAX_PER_TICK).toBe(32);
  });

  test("ignores variables it does not own", () => {
    expect(parseServerTuning({ PORT: "1", UNRELATED: "x" })).toEqual(parseServerTuning({}));
  });
});

describe("SERVER_TUNING", () => {
  test("the module constants are its fields, not second reads of process.env", () => {
    expect({
      DEPLOY_BODY_CONCURRENCY,
      DEPLOY_BODY_WAIT_MS,
      SANDBOX_RETIRE_DRAIN_MS,
      BROKER_READY_TIMEOUT_MS,
      SANDBOX_TEARDOWN_READY_MS,
      SHUTDOWN_TEARDOWN_TIMEOUT_MS,
      WORKFLOW_QUEUE_INTERVAL_MS,
    }).toEqual({
      DEPLOY_BODY_CONCURRENCY: SERVER_TUNING.DEPLOY_BODY_CONCURRENCY,
      DEPLOY_BODY_WAIT_MS: SERVER_TUNING.DEPLOY_BODY_WAIT_MS,
      SANDBOX_RETIRE_DRAIN_MS: SERVER_TUNING.SANDBOX_RETIRE_DRAIN_MS,
      BROKER_READY_TIMEOUT_MS: SERVER_TUNING.BROKER_READY_TIMEOUT_MS,
      SANDBOX_TEARDOWN_READY_MS: SERVER_TUNING.SANDBOX_TEARDOWN_READY_MS,
      SHUTDOWN_TEARDOWN_TIMEOUT_MS: SERVER_TUNING.SHUTDOWN_TEARDOWN_TIMEOUT_MS,
      WORKFLOW_QUEUE_INTERVAL_MS: SERVER_TUNING.WORKFLOW_QUEUE_INTERVAL_MS,
    });
    expect(QUEUE_DUE_SOON_MS).toBe(SERVER_TUNING.WORKFLOW_QUEUE_INTERVAL_MS);
  });
});

describe("SERVER_ENV_VARS", () => {
  test("names each variable once", () => {
    const names = SERVER_ENV_VARS.map((v) => v.name);
    expect(new Set(names).size).toBe(names.length);
  });

  test("lists every tuning knob, with its default as the example", () => {
    const defaults = parseServerTuning({});
    for (const [name, value] of Object.entries(defaults)) {
      expect(SERVER_ENV_VARS.find((v) => v.name === name)?.example).toBe(String(value));
    }
  });

  test("documents what the platform tier requires", () => {
    const names = new Set(SERVER_ENV_VARS.map((v) => v.name));
    for (const name of ["SUPABASE_DB_URL", "SUPABASE_STORAGE_BUCKET", ...PLATFORM_TIER_ENV]) {
      expect(names.has(name)).toBe(true);
    }
  });
});

describe("renderEnvExample", () => {
  const rendered = renderEnvExample();

  test("every variable appears commented out, so copying the file changes nothing", () => {
    for (const v of SERVER_ENV_VARS) {
      expect(rendered).toContain(`\n#${v.name}=${v.example ?? ""}\n`);
    }
    expect(rendered.split("\n").filter((l) => l !== "" && !l.startsWith("#"))).toEqual([]);
  });

  test("no line is wider than 78 columns", () => {
    expect(rendered.split("\n").filter((l) => l.length > 78)).toEqual([]);
  });
});

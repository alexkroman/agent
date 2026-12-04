// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { missingEnvMessage } from "./_missing-env.ts";
import { MissingEnvError } from "./missing-env-error.ts";
import { fatalOnMissingEnv, requireEnv } from "./require-env.ts";
import { createToolContext } from "./testing.ts";
import { isToolFailure } from "./utils.ts";

describe("requireEnv", () => {
  test("answers the value when it is set", () => {
    expect(requireEnv({ env: { NOTES_API_KEY: "k_1" } }, "NOTES_API_KEY")).toBe("k_1");
  });

  test("throws by NAME when the variable is absent", () => {
    expect(() => requireEnv({ env: {} }, "NOTES_API_KEY")).toThrow(
      missingEnvMessage("NOTES_API_KEY"),
    );
  });

  test("throws a MissingEnvError carrying the variable's name", () => {
    expect(() => requireEnv({ env: {} }, "NOTES_API_KEY")).toThrow(MissingEnvError);
    expect(() => requireEnv({ env: {} }, "NOTES_API_KEY")).toThrow(
      expect.objectContaining({ name: "MissingEnvError", envName: "NOTES_API_KEY" }),
    );
  });

  test("treats an empty string as missing — a blank secret is not a credential", () => {
    expect(() => requireEnv({ env: { NOTES_API_KEY: "" } }, "NOTES_API_KEY")).toThrow(
      /Missing NOTES_API_KEY/,
    );
  });
});

describe("MissingEnvError", () => {
  test("is an Error whose message is the shared missing-env sentence", () => {
    const err = new MissingEnvError("NOTES_API_KEY");
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe(missingEnvMessage("NOTES_API_KEY"));
    expect(err.envName).toBe("NOTES_API_KEY");
  });
});

describe("fatalOnMissingEnv", () => {
  test("re-throws requireEnv's own throw, unchanged", () => {
    let thrown: unknown;
    try {
      requireEnv({ env: {} }, "NOTES_API_KEY");
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(MissingEnvError);
    expect(() => fatalOnMissingEnv(thrown, createToolContext())).toThrow(thrown as Error);
  });

  test("hands any other throw back to the model as a ToolFailure", () => {
    const result = fatalOnMissingEnv(new Error("upstream timed out"), createToolContext());
    expect(isToolFailure(result) && result.error).toBe("upstream timed out");
  });

  test("does not mistake a plain Error with the same message for a missing key", () => {
    const lookalike = new Error(missingEnvMessage("NOTES_API_KEY"));
    expect(isToolFailure(fatalOnMissingEnv(lookalike, createToolContext()))).toBe(true);
  });
});

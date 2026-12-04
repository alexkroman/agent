// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { missingEnvMessage } from "./_missing-env.ts";
import { MissingEnvError } from "./missing-env-error.ts";

describe("MissingEnvError", () => {
  test("is an Error whose message is the shared missing-env sentence", () => {
    const err = new MissingEnvError("NOTES_API_KEY");
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe(missingEnvMessage("NOTES_API_KEY"));
  });

  test("names itself and the variable, so a handler can tell it from any other throw", () => {
    const err = new MissingEnvError("ORDERS_API_KEY");
    expect(err.name).toBe("MissingEnvError");
    expect(err.envName).toBe("ORDERS_API_KEY");
    expect(err.message).toContain("ORDERS_API_KEY");
  });
});

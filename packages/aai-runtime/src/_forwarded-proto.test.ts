// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { forwardedProto } from "./_forwarded-proto.ts";

describe("forwardedProto", () => {
  test("reads the first entry, trimmed and lowercased", () => {
    expect(forwardedProto({ headers: { "x-forwarded-proto": " HTTPS , http" } })).toBe("https");
  });

  test("reads the first value of a repeated header", () => {
    expect(forwardedProto({ headers: { "x-forwarded-proto": ["http", "https"] } })).toBe("http");
  });

  test("absent or blank is undefined", () => {
    expect(forwardedProto({ headers: {} })).toBeUndefined();
    expect(forwardedProto({ headers: { "x-forwarded-proto": " " } })).toBeUndefined();
  });
});

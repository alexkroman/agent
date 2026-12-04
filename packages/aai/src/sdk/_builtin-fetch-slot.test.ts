// Copyright 2026 the AAI authors. MIT license.
import { afterEach, describe, expect, test } from "vitest";
import { publishBuiltinFetch, publishedBuiltinFetch } from "./_builtin-fetch-slot.ts";

describe("the builtin fetch slot", () => {
  afterEach(() => publishBuiltinFetch(undefined));

  test("is empty until a harness publishes, which is every production process", () => {
    expect(publishedBuiltinFetch()).toBeUndefined();
  });

  test("answers what was published, and undefined unpublishes it", () => {
    const fake: typeof globalThis.fetch = async () => new Response("ok");
    publishBuiltinFetch(fake);
    expect(publishedBuiltinFetch()).toBe(fake);
    publishBuiltinFetch(undefined);
    expect(publishedBuiltinFetch()).toBeUndefined();
  });
});

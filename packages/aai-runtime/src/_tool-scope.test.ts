// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { tick } from "./_timing-test-utils.ts";
import { currentToolName, runInToolScope } from "./_tool-scope.ts";

describe("tool scope", () => {
  test("names the tool inside its body and nothing outside", async () => {
    expect(currentToolName()).toBeUndefined();
    const seen = await runInToolScope("get_weather", async () => {
      await Promise.resolve();
      return currentToolName();
    });
    expect(seen).toBe("get_weather");
    expect(currentToolName()).toBeUndefined();
  });

  test("concurrent calls each see their own name", async () => {
    const names = await Promise.all(
      ["a", "b"].map((name) =>
        runInToolScope(name, async () => {
          await tick();
          return currentToolName();
        }),
      ),
    );
    expect(names).toEqual(["a", "b"]);
  });
});

// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";

import { createSeededRandom, pickOne, randomInt, shuffled } from "./random.ts";
import { scriptedRandom } from "./testing-random.ts";

describe("scriptedRandom", () => {
  test("randomInt lands each scripted outcome, at every edge of the range", () => {
    for (const of of [1, 2, 6, 10, 20, 100]) {
      for (let is = 0; is < of; is++) {
        expect(randomInt(of, scriptedRandom([{ of, is }]))).toBe(is);
      }
    }
  });

  test("pickOne picks the scripted index", () => {
    const items = ["north", "south", "east"] as const;
    expect(pickOne(items, scriptedRandom([{ of: 3, is: 2 }]))).toBe("east");
  });

  test("a float draw is returned as-is, and is not size-checked by randomInt", () => {
    const random = scriptedRandom([0.25, 0.75]);
    expect(random()).toBe(0.25);
    expect(randomInt(4, random)).toBe(3);
  });

  test("draws are consumed in order and `.remaining` counts down", () => {
    const random = scriptedRandom([
      { of: 6, is: 0 },
      { of: 6, is: 5 },
      { of: 10, is: 9 },
    ]);
    expect(random.remaining).toBe(3);
    expect(randomInt(6, random)).toBe(0);
    expect(randomInt(6, random)).toBe(5);
    expect(random.remaining).toBe(1);
    expect(randomInt(10, random)).toBe(9);
    expect(random.remaining).toBe(0);
  });

  test("throws when the script runs out, naming the draw count", () => {
    const random = scriptedRandom([{ of: 6, is: 0 }]);
    randomInt(6, random);
    expect(() => randomInt(6, random)).toThrow(/draw #2 .*only 1 draw\b/);
    expect(() => random()).toThrow(/draw #2/);
    expect(() => scriptedRandom([])()).toThrow(/draw #1 .*only 0 draws/);
  });

  test("throws AT the draw when randomInt's range differs from the scripted one", () => {
    const random = scriptedRandom([
      { of: 6, is: 0 },
      { of: 10, is: 9 },
    ]);
    expect(() => randomInt(10, random)).toThrow(/draw #1 .*one of 6.*randomInt\(10\)/);
    // Nothing was consumed by the refused draw.
    expect(random.remaining).toBe(2);
  });

  test.each([
    [{ of: 6, is: 6 }, /`is` must be a whole number in \[0, 6\)/],
    [{ of: 6, is: -1 }, /`is` must be/],
    [{ of: 6, is: 1.5 }, /`is` must be/],
    [{ of: 0, is: 0 }, /`of` must be a positive whole number/],
    [{ of: 2.5, is: 0 }, /`of` must be/],
    [1, /outside a RandomSource's \[0, 1\) range/],
    [-0.1, /outside/],
    [Number.NaN, /outside/],
  ])("refuses an out-of-range draw when made (%o)", (draw, message) => {
    expect(() => scriptedRandom([{ of: 6, is: 0 }, draw])).toThrow(message);
    expect(() => scriptedRandom([{ of: 6, is: 0 }, draw])).toThrow(/draw #2/);
  });

  test("copies the script, so mutating the input later changes nothing", () => {
    const draws = [{ of: 6, is: 3 }];
    const random = scriptedRandom(draws);
    draws.push({ of: 6, is: 4 });
    expect(randomInt(6, random)).toBe(3);
    expect(random.remaining).toBe(0);
  });

  test("a shuffle consumes one draw per swap, sized i + 1", () => {
    // Fisher-Yates over 3 items draws randomInt(3) then randomInt(2).
    const random = scriptedRandom([
      { of: 3, is: 0 },
      { of: 2, is: 0 },
    ]);
    expect(shuffled(["a", "b", "c"], random)).toEqual(["b", "c", "a"]);
    expect(random.remaining).toBe(0);
  });

  test("an ordinary source is untouched by the range hook", () => {
    const seeded = createSeededRandom(7);
    const again = createSeededRandom(7);
    expect(randomInt(6, seeded)).toBe(Math.floor(again() * 6));
  });
});

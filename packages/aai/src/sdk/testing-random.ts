// Copyright 2026 the AAI authors. MIT license.
/**
 * `scriptedRandom` — a {@link RandomSource} that yields chosen OUTCOMES, so a
 * spec states "the action dice land 1 and 1" instead of inverting
 * `randomInt`'s floor-and-multiply by hand.
 *
 * @module
 */

import { setBrand } from "./_boundary.ts";
import type { RandomSource } from "./random.ts";

/**
 * One scripted draw: a whole-number outcome of a `randomInt(of)` (or a
 * `pickOne` over `of` items) — `is` counts from `0`, so a d6 landing 1 is
 * `{ of: 6, is: 0 }` — or a plain float in `[0, 1)` for a draw the code
 * compares directly (`ctx.random() < chance`).
 *
 * @input
 * @public
 */
export type ScriptedDraw = number | { readonly of: number; readonly is: number };

/**
 * The source {@link scriptedRandom} returns: a {@link RandomSource} that also
 * reports how many scripted draws are left.
 *
 * @sealed
 * @public
 */
export type ScriptedRandom = RandomSource & {
  /** Scripted draws not yet consumed — `0` once the code drew every one. */
  readonly remaining: number;
};

function describeDraw(draw: ScriptedDraw): string {
  return typeof draw === "number" ? String(draw) : `{ of: ${draw.of}, is: ${draw.is} }`;
}

function checkDraw(draw: ScriptedDraw, index: number): void {
  const at = `scriptedRandom: draw #${index + 1} (${describeDraw(draw)})`;
  if (typeof draw === "number") {
    if (!(Number.isFinite(draw) && draw >= 0 && draw < 1))
      throw new RangeError(`${at} is outside a RandomSource's [0, 1) range.`);
    return;
  }
  if (!(Number.isInteger(draw.of) && draw.of > 0))
    throw new RangeError(`${at}: \`of\` must be a positive whole number.`);
  if (!(Number.isInteger(draw.is) && draw.is >= 0 && draw.is < draw.of))
    throw new RangeError(`${at}: \`is\` must be a whole number in [0, ${draw.of}).`);
}

/**
 * A {@link RandomSource} that yields the given outcomes, in order, and FAILS
 * rather than inventing one.
 *
 * Each `{ of, is }` draw produces the midpoint float `(is + 0.5) / of`, which
 * `randomInt(of)` floors back to `is` — the inversion stays in the SDK, beside
 * the floor it inverts. Three things throw, each naming the draw:
 *
 * - **the script running out** — a draw the spec did not script (the chaos
 *   check after the four dice) is a failure, not a quietly defaulted value;
 * - **an outcome out of range** for its `of`, or a float outside `[0, 1)`,
 *   checked when the source is made;
 * - **a `randomInt(n)` that consumes an `{ of }` draw with `n !== of`** — a
 *   reordered or resized draw fails AT the draw rather than producing a
 *   plausible wrong scene. A float draw, or a raw `random()` call, is not
 *   size-checked.
 *
 * `.remaining` is the count still unconsumed, so a spec can assert the code
 * drew exactly what was scripted (`expect(random.remaining).toBe(0)`).
 *
 * @example
 * ```ts
 * import { createToolContext, scriptedRandom } from "@alexkroman1/aai-runtime/testing";
 *
 * // Action dice 1, 1 (d6); challenge dice 10, 10 (d10); then a raw 0.99.
 * const random = scriptedRandom([
 *   { of: 6, is: 0 },
 *   { of: 6, is: 0 },
 *   { of: 10, is: 9 },
 *   { of: 10, is: 9 },
 *   0.99,
 * ]);
 * const ctx = createToolContext({ random });
 * ```
 *
 * @public
 */
export function scriptedRandom(draws: readonly ScriptedDraw[]): ScriptedRandom {
  const script = [...draws];
  script.forEach(checkDraw);
  let next = 0;

  const random = (): number => {
    const draw = script[next];
    if (draw === undefined)
      throw new Error(
        `scriptedRandom: draw #${next + 1} was requested, but the script has only ${script.length} draw${script.length === 1 ? "" : "s"}.`,
      );
    next++;
    return typeof draw === "number" ? draw : (draw.is + 0.5) / draw.of;
  };

  setBrand(random, "randomDrawRange", (maxExclusive: number): void => {
    const draw = script[next];
    if (draw === undefined || typeof draw === "number") return; // the draw itself reports a missing one
    if (draw.of !== maxExclusive)
      throw new Error(
        `scriptedRandom: draw #${next + 1} was scripted as one of ${draw.of} (${describeDraw(draw)}), but the code drew randomInt(${maxExclusive}).`,
      );
  });

  return Object.defineProperty(random, "remaining", {
    get: (): number => script.length - next,
    enumerable: true,
  }) as ScriptedRandom;
}

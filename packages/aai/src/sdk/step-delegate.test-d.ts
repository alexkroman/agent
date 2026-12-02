// Copyright 2026 the AAI authors. MIT license.
/**
 * `stepDelegate` is overloaded exactly as `ctx.delegate` (`DelegateFn`) is: a
 * subagent declared through `speaker({ schema })` answers with `object` typed as
 * the schema's output, and a plain `SpeakerDef` is not handed the field. Pinned
 * because the step side once took only the plain overload, and a workflow had
 * to cast the result and re-parse what the runner had already parsed.
 */

import { expectTypeOf, test } from "vitest";
import { z } from "zod";
import type { DelegateFn, DelegateResult, SpeakerDef, TypedDelegateResult } from "./speaker.ts";
import { speaker } from "./speaker.ts";
import { stepDelegate } from "./step-delegate.ts";

const Verdict = z.object({ met: z.boolean(), say: z.string() });

test("a schema'd speaker answers a TypedDelegateResult of the schema's output", () => {
  const checker = speaker({ name: "checker", systemPrompt: "Check it.", schema: Verdict });
  const result = stepDelegate(checker, { task: "x" });
  expectTypeOf(result).resolves.toEqualTypeOf<TypedDelegateResult<z.output<typeof Verdict>>>();
});

test("`object` is guaranteed only behind `accepted`", () => {
  type V = z.output<typeof Verdict>;
  type R = TypedDelegateResult<V>;
  // An ACCEPTED run parsed and passed: the value is there.
  expectTypeOf<Extract<R, { accepted: true }>["object"]>().toEqualTypeOf<V>();
  // An unaccepted run may have given up on the SHAPE, so the read is optional —
  // and it always carries the reason.
  expectTypeOf<Extract<R, { accepted: false }>["object"]>().toEqualTypeOf<V | undefined>();
  expectTypeOf<Extract<R, { accepted: false }>["complaint"]>().toEqualTypeOf<string>();
  // An unguarded read is NOT a `V` — the hole a plain `object: T` left.
  expectTypeOf<R["object"]>().toEqualTypeOf<V | undefined>();
});

test("a plain speaker answers with no `object`", () => {
  const plain = speaker({ name: "plain", systemPrompt: "Answer." });
  const result = stepDelegate(plain, { task: "x" });
  expectTypeOf(result).resolves.toEqualTypeOf<DelegateResult>();
  expectTypeOf(result).resolves.not.toHaveProperty("object");

  // A roster-style def typed as the wide `SpeakerDef` stays untyped too.
  const wide: SpeakerDef = plain;
  expectTypeOf(stepDelegate(wide, { task: "x" })).resolves.toEqualTypeOf<DelegateResult>();
});

test("stepDelegate is assignable to DelegateFn — the two sides cannot drift", () => {
  expectTypeOf(stepDelegate).toExtend<DelegateFn>();
});

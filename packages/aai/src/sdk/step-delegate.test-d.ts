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

test("a schema'd speaker answers with `object` typed as the schema's output", () => {
  const checker = speaker({ name: "checker", systemPrompt: "Check it.", schema: Verdict });
  const result = stepDelegate(checker, { task: "x" });
  expectTypeOf(result).resolves.toEqualTypeOf<TypedDelegateResult<z.output<typeof Verdict>>>();
  expectTypeOf(result).resolves.toHaveProperty("object").toEqualTypeOf<{
    met: boolean;
    say: string;
  }>();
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

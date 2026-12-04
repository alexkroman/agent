// Copyright 2026 the AAI authors. MIT license.
/**
 * The ROUTED form of `EvalCaseOptions.stubGenerate`: a scripted `ctx.generate`
 * that picks its reply by the call's SYSTEM PROMPT, the way the testing
 * package's `stubGenerate()` does.
 *
 * The positional form (`StubScript`) walks one cursor across every call, so a
 * tool that is really several model ROLES — a grader asked once per retrieved
 * document, fanned out concurrently, then a rewriter, an answerer, two more
 * graders — can only be scripted by predicting the exact call count and order.
 * A change to the retriever's `k` or to the knowledge base then shifts every
 * later reply onto the wrong node. Keyed by system prompt, each route answers
 * its own node whatever the count or order, and a unit spec's routes can be
 * reused verbatim in an eval case.
 *
 * The router IS the testing package's `stubGenerate`, so the two forms cannot
 * drift: same `{ reply }` / `{ routes }` shapes, same function routes receiving
 * a `StubGenerateCall`, same rejection naming an unrouted system prompt. What
 * this adds is the half the real `ctx.generate` does after the model answers:
 * a schema call's reply is CHECKED against the call's own schema (and parsed —
 * a `.default()` fills in), so a script that would not survive production fails
 * here too, re-attributed to the script by `_run-case.ts`'s `checkedGenerate`.
 *
 * @module
 */

import type { GenerateResult } from "@alexkroman1/aai";
import { type StubGenerateScript, stubGenerate } from "@alexkroman1/aai/testing";
import { checkGenerated, GenerateSchemaMismatchError, type HostGenerateFn } from "../generate.ts";
import type { StubScript } from "./stub-llm.ts";

/**
 * Is this `stubGenerate` the routed form? A positional script is a string or an
 * array; anything else is `{ reply }` or `{ routes }`, which `stubGenerate()`
 * itself validates.
 */
export function isRoutedGenerateScript(
  script: StubScript | StubGenerateScript,
): script is StubGenerateScript {
  return typeof script === "object" && !Array.isArray(script);
}

/** A routed script as the host `generate` seam. */
export function routedGenerate(script: StubGenerateScript): HostGenerateFn {
  const { generate } = stubGenerate(script);
  return async (options): Promise<GenerateResult> => {
    // The SDK fake is typed as the overloaded `GenerateFn`; the envelope it
    // resolves always carries both halves.
    const reply = (await generate(options)) as { text: string; object: unknown };
    if (options.schema === undefined) return { text: reply.text };
    // A route answering a bare STRING on a schema call means the JSON the model
    // would have returned — the same reading the positional form gives it.
    const raw = reply.object ?? parseJson(reply.text);
    const object = await checkGenerated(options.schema, raw);
    return { text: JSON.stringify(object), object };
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new GenerateSchemaMismatchError(
      `generate: the reply to a schema call is neither an \`{ object }\` nor JSON: ${JSON.stringify(
        text.length > 80 ? `${text.slice(0, 77)}…` : text,
      )}`,
      { cause },
    );
  }
}

// Copyright 2026 the AAI authors. MIT license.
/**
 * `MissingEnvError` — what `requireEnv` and `requireStepEnv` throw.
 *
 * Its own module, beside `_missing-env.ts` and importing nothing else, because
 * both a tool body (the root barrel) and a step body (`/step`) reach it, and
 * `/step`'s budget is that nothing it imports drags the tool graph in.
 */

import { missingEnvMessage } from "./_missing-env.ts";

/**
 * The throw of {@link requireEnv} and `requireStepEnv`: a variable the agent
 * env does not hold, named.
 *
 * A TYPE, not just a sentence, so that a handler can tell it from every other
 * throw. A missing credential is not transient — the call will fail the same
 * way until someone sets the key — so a tool's `onError` can re-throw exactly
 * this one as fatal and still hand everything else back to the model:
 *
 * ```ts
 * import { MissingEnvError, requireEnv, tool, toolFailure } from "@alexkroman1/aai";
 * import { z } from "zod";
 *
 * export default tool({
 *   description: "Look up an order",
 *   inputSchema: z.object({ id: z.string() }),
 *   execute: async ({ id }, ctx) => {
 *     const key = requireEnv(ctx, "ORDERS_API_KEY");
 *     return await fetch(`https://api.example.com/orders/${id}`, {
 *       headers: { authorization: `Bearer ${key}` },
 *     }).then((r) => r.json());
 *   },
 *   onError: (err) => {
 *     if (err instanceof MissingEnvError) throw err;
 *     return toolFailure("The orders service is unavailable right now.");
 *   },
 * });
 * ```
 *
 * {@link fatalOnMissingEnv} is that handler, ready-made. The `message` is the
 * same one the two functions always threw: it names the variable and both ways
 * to set it.
 *
 * `instanceof` holds within one copy of the SDK — a tool's `requireEnv` and its
 * `onError` are always the same copy, since both are bundled with the agent.
 *
 * @sealed
 * @public
 */
export class MissingEnvError extends Error {
  /** The variable that was unset or empty, e.g. `"ORDERS_API_KEY"`. */
  readonly envName: string;

  constructor(envName: string) {
    super(missingEnvMessage(envName));
    this.name = "MissingEnvError";
    this.envName = envName;
  }
}

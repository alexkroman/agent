// Copyright 2026 the AAI authors. MIT license.
/**
 * `requireEnv` — read a credential off `ctx.env`, failing by NAME.
 *
 * Its own module rather than a function in `tool-context.ts`, for two reasons
 * that agree. `tool-context.ts` declares the capability bag and nothing else,
 * and `guard-invariants` rule 24 counts what looks like a field on it — a
 * function whose parameter list mentions `env` reads as two more, which is the
 * rule doing its job on a file that had stopped being only a type. And the
 * one-thing-per-module split is what `tool-def.ts` beside it already does.
 */

import { MissingEnvError } from "./missing-env-error.ts";
import type { ToolErrorHandler } from "./tool-def.ts";
import { errorMessage, toolFailure } from "./utils.ts";

/**
 * Read a variable off {@link ToolContext.env}, failing by NAME when it is not set.
 *
 * The `ToolContext` twin of `requireStepEnv`, and there for the same reason: a
 * missing credential is not transient, so it should say which key and how to
 * set it rather than surface as a `TypeError` on the first property access —
 * which `aai-runtime/src/tools/executor.ts` serializes and hands to the MODEL, so what a caller
 * hears is the agent apologising for something no log line explains.
 *
 * It throws a {@link MissingEnvError}, so a tool's `onError` can tell this
 * throw from any other and make only it fatal — {@link fatalOnMissingEnv} does
 * exactly that.
 *
 * ```ts
 * import { requireEnv, tool } from "@alexkroman1/aai";
 * import { z } from "zod";
 *
 * export default tool({
 *   description: "Look up a note",
 *   inputSchema: z.object({ id: z.string() }),
 *   async execute({ id }, ctx) {
 *     const key = requireEnv(ctx, "NOTES_API_KEY");
 *     return await fetch(`https://notes.example.com/${id}`, {
 *       headers: { authorization: `Bearer ${key}` },
 *     }).then((r) => r.json());
 *   },
 * });
 * ```
 *
 * @public
 */
export function requireEnv(
  ctx: { env: Readonly<Partial<Record<string, string>>> },
  name: string,
): string {
  const value = ctx.env[name];
  if (!value) {
    throw new MissingEnvError(name);
  }
  return value;
}

/**
 * A ready-made `ToolDef.onError`: a {@link MissingEnvError} is FATAL, every
 * other throw goes back to the model as an ordinary failure.
 *
 * A missing credential cannot be fixed by asking the model to try again — it
 * would spend the reply's whole `maxSteps` budget on a variable that is still
 * unset on the next attempt — so it is re-thrown: the call rejects and the
 * runtime reports a `tool` session error that names the variable. Anything else
 * is answered with `toolFailure(errorMessage(err))`, which is what the runtime
 * would have handed the model with no handler at all.
 *
 * ```ts
 * import { fatalOnMissingEnv, requireEnv, tool } from "@alexkroman1/aai";
 * import { z } from "zod";
 *
 * export default tool({
 *   description: "Look up a note",
 *   inputSchema: z.object({ id: z.string() }),
 *   async execute({ id }, ctx) {
 *     const key = requireEnv(ctx, "NOTES_API_KEY");
 *     return await fetch(`https://notes.example.com/${id}`, {
 *       headers: { authorization: `Bearer ${key}` },
 *     }).then((r) => r.json());
 *   },
 *   onError: fatalOnMissingEnv,
 * });
 * ```
 *
 * @public
 */
export const fatalOnMissingEnv: ToolErrorHandler = (err) => {
  if (isMissingEnvError(err)) throw err;
  return toolFailure(errorMessage(err));
};

/**
 * `err` is a {@link MissingEnvError}, by class or by SHAPE — so one thrown by a
 * second copy of the SDK (a linked workspace, a duplicated install) is still
 * fatal here instead of going back to the model, which would retry the tool on
 * every step against a variable that is still unset.
 */
function isMissingEnvError(err: unknown): boolean {
  if (err instanceof MissingEnvError) return true;
  return (
    err instanceof Error &&
    err.name === "MissingEnvError" &&
    "envName" in err &&
    typeof err.envName === "string"
  );
}

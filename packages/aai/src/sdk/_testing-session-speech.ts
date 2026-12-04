// Copyright 2026 the AAI authors. MIT license.
/**
 * The recording `ctx.speech` behind {@link createToolContext}'s `ctx.said`.
 *
 * Its own module because `_testing-context.ts` is at the source-length cap, and
 * because it is the one recorder there that has two readers: a tool's spec, and
 * an `events` handler's spec, which passes a `createToolContext()` as the
 * handler's context (a `ToolContext` is a superset of `SessionEventContext`).
 */

import type { AnnounceOptions, SayOptions, SessionSpeech, SpeechHandle } from "./session-speech.ts";

/**
 * One `ctx.speech.say` a {@link createToolContext} context recorded.
 *
 * @sealed
 * @public
 */
export interface SaidLine {
  /** The text, exactly as passed. */
  readonly text: string;
  /** Whether it asked to cut the agent off first (`{ interrupt: true }`). */
  readonly interrupt: boolean;
  /** `false` when it asked not to be cut off by the caller (`{ interruptible: false }`). */
  readonly interruptible: boolean;
  /** `false` when it asked to stay out of history (`{ record: false }`). */
  readonly record: boolean;
}

/**
 * A {@link SessionSpeech} that records what was said — what
 * {@link createRecordingSpeech} returns.
 *
 * @sealed
 * @public
 */
export interface RecordingSpeech extends SessionSpeech {
  /** Every `say`, oldest first. */
  readonly said: SaidLine[];
  /** Every `announce` instruction, oldest first. */
  readonly announced: string[];
  /** How many times `interrupt()` was called. */
  readonly interrupts: number;
}

/**
 * A live session's `speech` handle for a spec: records every `say` into
 * `said` and counts `interrupt()`. Every line settles `"played"`, and every
 * announcement reports `"told"` to its `onOutcome`.
 *
 * The same recorder behind `createToolContext()`'s `ctx.said`, for the
 * contexts that take a `SessionSpeech` without being a tool's: a route's
 * `ctx.speech(sessionId)` (`createRouteContext({ speech })`) and an `events`
 * handler's `ctx.speech`. `SessionSpeech` has two methods and its `say`
 * answers a two-member handle, so an object literal standing in for one is
 * either incomplete (and cast) or a second copy of this.
 *
 * @example
 * ```ts
 * import { createRecordingSpeech, createRouteContext } from "@alexkroman1/aai/testing";
 *
 * const speech = createRecordingSpeech();
 * const ctx = createRouteContext({ speech: (id) => (id === "s-1" ? speech : undefined) });
 * ctx.speech("s-1")?.say("Your table is ready.");
 * speech.said.map((line) => line.text); // ["Your table is ready."]
 * ```
 *
 * @public
 */
export function createRecordingSpeech(): RecordingSpeech {
  const said: SaidLine[] = [];
  const announced: string[] = [];
  let interrupts = 0;
  return {
    // Every line settles `"played"`: there is no call to cut it, so a handler
    // awaiting `done` runs on to the end, as it would when a caller heard the
    // whole line.
    say(text: string, options?: SayOptions): SpeechHandle {
      said.push({
        text,
        interrupt: options?.interrupt === true,
        interruptible: options?.interruptible !== false,
        record: options?.record !== false,
      });
      return { done: Promise.resolve("played"), interrupt: () => undefined };
    },
    // Queued, as a live pipeline session would; a blank one is refused there too.
    // Reported `"told"` on a microtask, as a caller who heard it would be.
    announce(instruction: string, options?: AnnounceOptions): boolean {
      if (instruction.trim() === "") return false;
      announced.push(instruction);
      const onOutcome = options?.onOutcome;
      if (onOutcome !== undefined) {
        queueMicrotask(() => {
          try {
            onOutcome("told");
          } catch {
            // Swallowed, as the live session swallows it.
          }
        });
      }
      return true;
    },
    interrupt(): boolean {
      interrupts += 1;
      return true;
    },
    said,
    announced,
    get interrupts() {
      return interrupts;
    },
  };
}

/**
 * Where the game IS, as a dialog — and the game clock, which is the reason this
 * template needs `agent({ dialogs })`.
 *
 * Their `GameTimer` was an `asyncio.sleep(GAME_DURATION_SECONDS)` that queued a
 * "Time's up" `TTSSpeakFrame` and an `EndFrame`. A dialog `timeout` is that
 * sleep as a declaration: `playing` may last two minutes, and when it has, the
 * runtime sends `TIME_UP` and the conversation is in `over`, where the only legal
 * move is to read the score.
 *
 * **`playing` declares no transition on anything but the two ways out, and that
 * is the clock's whole correctness.** The deadline clock runs from the dialog's
 * last MOVE (`packages/aai-runtime/DIALOG-CLAUDE.md`), so a state that moved on
 * every guess — a self transition on `@userTranscript.committed`, say — would
 * re-arm the two minutes on every sentence and the round would never end. The
 * tools that run during a round (`relay_description`, `skip_word`, `repeat_word`)
 * therefore send NOTHING; they read and write the slot and leave the position
 * alone. That is the opposite of `roadside-assistance-agent`'s silence ladder, and the
 * same rule read the other way.
 *
 * **A fired deadline moves the dialog; it does not make the agent speak.** It
 * pushes `over`'s instruction, and the describer, still describing, is answered
 * by a `relay_description` REFUSAL quoting it, which is what tells the host to
 * call `final_score` and read the score. So "Time's up!" itself is
 * {@link armTimeUpLine}: their `TTSSpeakFrame`, a `ctx.speech.say` on the same
 * two minutes that cuts the host off mid-remark, ON the clock rather than a
 * turn after it. The deadline stays the clock that counts: the line is
 * best-effort (a restarted process loses the timer), and `relay_description`
 * also checks the clock itself for that process.
 */

import type { AnyDialog, DialogEvent, DialogSpec, ToolContext } from "@alexkroman1/aai";
import { dialog } from "@alexkroman1/aai";
import { closeRound, GAME_SECONDS, gameSlot, wordsPlayed } from "./shared.ts";

const gameSpec = {
  initial: "lobby",
  states: {
    lobby: {
      instruction:
        "No round is running. Explain the game in two sentences if the caller is new - you " +
        "give a word, they describe it without saying it, the A.I. player guesses, two minutes " +
        "on the clock - and call start_game the moment they say they are ready. Read the intro " +
        "start_game returns word for word.",
      on: { STARTED: "playing" },
    },
    playing: {
      instruction:
        "A round is running and the clock is ticking. Every time the describer says something " +
        "about the word, call relay_description with their words as close to verbatim as you can " +
        "- the player only hears what you pass. Never guess yourself, never hint, never say the " +
        "word. Relay the player's remark in your own voice. On a correct guess, announce the point, " +
        "the score and the next word; on a wrong one, just the remark, briefly. 'Skip' or 'pass' " +
        "is skip_word; 'repeat' or 'what was my word' is repeat_word. Keep every reply to one " +
        "short sentence - the clock is the describer's.",
      timeout: { afterMs: GAME_SECONDS * 1000, send: "TIME_UP" },
      // A describer talks over the host's remark constantly, and should be able
      // to: the host's lines are one sentence and the clock is theirs.
      interruption: { minWords: 1 },
      on: { TIME_UP: "over", WORDS_DONE: "over" },
    },
    over: {
      instruction:
        "Time is up, or the words ran out. Call final_score, then announce the final score in " +
        "one sentence - the number of points, and their best if this beat it - and offer another " +
        "round. start_game starts one.",
      // The round closes in the window the dialog moves in, whichever way it
      // got here — the deadline's `TIME_UP` or a tool's `WORDS_DONE` — so the
      // scoreboard's phase never trails the position. `final_score` only reads.
      onEnter: (ctx) => gameSlot.update(ctx, (game) => closeRound(game, Date.now())),
      on: { STARTED: "playing" },
    },
  },
} as const satisfies DialogSpec;

/** The round's position, on its own slot key beside `gameSlot`. */
export const gameFlow = dialog("round", gameSpec);

/** What `agent({ dialogs })` is handed — the line that arms the clock. */
export const DIALOGS: readonly AnyDialog[] = [gameFlow];

/**
 * The round's whole event vocabulary, read off the spec rather than retyped:
 * `STARTED`, `TIME_UP`, `WORDS_DONE`.
 *
 * {@link DialogEvent} is what makes it one declaration instead of a union a
 * tool re-spells every time it names an event. The two tools that can END a
 * round decide the move inside their window — they know whether that was the
 * last word — and carry it as a `next` field of this type, which their
 * `sendFrom: "next"` reads; `undefined` there means STAY PUT, which is the
 * property the clock rests on: a move re-arms `playing`'s two minutes, so a
 * tool that moved on every guess would make the round endless.
 */
export type GameEvent = DialogEvent<typeof gameSpec>;

/** The event a round-ending tool carries on its result, or nothing. */
export type RoundEnd = GameEvent["type"] | undefined;

/** What the host says, verbatim, the moment the clock runs out. */
export const TIME_UP_LINE = "Time's up! Pens down.";

/**
 * Say {@link TIME_UP_LINE} when THIS round's two minutes are up, cutting the
 * host off if it is mid-remark, and not to be cut off in turn: `playing`'s
 * `interruption: { minWords: 1 }` lets the describer talk over every remark, which
 * is right for a remark and wrong for the line that ends the round.
 *
 * The round is identified by its `startedAt` — handed in, since `start_game`
 * arms this from inside its window, before the round is stored — so a timer
 * armed by an earlier round says nothing into a later one. It stays silent when
 * the WORDS ran out first (every word settled, `WORDS_DONE` already moved the
 * dialog), since "time's up" would then be false.
 *
 * It does NOT read `endedAt`: the deadline and this timer fire at the same
 * instant, and `over`'s `onEnter` stamps `endedAt` in the deadline's window, so
 * whichever ran first would decide whether the line is said.
 */
export function armTimeUpLine(ctx: ToolContext, round: number): void {
  setTimeout(() => {
    const game = gameSlot.get(ctx);
    const clockRanOut = game.startedAt === round && wordsPlayed(game) < game.words.length;
    if (clockRanOut) ctx.speech.say(TIME_UP_LINE, { interrupt: true, interruptible: false });
  }, GAME_SECONDS * 1000);
}

/** Where a round can be started from: before the first, and after any. */
export const BETWEEN_ROUNDS = ["lobby", "over"] as const;

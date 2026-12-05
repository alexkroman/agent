import { sessionSlot } from "@alexkroman1/aai";
import { z } from "zod";

export const CATEGORIES = ["movie", "music", "book"] as const;
export const MOODS = ["chill", "intense", "cozy", "spooky", "funny"] as const;

export type Category = (typeof CATEGORIES)[number];
export type Mood = (typeof MOODS)[number];

/**
 * What `recommend` is called with. Here rather than in tools/recommend.ts because the page
 * types its hooks off it and nothing may import a tool file (konsistent
 * `template-tools-not-imported`); the tool declares exactly this as its `inputSchema`.
 */
export const recommendInput = z.object({
  category: z.enum(CATEGORIES),
  mood: z.enum(MOODS),
});
export type RecommendArgs = z.infer<typeof recommendInput>;

/** One answer from `recommend`, as the sidebar renders it. */
export type Rec = { category: Category; mood: Mood; picks: string[] };

/**
 * The most picks one night keeps.
 *
 * A bound is not optional here: the log rides EVERY `syncState` frame, so an
 * unbounded list is a frame that grows for as long as the session lasts — and
 * a night owl asking for one more album at a time is exactly the session that
 * lasts. Twelve is a scroll of the sidebar; older than that is history nobody
 * is going to ask about.
 */
export const MAX_RECS = 12;

/**
 * The night's recommendation log — the agent's own state, not the page's.
 *
 * It used to live in a `useState` in `client.tsx`, rebuilt from a
 * `ctx.send("recommendations", …)` event per call. That made the list a
 * DERIVED thing: a page that mounted late, or reloaded mid-session, started
 * empty while the session it reconnected to still remembered every pick. A
 * slot is the same list stored once, on the side that already survives a
 * reload.
 *
 * Stored OLDEST FIRST, which is two decisions rather than one:
 *
 * - **`caps` keeps the TAIL.** The bound is declared on the slot, so it holds
 *   for whatever path wrote — the alternative is a `pushCapped` wrapper each
 *   writer has to remember, and the writer that forgets is the one that ships.
 *   A trim drops from the front, so a log that grew by `unshift` would lose
 *   the pick it just took.
 * - **A position word means the order the CONVERSATION happened in.** "The
 *   last one you gave me" is the newest, and `revisit` resolves it with
 *   `at(-1)`; the sidebar's newest-first painting is a display choice, and it
 *   is the view on the slot below that makes it.
 */
export const nightSlot = sessionSlot(
  "night",
  { recs: [] as Rec[] },
  {
    // Synced to the page after every tool call; the page renders
    // `useAgentState(nightSlot.projected)` and keeps no copy. What it sees is
    // newest first, built over a copy, so the stored log stays oldest first.
    sync: true,
    view: (night) => ({ recs: [...night.recs].reverse() }),
    caps: { recs: MAX_RECS },
  },
);

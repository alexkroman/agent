/**
 * Three kinds of thing arrive from the agent, and this page keeps them apart.
 *
 * The recommendation LOG is state: the agent owns it in a `sessionSlot`,
 * `syncState` projects it, and `useAgentState(nightSlot.projected)` reads it. The
 * page stores no copy, so a reload resumes with every pick still there. That is
 * the pattern to reach for by default — see `pizza-ordering-agent` for the same shape
 * over a shopping cart.
 *
 * The "Finding something…" line is not stored here at all: it is the
 * in-flight `recommend` call, read straight off the session's `toolCalls`. A
 * copy in `useState`, armed by the call starting and cleared by its result,
 * would be two halves of one tool call kept in step by hand — and a call that
 * ends WITHOUT a result (a conversation reset drops it) would leave the line
 * pulsing for the rest of the page. Read from the snapshot, it clears on
 * completion, reset and resume alike.
 *
 * The wind-down nudge is a MOMENT someone else ends. It is not worth storing
 * and should not replay — a nudge re-shown on every reconnect is nagging — so
 * `useEvent` drives a throwaway `useState`, cleared when the night's log goes
 * back to empty (a reset starts a fresh night). `useToolCallStart` is the
 * same kind of hook: it fires once per call and carries no history.
 *
 * The read-back line is the third: a moment TIME ends, with nothing coming to
 * clear it. That is `useFlash`, and it is a hook rather than four lines here
 * because the two things a `useState` + `setTimeout` at a call site gets wrong
 * are exactly the two this page would meet — a second read-back while the
 * first line is still up must re-arm the timer rather than stack a second one,
 * and neither may fire into a component React has thrown away.
 */

import "@alexkroman1/aai-ui/styles.css";
import type { InferToolInput, InferToolOutput } from "@alexkroman1/aai";
import { isToolFailure } from "@alexkroman1/aai/utils";
import {
  BulletList,
  Button,
  mountClient,
  type SessionSnapshot,
  useAgentState,
  useEvent,
  useFlash,
  useSessionSelector,
  useToolCallStart,
  useToolResult,
} from "@alexkroman1/aai-ui";
import { useEffect, useState } from "react";
import { type Category, MOODS, type Mood, nightSlot } from "./shared.ts";
// TYPE-ONLY imports of the tools: erased from the browser bundle, they type
// the hooks off the tools' own schemas and return values, so a changed tool
// is a compile error here rather than a page that silently drifts.
import type recommend from "./tools/recommend.ts";
import type revisit from "./tools/revisit.ts";

type RecommendArgs = InferToolInput<typeof recommend>;

/**
 * The mood of the `recommend` call in flight, if one is. Module scope so the
 * selector is one stable function (a fresh arrow per render re-runs it every
 * render), and it returns a string, so `Object.is` re-renders only on change.
 */
function pendingRecommendMood(snapshot: SessionSnapshot): Mood | undefined {
  const call = snapshot.toolCalls.findLast(
    (tc) => tc.name === "recommend" && tc.status === "pending",
  );
  return (call?.args as RecommendArgs | undefined)?.mood;
}

// `Record<Mood, …>` rather than `Record<string, …>`: a mood added to `MOODS`
// without an emoji is a compile error, not an `undefined` in its chip.
const MOOD_EMOJI: Record<Mood, string> = {
  chill: "\u{1F60C}",
  intense: "\u{1F525}",
  cozy: "\u{1F9E3}",
  spooky: "\u{1F47B}",
  funny: "\u{1F602}",
};
const CAT_EMOJI: Record<Category, string> = {
  movie: "\u{1F3AC}",
  music: "\u{1F3B5}",
  book: "\u{1F4DA}",
};

function RecSidebar() {
  // State: the agent's own log. No `useState` mirror, no event diffing.
  const { recs } = useAgentState(nightSlot.projected);
  // Page-local view state — which mood chip is pressed. Nothing to sync.
  const [activeMood, setActiveMood] = useState<Mood | null>(null);
  // The in-flight call, off the session itself: no page state to clear.
  const pendingMood = useSessionSelector(pendingRecommendMood);
  // A moment: cleared by this page, never re-delivered by the session.
  const [nudge, setNudge] = useState<string | null>(null);
  useEvent("wind_down", (text: string) => setNudge(text));
  // An empty log is a fresh night (a reset), and "Three picks in…" is not.
  useEffect(() => {
    if (recs.length === 0) setNudge(null);
  }, [recs.length]);

  // A pick for another mood would land hidden behind the pressed chip, so a
  // starting `recommend` lets go of a filter it does not match. A moment the
  // call's START owns, which is what `useToolCallStart` is for.
  useToolCallStart<RecommendArgs>("recommend", (tc) =>
    setActiveMood((mood) => (mood === null || mood === tc.args.mood ? mood : null)),
  );

  // A read-back names a pick the sidebar is ALREADY showing, so there is
  // nothing to add to the list — the line just says which one is being read
  // out, for as long as reading it out takes. Five seconds rather than the
  // hook's 1500ms default for that reason: this one is paced by a voice.
  // `revisit` answers the entry or a refusal that lists the candidates, so the
  // guard is `isToolFailure` — the refusal is the model's to read, not a line
  // on this page.
  const { value: readingBack, flash } = useFlash<string>(5000);
  useToolResult<InferToolOutput<typeof revisit>>("revisit", (rec) => {
    if (!isToolFailure(rec)) flash(`${rec.mood} ${rec.category}s`);
  });

  const filtered = activeMood ? recs.filter((r) => r.mood === activeMood) : recs;

  return (
    <div className="flex flex-col h-full text-sm bg-aai-bg text-aai-text">
      <div className="px-4 py-3 border-b border-aai-border shrink-0">
        <h2 className="text-xs font-bold uppercase tracking-wide opacity-60">Recommendations</h2>
      </div>

      <div className="flex flex-wrap gap-1.5 px-3 py-2.5 border-b border-aai-border shrink-0">
        {MOODS.map((mood) => (
          <Button
            key={mood}
            variant={activeMood === mood ? "default" : "ghost"}
            onClick={() => setActiveMood(activeMood === mood ? null : mood)}
          >
            {MOOD_EMOJI[mood]} {mood}
          </Button>
        ))}
      </div>

      {nudge && (
        <div className="flex items-center gap-2 px-3 py-2 border-b border-aai-border shrink-0">
          <p className="flex-1 text-xs text-aai-primary">{nudge}</p>
          <Button variant="ghost" onClick={() => setNudge(null)}>
            Dismiss
          </Button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-3 py-2">
        {pendingMood && (
          <p className="text-xs py-2 opacity-60 animate-pulse">
            Finding something {pendingMood}&hellip;
          </p>
        )}
        {readingBack && (
          <p className="text-xs py-2 text-aai-primary">Reading back the {readingBack}&hellip;</p>
        )}
        {filtered.length === 0 && !pendingMood && (
          <p className="text-xs text-center py-8 opacity-40">
            Ask me to recommend a movie, album, or book
          </p>
        )}
        {filtered.map((rec, i) => (
          <div
            key={`${rec.category}-${rec.mood}-${i}`}
            className="mb-3 p-2.5 rounded-lg border border-aai-border bg-aai-surface"
          >
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-xs">{CAT_EMOJI[rec.category]}</span>
              <span className="text-xs font-semibold capitalize text-aai-primary">
                {rec.category}s
              </span>
              <span className="text-xs capitalize opacity-50">{rec.mood}</span>
            </div>
            {/*
              The package's list rather than a `map` to `<p>`: three picks are
              a list and read as one, and the keying is the part a hand-rolled
              copy gets wrong — this one keyed by the TITLE, and two shelves
              recommending the same album is a duplicate React key.
            */}
            <BulletList items={rec.picks} className="text-xs opacity-80" />
          </div>
        ))}
      </div>
    </div>
  );
}

mountClient({
  icon: "\u{1F989}",
  subtitle: "A cozy companion for the small hours",
  buttonText: "Settle in",
  sidebar: RecSidebar,
  theme: { primary: "#a78bfa", mode: "dark" },
});

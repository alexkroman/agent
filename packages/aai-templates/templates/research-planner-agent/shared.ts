/**
 * The plan's state, the web-search seam, and what the browser is shown.
 *
 * **The state is theirs, field for field.** `PlanExecute` in the notebook is
 * `{input, plan, past_steps, response}`, and {@link PlanState} is the same four
 * plus the one thing a phone call needs on top: the trail of how the plan got
 * to where it is, which the sidebar renders and a caller cannot hold by ear.
 *
 * **A plan does not survive the call, and that is a decision.** It lives in one
 * `sessionSlot` keyed per session, so two callers planning at once never see
 * each other's steps and an abandoned plan vanishes with the session.
 * Cross-session persistence would mean `ctx.db` and a caller identity, which is
 * a different template (`tabletop-rpg-agent` has the save-slot version).
 */

import {
  type DeepReadonly,
  type DialogPosition,
  type DialogSpec,
  dialog,
  failable,
  orFail,
  type SlotCaps,
  sessionSlot,
  type ToolFailure,
  tool,
} from "@alexkroman1/aai";
import { type CallOptions, visitWebpage, webSearch } from "@alexkroman1/aai/tools";
import { z } from "zod";

/** One completed step — their `past_steps`, as a pair rather than a tuple. */
export interface PastStep {
  step: string;
  result: string;
  /**
   * Whether the executor could actually settle the step — its own
   * `stepAnswerSchema.settled`, carried through rather than re-derived from the
   * wording of {@link PastStep.result}.
   */
  settled: boolean;
  /** Searches this step ran, so the sidebar can show what the wait bought. */
  searches: string[];
}

export interface PlanState {
  /** Their `input`: what the caller asked for. */
  objective: string | null;
  /** Their `plan`: the steps STILL to do, head first. */
  plan: string[];
  /** Their `past_steps`. */
  pastSteps: PastStep[];
  /** Their `response`: set once the replanner decides the objective is met. */
  response: string | null;
  /** Every plan the desk has held on this call, for the sidebar. */
  revisions: string[];
  /**
   * The caller turn (`ctx.turn`) the last step was worked on, or `null` when no
   * step has been worked since the plan was last drafted or revised.
   *
   * Not theirs — a notebook has no caller to pause for. It is what makes "one
   * step, then report" a refusal rather than a request: `work_next_step` reads
   * it inside its claim window and refuses a second step in the same turn.
   */
  lastWorkedTurn: number | null;
}

/**
 * Growth cap on the completed-step trail; the revision trail has one too, on
 * the slot below, because it rides in every `syncState` frame.
 *
 * `pastSteps` is not only a render: `historyOf` writes the whole list into the
 * EXECUTOR's prompt and the REPLANNER's, so an uncapped list is a model bill
 * that grows linearly with the plan's length — ~12 KB per call at twenty steps
 * — on top of riding in every `syncState` frame. The cap drops the OLDEST,
 * which is the right end: the replanner decides from what has just been found,
 * and its fallback answer is `pastSteps.at(-1)`. Past the cap `progress` is
 * over the steps still remembered, which is the price of a bound and is
 * recorded on {@link planView}.
 */
export const MAX_PAST_STEPS = 20;

/** Growth cap on the revision trail, which rides in every `syncState` frame. */
export const MAX_REVISIONS = 20;

const EMPTY_PLAN: PlanState = {
  objective: null,
  plan: [],
  pastSteps: [],
  response: null,
  revisions: [],
  lastWorkedTurn: null,
};

/**
 * Both bounds, in one annotated value.
 *
 * `SlotCaps<PlanState>` is what makes a typo here a compile error rather than a
 * cap that silently does nothing: the mapped type keeps only the keys whose
 * value is an array, so `response: 20` — a cap on a string — is refused where
 * an inline object literal would have been checked against the same type but
 * read as a free-standing option bag by anyone skimming.
 */
const planCaps: SlotCaps<PlanState> = { pastSteps: MAX_PAST_STEPS, revisions: MAX_REVISIONS };

/**
 * The plan, and the `view` synced to the page after every tool call: nearly the state — a plan has nothing private in it — with `progress`
 * derived there so the bar and any spoken "two of four" can never disagree
 * about what fraction means.
 */
export const planSlot = sessionSlot("plan", EMPTY_PLAN, {
  // The plan, its progress and its revision trail, synced after every tool call.
  sync: true,
  view: (state): PlanView => {
    const done = state.pastSteps.length;
    const total = done + state.plan.length;
    return {
      objective: state.objective,
      plan: state.plan,
      done: state.pastSteps,
      response: state.response,
      revisions: state.revisions,
      progress: total === 0 ? 0 : done / total,
    };
  },
  caps: planCaps,
});

/**
 * The plan's LIFECYCLE, as a declared machine rather than a guard per tool.
 *
 * Three of the four tools used to open with the same shape — `if
 * (!plan.objective) return toolFailure("There is no plan yet …")`, and
 * `work_next_step` carried a second one for the already-answered case. Those are
 * not data checks, they are the question "where is this conversation", and
 * getting one wrong is silent: the tool runs, the model reads a plausible
 * result, and the caller is told about a plan that does not exist. A fifth tool
 * would have had to remember both.
 *
 * `when` is that check now, and it is the SDK's rather than this template's — so
 * the refusal names where the call actually is and quotes the instruction below,
 * which is what lets the model recover on its own turn instead of apologizing.
 *
 * The states are the notebook's own, read off `PlanExecute`: no `input` yet,
 * an `input` with steps left, and a `response`. `PLANNED` is accepted from all
 * three because `start_plan` is always legal — a caller may re-plan from
 * scratch at any point, which is the one transition that is not a progression.
 */
const planSpec = {
  initial: "idle",
  states: {
    idle: {
      instruction:
        "There is no plan yet. Find out what the caller wants to get done, then use start_plan.",
      on: { PLANNED: "working" },
    },
    working: {
      instruction:
        "Work the plan one step at a time with work_next_step, reporting after each step.",
      on: { ANSWERED: "answered", PLANNED: "working" },
    },
    answered: {
      instruction:
        "The plan is finished — give the caller the answer. Use revise_plan if they change their mind.",
      on: { REOPENED: "working", PLANNED: "working" },
    },
  },
} as const satisfies DialogSpec;

/**
 * The flow. Its own slot key, because a flow stores an actor snapshot and
 * {@link planSlot} stores the plan — the position and the payload are two
 * things, and one tool call moves both.
 */
export const planFlow = dialog("planFlow", planSpec);

/**
 * How the stage reads to a caller, from the flow's own position.
 *
 * A helper over a {@link DialogPosition} rather than over {@link PlanState}, which
 * is the point: "where is this call" is the machine's answer, and deriving it a
 * second time from the plan's fields is what the three removed guards were
 * doing. `plan_status` reads this, and so would any prompt that wants to say it
 * aloud.
 */
export function stageLabel(at: DialogPosition): string {
  if (at.state === "idle") return "no plan yet";
  return at.state === "answered" ? "finished" : "in progress";
}

// ─── The search seam ─────────────────────────────────────────────────────────

export interface SearchHit {
  title: string;
  url: string;
}

/**
 * The executor's search.
 *
 * **A refusal is a RETURN, not a throw**, which is the `@alexkroman1/aai/tools`
 * contract read straight through: `webSearch` answers `{ error }` and so does
 * this, so a caller either narrows it or `orFail`s it and cannot ignore it.
 * `CallOptions` is that module's own options pair, taken whole rather than
 * restated, and the half that matters here is `signal`.
 */
export type SearchFn = (query: string, options?: CallOptions) => Promise<SearchHit[] | ToolFailure>;

/**
 * The two `@alexkroman1/aai/tools` calls the executor's tools make — the one
 * place this template leaves the process.
 *
 * Taken as an argument by {@link createWebTools} so a spec can hand in fakes:
 * both screen a URL and then really fetch it, through an undici dispatcher a
 * `globalThis.fetch` stub cannot reach. Everything between the call and the
 * model — the filtering, the rendering, the refusal handling — stays real.
 *
 * Typed as the calls themselves rather than a restated shape: a search answers
 * a top-level ARRAY of `WebSearchHit`, and a fake that guesses otherwise (a
 * `{ results }` wrapper) is a compile error rather than a green suite.
 */
export type WebAccess = {
  webSearch: typeof webSearch;
  visitWebpage: typeof visitWebpage;
};

/** How many results one search reads. Enough to compare, short enough to hear. */
export const SEARCH_RESULTS = 4;

/** Characters of a page the executor is given. A step is answered from a page's
 *  substance, not from its whole text, and the rest is context it pays for. */
export const MAX_PAGE_CHARS = 4000;

/**
 * The executor's `search` and `read` tools, over the web they are handed — the
 * real one unless told otherwise.
 *
 * A function rather than two bare `tool()` constants for the reason
 * {@link WebAccess} gives; the pair exported below it is what the executor
 * holds.
 */
export function createWebTools(web: WebAccess = { webSearch, visitWebpage }) {
  /**
   * A REFUSED search is not an empty web, and `webSearch` answers with
   * `{ error }` rather than throwing — so an unnarrowed `?? []` below would
   * tell the executor there is nothing out there. Measured: DuckDuckGo answers
   * `403` often enough that this is the ordinary case, not an edge one.
   *
   * `failable` + `orFail` is that narrowing: the refusal becomes this
   * function's return value with the provider's own words intact. What it
   * replaced was an `isToolFailure` check throwing a re-worded `Error`, and the
   * rewording was the smaller half of the cost — a thrown tool error is logged
   * by the runtime as an UNCAUGHT tool bug on its way to the model, which a 403
   * from a free search endpoint is not.
   */
  const search: SearchFn = failable(
    async (query: string, options: CallOptions = {}): Promise<SearchHit[]> => {
      const hits = orFail(
        await web.webSearch({
          query,
          maxResults: SEARCH_RESULTS,
          ...options,
        }),
      );
      return hits
        .filter((one) => one.url.length > 0)
        .map((one) => ({ title: one.title || one.url, url: one.url }));
    },
  );

  /** {@link search}, rendered for a model to reason over. */
  const runSearch = failable(async (query: string, options: CallOptions = {}): Promise<string> => {
    const hits = orFail(await search(query, options));
    if (hits.length === 0) return "No results.";
    return hits.map((hit) => `- ${hit.title} (${hit.url})`).join("\n");
  });

  /** One page's substance, or the refusal that stopped it being read. */
  const readPage = failable(async (url: string, options: CallOptions = {}): Promise<string> => {
    const page = orFail(await web.visitWebpage(url, options));
    const body = page.content.slice(0, MAX_PAGE_CHARS);
    return body.length > 0 ? body : "That page had no readable text.";
  });

  return {
    /**
     * `search` — the web search as a tool the EXECUTOR may call.
     *
     * The search is REAL: `webSearch` from `@alexkroman1/aai/tools` is the same
     * DuckDuckGo-backed implementation behind the model-facing `web_search`
     * builtin, with the same URL screening and size caps, and it needs no API
     * key. Giving the subagent this rather than the builtin is what keeps that
     * worked example alive — a subagent's `tools` are ordinary `ToolDef`s, so an
     * agent's own code is as reachable from one as a framework builtin is.
     *
     * **`ctx.signal` goes down to the fetch.** A tool body gets one,
     * `CallOptions` takes one, and until they were joined a caller who hung up
     * mid-step left a search running against a third party — the runtime
     * settles the tool's await on barge-in or reset, but the underlying request
     * keeps going unless the body hands the signal on.
     */
    searchTool: tool({
      description:
        "Search the web. Use it when the step turns on a current fact — a price, a " +
        "date, an availability — that you do not reliably know.",
      inputSchema: z.object({
        query: z.string().max(120).describe("What to search for"),
      }),
      execute: ({ query }, ctx) => runSearch(query, { signal: ctx.signal }),
    }),

    /**
     * `read` — open one page the search turned up.
     *
     * `visitWebpage` is the second half of `@alexkroman1/aai/tools`, and the
     * executor's prompt has always assumed it: "search once, READ what comes
     * back" was in there while the loop offered no way to do it, so the
     * executor answered every step from a list of titles. A subagent can hold
     * both tools, so the instruction and the capability finally agree.
     *
     * Answers a `ToolFailure` on a refusal for the same reason `search` does —
     * a page that would not load is not a page that said nothing — and takes
     * the same `CallOptions`, so a hung-up caller cancels the fetch.
     */
    readTool: tool({
      description:
        "Open one page from a search result and read it. Prefer this over a second " +
        "search when a result looks like it answers the step.",
      inputSchema: z.object({
        url: z.url().describe("The page to open, from a search result"),
      }),
      execute: ({ url }, ctx) => readPage(url, { signal: ctx.signal }),
    }),
  };
}

/** The executor's two web tools, over the live web. */
export const { searchTool, readTool } = createWebTools();

// ─── The projection ──────────────────────────────────────────────────────────

/** What the browser sees — the shape `planSlot`'s `view` projects. */
export interface PlanView {
  objective: string | null;
  /** Steps still to do. */
  plan: readonly string[];
  /** Completed steps, newest last and capped at {@link MAX_PAST_STEPS}. */
  done: readonly DeepReadonly<PastStep>[];
  response: string | null;
  revisions: readonly string[];
  /**
   * Done ÷ (done + remaining), 0–1, so the sidebar needs no arithmetic.
   *
   * `done` is the steps still REMEMBERED — see {@link MAX_PAST_STEPS} — so a
   * plan longer than the cap reports progress over its recent history rather
   * than over its whole life. A plan that long on a phone call is already the
   * pathological case; an unbounded prompt is the one that costs money.
   */
  progress: number;
}

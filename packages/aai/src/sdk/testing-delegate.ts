// Copyright 2026 the AAI authors. MIT license.
/**
 * A fake `ctx.delegate`, for testing a tool body that hands work to a subagent.
 *
 * The loop-side twin of {@link stubGenerate}, and routed the same way for the
 * same reason — by the thing that tells one call from another. For `generate`
 * that is the SYSTEM prompt; here it is the SUBAGENT'S NAME, which is what a
 * tool delegating to a researcher and a fact-checker actually varies. An
 * unrouted call rejects naming the subagent it carried, so a spec cannot drive
 * a two-subagent tool through one arm and call it covered.
 *
 * What it does NOT do is run the subagent's tools. That is the point of the
 * seam: a subagent is a model loop, and a spec that wanted to assert on its
 * steps would be asserting on a provider's choices. Test the subagent's TOOLS
 * directly — they are ordinary `tool()` defs and take an ordinary
 * `createToolContext()` — and test the parent tool against what a run
 * RETURNS.
 */

import { inFlightCounter, scriptRouter } from "./_testing-script.ts";
import { settleDelegateReply } from "./delegate-shape.ts";
import type {
  DelegateFn,
  DelegateOptions,
  DelegateResult,
  DelegateToolCall,
  SpeakerDef,
} from "./speaker.ts";
import { DEFAULT_GUARDRAIL_MAX_REVISIONS } from "./speaker.ts";
import { publishStepDelegate } from "./step-delegate.ts";

/**
 * One `ctx.delegate` call, as recorded by {@link stubDelegate}.
 *
 * @sealed
 */
export interface StubDelegateCall {
  /** The subagent that was asked. */
  subagent: SpeakerDef;
  /** The task it was given. */
  task: string;
  /** The whole options object, for asserting `context` and `maxSteps`. */
  options: DelegateOptions;
}

/**
 * What one route answers with.
 *
 * A bare string is the subagent's final text with an empty cost report, which
 * is what a tool that only reads `text` wants. The object form fills in
 * `steps` and `toolCalls` for a tool that narrates the wait.
 *
 * @public
 */
export type StubDelegateReply =
  | string
  | {
      text: string;
      steps?: number;
      toolCalls?: readonly DelegateToolCall[];
      /**
       * How many times a guardrail sent an answer back. Defaults to `0` for an
       * accepted run, and to the subagent's whole budget (`maxRevisions`) for
       * an unaccepted one — the runner gives up only once it is spent.
       */
      revisions?: number;
      /**
       * Stage a run the subagent's GUARDRAIL never accepted: the complaint the
       * real runtime returns beside the last rejected attempt.
       *
       * Its presence is what makes the result's `accepted` false — the
       * two cannot be staged apart, because in the runtime they cannot occur
       * apart. A spec cannot describe an unaccepted answer with no reason, and
       * a caller reading `complaint` on an accepted one would be reading a
       * field that is never set.
       */
      complaint?: string;
    };

/**
 * How a route answers: a fixed reply, or a function of the call — the function
 * form being what a route asked more than once (a subagent run per document)
 * needs in order to shift its own script.
 *
 * The function may answer a PROMISE, which holds that run open until it
 * settles: what a spec uses to see a fan-out's runs overlap (read
 * {@link StubDelegate.peakInFlight}) or to finish them out of order.
 *
 * @input
 * @public
 */
export type StubDelegateRoute =
  | StubDelegateReply
  | ((call: StubDelegateCall) => StubDelegateReply | Promise<StubDelegateReply>);

/**
 * Everything {@link stubDelegate} and {@link stubStepDelegate} accept: ONE route
 * answering every delegation, or a table of routes keyed by subagent name —
 * each under a key that says which.
 *
 * The same two shapes {@link StubGenerateScript} takes, for the same reason: a
 * bare "a table, or a reply" union is told apart at runtime by the reply's
 * shape, so a subagent named `text` could never be routed and a reply object
 * could be read as a table. Named, there is nothing to guess.
 *
 * @input
 * @public
 */
export type StubDelegateScript =
  | {
      /** Answers EVERY delegation, whichever subagent it names. */
      readonly reply: StubDelegateRoute;
      readonly routes?: never;
    }
  | {
      /**
       * One route per subagent, keyed by its `name`. A delegation naming no
       * route rejects, naming the subagent.
       */
      readonly routes: Readonly<Record<string, StubDelegateRoute>>;
      readonly reply?: never;
    };

/**
 * A fake `ctx.delegate`: the function to pass, and what it was asked.
 *
 * @sealed
 */
export interface StubDelegate {
  /** Pass as `delegate` to `createToolContext`. */
  delegate: DelegateFn;
  /** Every call, in order. */
  calls: StubDelegateCall[];
  /**
   * The most runs that were in flight at once — counted from the call to its
   * settling, rejections included. A tool that starts N runs before awaiting
   * any reads `N`; one that awaits each in turn reads `1`, even when every
   * route answers synchronously.
   */
  readonly peakInFlight: number;
}

/**
 * Build a fake `ctx.delegate` from a script: one reply, or routes keyed by
 * subagent name.
 *
 * Pass `{ reply }` to answer every delegation the same way, which is what a
 * one-subagent tool wants.
 *
 * @example Two subagents, one queue
 * ```ts
 * import { createToolContext, stubDelegate } from "@alexkroman1/aai/testing";
 *
 * const findings = ["Rain on Tuesday.", "Clear on Wednesday."];
 * const desk = stubDelegate({
 *   routes: {
 *     researcher: () => ({ text: findings.shift() ?? "Nothing found.", steps: 3 }),
 *     "fact-checker": "Both claims check out.",
 *   },
 * });
 * const ctx = createToolContext({ delegate: desk.delegate });
 * // … run the tool, then assert on who was asked what:
 * // expect(desk.calls.map((call) => call.subagent.name)).toEqual([…]);
 * ```
 *
 * @public
 */
export function stubDelegate(script: StubDelegateScript): StubDelegate {
  const calls: StubDelegateCall[] = [];
  const router = scriptRouter<StubDelegateReply, StubDelegateCall>(
    script,
    "stubDelegate: a script is `{ reply }` (one route for every delegation) or `{ routes }` " +
      "(keyed by subagent name), exactly one of the two",
  );

  // `async`, and that is load-bearing rather than a style choice: it makes a
  // route that THROWS — which is how a spec scripts a subagent run that failed —
  // come back as a REJECTION, the way the real `ctx.delegate` reports one. A
  // sync throw would escape a caller's `Promise.allSettled` and take down the
  // whole fan-out, so a spec asserting "one failed angle does not sink the
  // briefing" would fail against a tool that handles it correctly.
  // Declared with the WIDEST signature and asserted, the way `buildToolContext`
  // declares its `generate` forwarder: `DelegateFn` is OVERLOADED — a subagent
  // declaring a `schema` answers with `object` — and TypeScript cannot check an
  // overloaded type against a single implementation. `envelope` is what really
  // delivers the narrowing, by parsing the scripted text against that schema.
  // The in-flight count rises BEFORE the first `await`, so a caller that
  // starts every run before awaiting any is seen at full width.
  const width = inFlightCounter();
  const run = async (subagent: SpeakerDef, options: DelegateOptions): Promise<DelegateResult> => {
    const call: StubDelegateCall = { subagent, task: options.task, options };
    calls.push(call);
    const done = width.enter();
    try {
      const reply = await router.answer(subagent.name, call);
      if (reply === undefined) {
        throw new Error(
          `stubDelegate: no route for subagent ${JSON.stringify(subagent.name)}. ` +
            `Routed subagents: ${router.routed.join(", ") || "(none)"}.`,
        );
      }
      return await envelope(subagent, reply);
    } finally {
      done();
    }
  };

  return {
    delegate: run as DelegateFn,
    calls,
    get peakInFlight() {
      return width.peak;
    },
  };
}

/**
 * A fake `stepDelegate`: the calls it recorded, and the slot to give back.
 *
 * @sealed
 */
export interface StubStepDelegate {
  /** Every call, in order — the same log {@link stubDelegate} keeps. */
  calls: StubDelegateCall[];
  /**
   * Unpublish the runner.
   *
   * Calling it in an `afterEach` is not optional — a stub left published makes
   * the next file's steps delegate into this one's log, which is the kind of
   * cross-file leak that presents as a passing test somewhere else.
   */
  restore(): void;
}

/**
 * PUBLISH a fake runner, so an exported step that calls `stepDelegate` can be
 * driven without a host.
 *
 * `stubDelegate` with the slot filled in, and deliberately nothing more: the
 * step-side and tool-side capabilities have the same signature because they are
 * the same runner bound differently, so a spec routes them the same way and a
 * template that moves a subagent from a tool into a step rewrites no fake.
 *
 * An unpublished slot THROWS rather than degrading (see `sdk/step-delegate.ts`),
 * which is what makes this the ONE way to test such a step — and why the failure
 * an author meets first names this function.
 *
 * @example
 * ```ts
 * import { stubStepDelegate } from "@alexkroman1/aai/testing";
 *
 * const desk = stubStepDelegate({ routes: { researcher: "Prices fell 12% in 2025." } });
 * try {
 *   // … call the exported step, then assert on `desk.calls`
 * } finally {
 *   desk.restore();
 * }
 * ```
 *
 * @public
 */
export function stubStepDelegate(script: StubDelegateScript): StubStepDelegate {
  const { delegate, calls } = stubDelegate(script);
  publishStepDelegate(delegate);
  return { calls, restore: () => publishStepDelegate(undefined) };
}

/** The full {@link DelegateResult} a route's shorthand stands for. */

async function envelope(sub: SpeakerDef, reply: StubDelegateReply): Promise<DelegateResult> {
  const staged = typeof reply === "string" ? { text: reply } : reply;
  const toolCalls = staged.toolCalls ?? [];
  // Settled by the RUNNER's own function, the staged complaint standing in for
  // its guardrail: a reply that misses the schema comes back the way a real one
  // does — resolved `accepted: false`, the issue as the complaint, no `object` —
  // not a rejection, which would make a spec's `try`/`catch` the branch it
  // tests and production take the other one.
  const settled = await settleDelegateReply(sub, staged.text, () => staged.complaint);
  return {
    text: staged.text,
    // `steps` defaults to one MORE than the tool calls, not to zero: a run that
    // called two tools took at least three steps, and a spec reading `steps` off
    // a fake that said `0` would assert a run that never happened.
    steps: staged.steps ?? toolCalls.length + 1,
    toolCalls,
    // The runner only gives up once the budget is SPENT, so an unaccepted run
    // defaults to the subagent's whole revision budget rather than to `0`.
    revisions:
      staged.revisions ??
      (settled.accepted ? 0 : (sub.maxRevisions ?? DEFAULT_GUARDRAIL_MAX_REVISIONS)),
    ...settled,
  };
}

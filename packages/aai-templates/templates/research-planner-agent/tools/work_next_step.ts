import { errorMessage, type ToolFailure, toolFailure, withInstruction } from "@alexkroman1/aai";
import { executeStep, replanNode } from "../procedure.ts";
import { type PastStep, planFlow, planSlot } from "../shared.ts";

/**
 * What the claim window decided, as a DISCRIMINATED union.
 *
 * The three arms used to be told apart by `"done" in claimed`, which stopped
 * working once the outcome had a declared type: union normalization gives every
 * arm the other arms' keys as `?: never`, and `in` cannot rule out a key that is
 * optional-never. A `kind` tag is both narrower and easier to read.
 */
type Claim =
  | { kind: "failed"; failure: ToolFailure }
  | { kind: "dry" }
  | {
      kind: "step";
      step: string;
      /** The mark this claim replaced, restored if the step is put back. */
      previousTurn: number | null;
      objective: string;
      pastSteps: PastStep[];
    };

/**
 * One turn of their execute→replan loop: do the head step, then let the
 * replanner decide whether the objective is met.
 *
 * **One tool call is one step, deliberately.** Running the loop to completion
 * here would be closer to their notebook and wrong for a phone: a caller cannot
 * hold a silent line while four steps and four searches go by, and there would
 * be no gap for them to change their mind in. The desk reports after each step
 * and the caller says whether to carry on — which is what makes `revise_plan`
 * reachable at all.
 *
 * **The step is CLAIMED before the model call, not after**, and that is what
 * makes two concurrent calls safe. The LLM loop runs a step's tool calls
 * concurrently: under a plain read-then-await both calls would read step one,
 * both do it, and both record it. Taking the step off the head of the plan
 * inside a synchronous `update` is atomic, so the second call claims step two —
 * strictly better than the lock this replaced, which serialized two model calls
 * behind each other to get the same guarantee. A step whose work then FAILS is
 * put back, because a failed model call is worth retrying and a silently dropped
 * step leaves the caller with a plan that skipped something.
 *
 * **One step per caller TURN is enforced, not only asked for.** The prompt and
 * the description both say "once per step, never in a loop", and a live model
 * was measured calling this twice in one turn anyway — which skips the pause
 * the caller changes their mind in. So the claim window also reads `ctx.turn`
 * (the session's committed user-turn count) against the turn the last step was
 * worked on, and refuses a second step in the same turn. In the same window as
 * the claim, so two CONCURRENT calls of one reply cannot both get through: the
 * second sees the first's mark. A context with no turn (`ctx.turn === 0`, a
 * sessionless caller) has no pause to protect and is not limited.
 *
 * **`when: "working"` replaced two hand-rolled guards** — the `!plan.objective`
 * check and the already-answered one — and neither was a data check: both asked
 * where the conversation was. See {@link planFlow}. The flow is what refuses now,
 * naming the state and quoting its instruction, so this body only ever runs when
 * there is a plan in progress.
 *
 */
export default planFlow.tool({
  description:
    "Do the next step of the plan and report what it found. Call this once per " +
    "step — never in a loop. Say a short 'let me look into that' first, since " +
    "the step may take a few seconds.",
  ui: { icon: "\u{1F50E}", label: "Working a step" },
  when: "working",
  // The event rides on the result as `next`: `ANSWERED` only when the
  // replanner produced a RESPONSE. A plan that merely ran out of steps stays
  // in `working` — nothing was concluded, and the caller can still revise it.
  sendFrom: "next",
  async execute(_args, ctx) {
    // The whole read-and-claim, in one window nothing can interleave with.
    const claimed = planSlot.update(ctx, (plan): Claim => {
      // `when: "working"` means there IS a plan, so this arm is unreachable by
      // the flow's own guarantee — kept because the slot and the flow are two
      // values, and a plan cleared by something else should refuse rather than
      // claim a step off an empty objective.
      if (!plan.objective) {
        return { kind: "failed", failure: toolFailure("There is no plan yet — use start_plan.") };
      }
      // Before the shift, so a refusal claims nothing and the step stays at
      // the head of the plan.
      if (ctx.turn > 0 && plan.lastWorkedTurn === ctx.turn) {
        return {
          kind: "failed",
          failure: toolFailure(
            "You already worked a step this turn — report it and ask whether to carry on.",
          ),
        };
      }
      const step = plan.plan.shift();
      if (!step) return { kind: "dry" };
      const previousTurn = plan.lastWorkedTurn;
      plan.lastWorkedTurn = ctx.turn;
      return {
        kind: "step",
        step,
        previousTurn,
        objective: plan.objective,
        pastSteps: [...plan.pastSteps] as PastStep[],
      };
    });
    if (claimed.kind === "failed") return claimed.failure;
    if (claimed.kind === "dry") {
      // `next: undefined` is "stay in `working`" — `withInstruction` wraps each
      // arm on its own, so the field is spelled on every arm rather than
      // filled in by the union.
      return withInstruction(
        { finished: true, next: undefined },
        "No steps are left. Ask the caller what they want next.",
      );
    }
    const { step, previousTurn, objective, pastSteps } = claimed;

    let outcome: Awaited<ReturnType<typeof executeStep>>;
    try {
      outcome = await executeStep(ctx.delegate, objective, step, pastSteps);
    } catch (err: unknown) {
      // Put the claimed step back at the head, where a retry will find it — and
      // the turn mark with it, since no step was worked.
      planSlot.update(ctx, (plan) => {
        plan.plan.unshift(step);
        plan.lastWorkedTurn = previousTurn;
      });
      return toolFailure(`That step could not be worked: ${errorMessage(err)}`);
    }
    planSlot.update(ctx, (plan) => {
      // Capped: `historyOf` renders this whole list into two prompts, so an
      // append with no bound is a model bill that grows with the plan.
      plan.pastSteps.push({
        step,
        result: outcome.result,
        settled: outcome.settled,
        searches: outcome.searches,
      });
    });
    const found = {
      step,
      result: outcome.result,
      settled: outcome.settled,
      searches: outcome.searches,
    };

    // Their `replan_step`: the plan after a step is whatever still needs
    // doing, decided from the result rather than from what was planned before
    // anyone knew it.
    //
    // Its OWN failure path, apart from the step's. By here the step is done and
    // recorded, so a replanner that throws must not put it back: the first live
    // run did exactly that, and left one step both in `done` and at the head of
    // the plan, waiting to be worked a second time. What is left stays what it
    // was, which is the plan as it stood before anyone knew this result.
    let act: Awaited<ReturnType<typeof replanNode>>;
    try {
      act = await replanNode(ctx.generate, planSlot.get(ctx));
    } catch {
      return withInstruction(
        { finished: false, ...found, remaining: planSlot.get(ctx).plan, next: undefined },
        "Report what this step found — say so plainly if it is not settled. The plan " +
          "could not be updated from it, so ask whether to carry on with the next step as planned.",
      );
    }
    return planSlot.update(ctx, (plan) => {
      if (act.kind === "respond") {
        plan.response = act.response;
        plan.plan = [];
        plan.revisions.push(`Finished after ${plan.pastSteps.length} step(s)`);
        return withInstruction(
          { finished: true, ...found, response: act.response, next: "ANSWERED" as const },
          "The plan is done — give the caller the answer.",
        );
      }

      // A completed step is never redone, whatever the replanner lists. It is
      // shown the steps done and told to leave them out, but that is a prompt;
      // this is the guarantee.
      const worked = new Set(plan.pastSteps.map((past) => past.step));
      const steps = act.steps.filter((next) => !worked.has(next));
      const changed = steps.join("|") !== plan.plan.join("|");
      plan.plan = steps;
      if (changed) plan.revisions.push(`Replanned to ${steps.length} step(s) after: ${step}`);
      return withInstruction(
        { finished: false, ...found, remaining: steps, next: undefined },
        "Report what this step found — say so plainly if it is not settled — " +
          "then ask whether to carry on.",
      );
    });
  },
});

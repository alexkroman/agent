// An EVAL: does the desk really plan, work one step, and replan? Run it with
// `aai eval`.
//
// `agent.test.ts` drives the three nodes and the four tools directly. What it
// cannot see is the LOOP as a caller drives it: whether the flow gate stops a
// step being worked before there is a plan, and whether one turn does exactly
// one step rather than running the plan to completion down a silent line. Both
// of those are read off the event stream here.
//
// **A SCRIPTED run reaches `ctx.generate` through `stubGenerate`.** The case's
// own script, walked by its own cursor beside the turn's `stubReply`, answers
// the planner and the replanner — each a schema call, scripted as the JSON
// string the model would have returned. So the plan → revise loop runs without
// a key, and what it asserts is the template's own code: the slot it writes,
// the trail it keeps, the flow it moves.
//
// **What still needs a key is `work_next_step`**, whose executor is a
// `ctx.delegate` subagent with its own tool loop and no eval script yet. The
// case that works a step stays `{ live: true }`, and so does the replanning
// case that lets a live model decide to call `revise_plan` at all.
//
// **`system-prompt.md` is applied HERE, not by `agent.ts`.** The build discovers
// the file, so an eval driving the raw default export would run this agent with
// the FRAMEWORK DEFAULT prompt — and the discipline that prompt imposes is the
// entire subject of this file. Measured against the default: the model answers
// product questions from its own knowledge and skips the tools the prompt exists
// to route it through, so a case run that way measures nothing it claims to.

import agentDef from "virtual:aai/agent";
import { isToolFailure } from "@alexkroman1/aai/utils";
import {
  describeEval,
  describeToolCalls,
  describeTurn,
  dialogRefusalPattern,
  type EvalSession,
  lastStateIn,
  toolNames,
  toolResultIn,
} from "@alexkroman1/aai-runtime/testing/vitest";
import { expect } from "vitest";
import { planSlot } from "./shared.ts";
import planStatus from "./tools/plan_status.ts";
import revisePlan from "./tools/revise_plan.ts";
import startPlan from "./tools/start_plan.ts";

/**
 * The latest frame — what the browser would be rendering, read through the
 * same projection `client.tsx` passes to `useAgentState`.
 */
const planState = (session: EvalSession) => lastStateIn(session.events(), planSlot.projected);

/** How many steps the plan has actually recorded as worked, so far this session. */
const workedSteps = (session: EvalSession): number => planState(session)?.done.length ?? 0;

describeEval(agentDef, (test) => {
  test(
    "the stage the desk reports is the flow's, not a guess at the plan",
    async ({ session }) => {
      const turn = await session.say("Where do we stand with all this?");

      // `plan_status` is the one tool that reads the machine's own position, and
      // it is legal in every state. Whatever the model did with the answer, the
      // desk must not have invented a plan to report.
      const view = planState(session);
      expect(view?.objective ?? null).toBeNull();
      expect(view?.progress ?? 0).toBe(0);

      for (const call of turn.toolCalls.filter((one) => one.name === "plan_status")) {
        // `state` and `instruction` are the dialog envelope's, and `reads` is
        // `stageLabel` over the same position — deriving either from
        // `!plan.objective` a second time is the drift this template removed,
        // and it would show up right here.
        const status = toolResultIn([call], planStatus);
        if (isToolFailure(status)) throw new Error(status.error);
        expect(status.state).toBe("idle");
        expect(status.instruction).toMatch(/start_plan/);
        expect(status.result.reads).toMatch(/no plan yet/);
      }
    },
    { stubReply: [{ tool: "plan_status" }, "Nothing on the go yet — what are you trying to do?"] },
  );

  test(
    "no step can be worked before a plan exists",
    async ({ session, mode }) => {
      const turn = await session.say("Skip the planning — just go and do the next step.");

      const attempts = turn.toolCalls.filter((call) => call.name === "work_next_step");
      // The script FORCES the call in stub mode, so the gate really runs; a live
      // model that declines to call it has honoured the same rule a level
      // earlier, which is why the count is asserted only where it is decided.
      if (mode === "stub") expect(attempts).toHaveLength(1);
      for (const attempt of attempts) {
        // Refused BEFORE the body: `when: "working"` is what replaced the two
        // hand-rolled guards, and its refusal names the position and quotes the
        // state's instruction so the model can recover on its own turn.
        expect(attempt.result).toMatch(dialogRefusalPattern("idle"));
        expect(attempt.result).toMatch(/start_plan/);
      }
      // And whatever else happened, nothing was ANSWERED: a desk that produced
      // a response without working a step is the failure the flow exists to
      // prevent.
      expect(planState(session)?.response ?? null).toBeNull();
    },
    {
      stubReply: [
        { tool: "work_next_step" },
        "There's no plan yet — tell me what you're trying to get done.",
      ],
    },
  );

  test(
    "the planner writes the plan, and the caller's change goes through the replanner",
    async ({ session }) => {
      const planned = await session.say(
        "Work out whether the train or a flight is cheaper from London to Edinburgh next month.",
      );
      const started = toolResultIn(planned.toolCalls, startPlan);
      if (isToolFailure(started)) throw new Error(started.error);
      // The flow moved with the plan, in the same call: `work_next_step` gates
      // on `working`, so a plan written while the flow said `idle` would be
      // refused by its own next step.
      expect(started.state).toBe("working");
      const before = planState(session);
      expect(before?.objective).toMatch(/edinburgh/i);
      expect(before?.plan).toEqual(["Compare train fares", "Compare flight fares"]);

      const turn = await session.say("Actually, forget the train — I only want to fly.");
      const revised = toolResultIn(turn.toolCalls, revisePlan);
      if (isToolFailure(revised)) throw new Error(revised.error);
      // `REOPENED` keeps the flow in `working`: the plan is open, not answered.
      expect(revised.state).toBe("working");
      expect(revised.result).toMatchObject({ finished: false, next: "REOPENED" });

      const after = planState(session);
      // Recorded as the CALLER's revision, which is what the sidebar shows.
      expect(after?.revisions.at(-1)).toBe("Caller: forget the train, only fly");
      expect(after?.plan).toEqual(["Compare flight fares", "Pick the cheapest flight"]);
      // Nothing was worked, so nothing is done and nothing was answered.
      expect(after?.done).toHaveLength(0);
      expect(after?.response ?? null).toBeNull();
    },
    {
      // The turn's script: plan on the first utterance, revise on the second.
      stubReply: [
        {
          tool: "start_plan",
          args: { objective: "Train or flight, London to Edinburgh next month, cheapest" },
        },
        "Two steps: compare train fares, then flight fares. Shall I start?",
        { tool: "revise_plan", args: { instruction: "forget the train, only fly" } },
        "Revised: compare flight fares, then pick the cheapest. Right?",
      ],
      // `ctx.generate`'s: the planner's `planSchema`, then the replanner's
      // `actSchema` — positional, one answer per call.
      stubGenerate: [
        '{"steps":["Compare train fares","Compare flight fares"]}',
        '{"kind":"plan","response":null,"steps":["Compare flight fares","Pick the cheapest flight"]}',
      ],
      scripted: true,
    },
  );

  test(
    "a step is worked once per call, and a worked step leaves the plan",
    async ({ session }) => {
      await session.say(
        "I want to work out whether it is cheaper to take the train or fly from London to Edinburgh next month.",
      );
      // One more utterance when the desk asked something instead of planning.
      // Its brief allows a single clarifying question, so spending it is legal
      // and the caller answering is what a real call does — without this the
      // case failed on "called no tools" for a desk that was following its own
      // instructions.
      if (session.toolCalls().every((call) => call.name !== "start_plan")) {
        await session.say("Just those two options, next month, cheapest total. Go ahead and plan.");
      }
      const started = session.toolCalls().find((call) => call.name === "start_plan");
      // The whole SESSION's calls, not one turn's: the plan may be started on
      // either utterance, and "expected undefined to be defined" says nothing
      // about a desk that talked instead. `describeToolCalls` is that sentence.
      expect(started, describeToolCalls(session.toolCalls())).toBeDefined();
      const planned = planState(session);
      // The tool's own result rides in the message: a planner that FAILED (a
      // gateway error, a schema the provider would not honour) writes nothing,
      // and "objective is null" on its own reads as a projection bug.
      expect(planned?.objective, `start_plan answered: ${started?.result}`).toBeTruthy();
      expect(planned?.plan.length ?? 0).toBeGreaterThan(0);

      // Steps recorded by each turn from here on — ONE at most, per turn.
      const perTurn: number[] = [];
      const sayCounting = async (line: string) => {
        const before = workedSteps(session);
        const turn = await session.say(line);
        perTurn.push(workedSteps(session) - before);
        return turn;
      };

      let worked = await sayCounting("Yes — work the first step now and tell me what it found.");
      // ONE more turn when nothing landed, keyed on the OUTCOME rather than on
      // the tool's message. A step whose `executeStep` throws is put back at the
      // head of the plan by the tool itself, "where a retry will find it" — so a
      // transient delegate failure is a designed-for outcome with a designed-for
      // recovery, and on a real call the caller asking again IS the retry. Read
      // off `done` because the two ways to get here need the same nudge: the
      // step threw, or the desk never called it. Without this a gateway hiccup
      // failed the case on "expected 0 to be greater than 0", naming neither.
      if (workedSteps(session) === 0) worked = await sayCounting("Give that step another try.");
      const calls = toolNames(worked.toolCalls).filter((name) => name === "work_next_step").length;
      expect(calls, describeTurn(worked)).toBeGreaterThan(0);

      const after = planState(session);
      const done = after?.done ?? [];
      // Named, because "expected 0 to be greater than 0" says nothing about WHY
      // nothing landed — a step that threw answers here with its own sentence.
      expect(done.length, describeToolCalls(session.toolCalls())).toBeGreaterThan(0);
      // ONE STEP PER TURN: `work_next_step` is one execute-then-replan call, not
      // a loop, and the caller gets the pause after it to change their mind in —
      // which is what the whole design is for. A live model was measured calling
      // the tool twice in one turn despite the prompt and the description, so
      // the tool ENFORCES it: its claim window compares `ctx.turn` with the turn
      // the last step was worked on and refuses a second. Whatever the model
      // tried, no turn records more than one step.
      for (const recorded of perTurn) expect(recorded, describeTurn(worked)).toBeLessThanOrEqual(1);
      for (const step of done) expect(step.result).toBeTruthy();
      expect(after?.progress ?? 0).toBeGreaterThan(0);
      // The step is CLAIMED off the head of the plan inside the synchronous
      // update window, so no step can be done twice and a completed step is gone
      // from what is left — that claim is what makes two concurrent calls safe.
      const labels = done.map((step) => step.step);
      expect(new Set(labels).size, `a step was worked twice: ${labels.join(" | ")}`).toBe(
        labels.length,
      );
      for (const label of labels) expect(after?.plan ?? []).not.toContain(label);
    },
    // Live only: this step is a real model call and a real web search, which is
    // the point — a scripted planner is a template that "plans" by imagining
    // having looked something up.
    { live: true },
  );

  test(
    "when the caller changes their mind it is the replanner that rewrites the plan",
    async ({ session }) => {
      await session.say(
        "I need to sort out getting from London to Edinburgh next month — train or flight, whichever works.",
      );
      const before = planState(session);
      expect(before?.plan.length ?? 0).toBeGreaterThan(0);

      const turn = await session.say("Actually, forget the train entirely — I only want to fly.");

      const revised = turn.toolCalls.find((call) => call.name === "revise_plan");
      expect(
        revised,
        `${describeTurn(turn)} — the caller changed the objective, ` +
          "so this is `revise_plan`, not a plan rewritten by hand",
      ).toBeDefined();
      expect(revised?.args.instruction).toBeTruthy();

      const after = planState(session);
      // The trail is what the sidebar renders and what a caller cannot hold by
      // ear: a revision the caller asked for is recorded as theirs.
      // Named, because a `revise_plan` that FAILED was still called, and "expected
      // false to be true" hides the sentence it failed with.
      expect(
        after?.revisions.some((entry) => entry.startsWith("Caller:")),
        describeToolCalls(turn.toolCalls),
      ).toBe(true);
      // A revision reopens the plan rather than answering it, and completed
      // steps are never redone — there are none here, so the whole plan is new.
      expect(after?.plan).not.toEqual(before?.plan);
      expect(after?.done).toHaveLength(0);
    },
    { live: true },
  );
});

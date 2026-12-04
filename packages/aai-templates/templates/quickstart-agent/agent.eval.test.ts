import agentDef from "virtual:aai/agent";
// An EVAL: does the agent actually behave? Run it with `aai eval`.
//
// A test asserts about the config (see agent.test.ts — it never calls a model).
// An eval drives the real thing: a real session, the real tool executor, the
// real event stream, with only the microphone and the speaker faked.
//
// `describeEval` picks the model for you and says which it picked:
//
//   * with a provider key — a LIVE model. This spends tokens, takes a few
//     seconds a case, and is a NOISY instrument: a model is probabilistic, so
//     one failure is a question, not a verdict. Re-run before believing either
//     answer.
//   * without one — a SCRIPTED model answering each case's `stubReply`. The
//     agent, the session and this file all really run, so what it proves is
//     that the wiring works. It proves nothing about what the agent SAYS.
//
// What no eval here can see: anything below the audio boundary — where the
// agent decides you stopped talking, how it handles being interrupted, whether
// two sentences merged into one turn. Those need real paced audio.
import { isToolFailure } from "@alexkroman1/aai/utils";
import {
  describeEval,
  errorsIn,
  evalNetwork,
  evalSimulation,
  toolNames,
  toolResultIn,
} from "@alexkroman1/aai-runtime/testing/vitest";
import { expect } from "vitest";
import getWeather from "./tools/get_weather.ts";

/**
 * wttr.in, faked: what the agent's one tool reaches, answered here instead.
 *
 * Every request a case makes goes through this network, LIVE or scripted, and
 * one it does not route is REFUSED rather than sent — so the weather an
 * assertion reads is the weather written below, not whatever Denver has today,
 * and a CI run never waits on a third party. (The live model's own traffic is
 * the one thing that passes through, and `describeEval` works that out.) A
 * factory, so every case and every `AAI_EVAL_REPEAT` repeat gets a fresh log.
 */
const network = () =>
  evalNetwork({
    routes: {
      "wttr.in": () => ({
        current_condition: [{ temp_F: "54", weatherDesc: [{ value: "Clear" }] }],
      }),
    },
  });

describeEval(
  agentDef,
  (test) => {
    test(
      "answers a question in its own voice",
      async ({ session }) => {
        // `say()` hands back THAT turn, so the claim is about the reply to this
        // question — not about everything said so far, which already includes
        // the agent's greeting.
        const turn = await session.say("What is the capital of France?");

        expect(turn.completed).toBe(true);
        expect(turn.text).toMatch(/paris/i);
        // The agent's one tool looks up WEATHER, so reaching for it here would
        // be a real finding — not "this agent has no tools", which is what this
        // line used to say and stopped being true the day it got one.
        expect(turn.toolCalls).toEqual([]);
      },
      { stubReply: "Paris is the capital of France." },
    );

    test(
      "reaches for the tool that is only a FILE",
      async ({ session, network }) => {
        const turn = await session.say("What's the weather in Denver?");

        // The claim the quickstart makes about this project: `get_weather` is a
        // file in `tools/` that nothing imports and nothing registers, and this
        // is the case that would notice if the directory went missing — a
        // scripted run still boots the agent and still executes the tool a
        // script names, so it checks the wiring even with no key set.
        expect(toolNames(turn.toolCalls)).toEqual(["get_weather"]);
        expect(turn.text).toMatch(/denver/i);
        // The tool really runs, against the faked wttr.in above — once, and
        // nothing else was reached for. So what it ANSWERED is known, and is
        // the narrowing `get_weather` does: two fields, renamed.
        expect(network.calls("wttr.in")).toHaveLength(1);
        network.expectNothingRefused();
        expect(toolResultIn(turn.toolCalls, getWeather)).toEqual({
          city: "Denver",
          tempF: "54",
          conditions: "Clear",
        });
      },
      {
        stubReply: [
          { tool: "get_weather", args: { city: "Denver" } },
          "It's 54 degrees and clear in Denver.",
        ],
      },
    );

    test(
      "a weather service that is down is apologized for, not an error",
      async ({ session, mode }) => {
        const turn = await session.say("What's the weather in Denver?");

        // `get_weather` RETURNS the failure rather than throwing it, so the turn
        // goes on: the model reads the `{ error }`, and the tool's
        // `messages.failed` hint tells it to apologize and offer to retry.
        expect(isToolFailure(toolResultIn(turn.toolCalls, getWeather))).toBe(true);
        expect(turn.completed).toBe(true);
        expect(errorsIn(session.events())).toEqual([]);
        // The apology's wording is the script's in a keyless run; a live model
        // says it its own way, which the two lines above already hold it to.
        if (mode === "stub") expect(turn.text).toMatch(/sorry/i);
      },
      {
        stubReply: [
          { tool: "get_weather", args: { city: "Denver" } },
          "Sorry, the weather service isn't answering right now. Want me to try again?",
        ],
        // This case's own wttr.in, over the suite's: an outage.
        network: () =>
          evalNetwork({
            routes: { "wttr.in": () => new Response("Service Unavailable", { status: 503 }) },
          }),
      },
    );

    test(
      "keeps the thread across two turns",
      async ({ session }) => {
        await session.say("My name is Sam.");
        const turn = await session.say("What did I say my name was?");

        expect(turn.text).toMatch(/sam/i);
        // Over the whole SESSION, greeting included: a failure prints the error
        // events themselves, where a boolean printed "expected true to be false".
        expect(errorsIn(session.events())).toEqual([]);
      },
      // One reply per turn: the second is the one under test, and a stub that
      // answered the first would fail the case it is supposed to let run.
      { stubReply: ["Nice to meet you, Sam.", "You said your name was Sam."] },
    );

    test(
      "a simulated caller gets a forecast, and a judge grades the call",
      async ({ session, mode }) => {
        // The caller and the judge come from `evalSimulation`, built over this
        // case's own session and mode. In a keyless run all three models are
        // scripted: the agent's replies (`stubReply` below), the caller's lines
        // (ending on `end_call`) and the judge's rulings. That checks the loop
        // is wired; it grades nothing, and the verdict says so.
        const { simulate, judge } = evalSimulation({
          agent: agentDef,
          mode,
          target: session,
          stubCaller: [
            "Hi, do I need an umbrella in Seattle today?",
            { tool: "end_call", args: { reason: "got the forecast" } },
          ],
        });

        // A SECOND model plays the caller: it is told who it is and what it
        // wants, reads each reply, answers it, and hangs up with `end_call` once
        // it has what it came for. Nobody scripted these lines — which is the
        // point: the caller that gives its city only when asked is the one a
        // scripted case never writes.
        const call = await simulate({
          persona: "a friendly commuter on a phone, who answers in short sentences",
          // "Ask … in so many words": a short-sentence caller told only to FIND
          // OUT answered the greeting's "which city?" with "Seattle.", heard a
          // clear forecast and hung up — and the judge then graded the agent on a
          // question nobody had said out loud.
          goal: "ask, in so many words, whether you need an umbrella in Seattle today",
        });

        // The call ending on the caller's terms is the first thing to know: a
        // call that ran out of turns usually means the goal was never met.
        expect(call.endedBy, call.transcript()).toBe("caller");
        expect(call.metrics.toolCallCounts.get_weather ?? 0).toBeGreaterThan(0);

        // What deterministic readers cannot see — whether the answer MEANT
        // anything — goes to a model-graded judge, one ruling per criterion.
        // A judge is a noisy instrument: run it under AAI_EVAL_REPEAT and read
        // the spread before trusting one verdict.
        const verdict = await judge(call, [
          "The agent looked up the weather before answering.",
          "The agent's answer says whether an umbrella is needed.",
        ]);
        expect(verdict.pass, verdict.explain()).toBe(true);
      },
      {
        stubReply: [
          { tool: "get_weather", args: { city: "Seattle" } },
          "It's raining in Seattle, so bring an umbrella.",
        ],
      },
    );
  },
  { network },
);

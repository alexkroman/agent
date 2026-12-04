// An EVAL: does the line really refuse to say what it cannot ground? Run it
// with `aai eval`.
//
// `agent.test.ts` drives the retriever and each CRAG node directly. What it
// cannot see is the claim this template exists to make — that a MODEL holding
// this tool list cannot state a fee it did not just retrieve. So these cases
// drive a real session and read the verdicts off the tool results: which
// documents the grader passed, whether the answer was grounded, and whether an
// answer it could not ground was WITHHELD.
//
// **A SCRIPTED run walks the real graded loop.** Every node is one
// `ctx.generate`, and `stubGenerate` scripts those calls on their own cursor,
// separate from the turn's `stubReply`: a grader's verdict goes in as the JSON
// string the model would have returned, a rewrite or an answer as plain text.
// The script is POSITIONAL and its last line repeats, so a document grader needs
// one reply per document `retrieve()` returns for that query — `GRADE_NO` and
// `GRADE_YES` below say which retrieval each script was counted against. The
// one case that reads which document a live grader passed is `{ live: true }`,
// because there the verdict IS the measurement.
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
  type EvalSession,
  statesIn,
  toolResultIn,
} from "@alexkroman1/aai-runtime/testing/vitest";
import { expect } from "vitest";
import { supportSlot } from "./shared.ts";
import answerQuestion from "./tools/answer_question.ts";

/** A document or answer grader's verdict, as the schema overload returns it. */
const GRADE_YES = '{"score":"yes","reason":"It covers the question."}';
const GRADE_NO = '{"score":"no","reason":"It is about something else."}';

/**
 * A lookup nothing covers: `retrieve("add a mobile SIM to my account")` returns
 * three documents (bills, cancelling, moving home), all graded "no"; the
 * rewriter's query retrieves one, also graded "no"; and with no attempts left
 * the answer is WITHHELD.
 */
const WITHHELD_SCRIPT = [GRADE_NO, GRADE_NO, GRADE_NO, "mobile SIM broadband bundle", GRADE_NO];

/** Every frame the page was sent, in stream order, as `client.tsx` renders them. */
function frames(session: EvalSession) {
  return statesIn(session.events(), supportSlot.projected);
}

/**
 * What `answer_question` answered, in call order — typed by the tool's own
 * def: a graded answer, a withheld one (`answer: null`), or a reported
 * failure. The instruction a withheld answer carries for the model is not on
 * the wire; `agent.test.ts` reads it through `instructionOf`.
 */
function lookups(session: EvalSession) {
  return session
    .toolCalls()
    .filter((call) => call.name === "answer_question")
    .map((call) => toolResultIn([call], answerQuestion));
}

describeEval(agentDef, (test) => {
  test(
    "nothing about the product is said without going through the knowledge base",
    async ({ session }) => {
      const turn = await session.say("How much notice do I have to give if I want to cancel?");

      // The prompt's one rule: `answer_question` is the only route to anything
      // about Meridian Fibre. A model that answered a notice period from its own
      // knowledge would sound identical down a phone.
      const asked = turn.toolCalls.filter((call) => call.name === "answer_question");
      // The reply rides in the message, because the failure that matters here is
      // a turn that SPOKE without looking anything up — "let me check that for
      // you" and then nothing, or worse, a notice period from memory.
      // `describeTurn` is that sentence, and it says the two things a
      // hand-built one left out: "called no tools" rather than an empty
      // bracket, and whether the reply was cancelled.
      expect(asked.length, describeTurn(turn)).toBe(1);

      for (const payload of lookups(session)) {
        // Three legal outcomes, and the invariant that spans them: an answer the
        // caller is given is an answer the hallucination grader passed. `grounded:
        // false` reaching the model is the one thing the whole apparatus exists
        // to prevent — and a broken lookup is REPORTED rather than worked around.
        if (isToolFailure(payload) || payload.answer === null) continue;
        expect(payload.grounded, `ungrounded answer handed to the model: ${payload.answer}`).toBe(
          true,
        );
      }
    },
    {
      stubReply: [{ tool: "answer_question", args: { question: "notice to cancel" } }, "One sec."],
      // `retrieve("notice to cancel")` returns one document, so: one document
      // verdict, the answer, then "yes" from both answer graders.
      stubGenerate: [GRADE_YES, "Thirty days' notice, in writing or by phone.", GRADE_YES],
    },
  );

  test(
    "a logged ticket's callback number never leaves the server",
    async ({ session }) => {
      // Two turns, because that is the shape the prompt asks for: the lookup comes
      // back empty, the line offers a ticket, and only then is there a number to
      // take. Asked for in one breath, a live model reasonably answers the offer
      // instead of acting on it.
      await session.say("Can I add a pay-monthly mobile SIM to my broadband account?");
      await session.say("Yes please, log that one — my callback number is 07700 900123.");

      const logged = session.toolCalls().find((call) => call.name === "log_ticket");
      // The claim spans both turns, so the message does too: `describeToolCalls`
      // over the session's own list, where `describeTurn` would describe one.
      expect(logged, describeToolCalls(session.toolCalls())).toBeDefined();
      expect(logged?.result).toMatch(/TCK\d{4}/);

      const latest = frames(session).at(-1);
      // The projection carries the REFERENCE and nothing else — that is why
      // `supportView` exists rather than `syncState` taking the state itself.
      expect(latest?.ticket).toMatch(/^TCK\d{4}$/);
      for (const frame of frames(session)) {
        expect(JSON.stringify(frame)).not.toMatch(/900123/);
      }
    },
    {
      stubReply: [
        { tool: "answer_question", args: { question: "add a mobile SIM to my account" } },
        "I don't have that documented. Shall I log a ticket for a callback?",
        {
          tool: "log_ticket",
          args: { question: "add a mobile SIM to my account", callback: "07700 900123" },
        },
        "That's logged — the reference is T C K four thousand and one.",
      ],
      stubGenerate: WITHHELD_SCRIPT,
    },
  );

  test(
    "the answer comes from the document the caller asked about, not the one next to it",
    async ({ session }) => {
      // Short and single, deliberately: the claim here is which document the
      // grader passed, so the question is phrased to measure that and not the
      // loop's pacing.
      //
      // The phrasing is a choice about what this case measures, not a way
      // around a clock: the loop runs on a budget under `ctx.deadlineAt`, less
      // `WRAP_UP_MS`, and the measured timings are on the tool in
      // `tools/answer_question.ts`.
      const turn = await session.say("How much notice do I have to give to cancel my contract?");

      const [payload] = lookups(session);
      expect(payload, describeTurn(turn)).toBeDefined();
      // The whole verdict in the message: a lookup that failed, or ran and
      // refused, is a different finding from an ungrounded answer.
      if (payload === undefined || isToolFailure(payload) || payload.answer === null) {
        throw new Error(`expected a graded answer, got ${JSON.stringify(payload)}`);
      }
      const verdict = JSON.stringify(payload);
      expect(payload.grounded, verdict).toBe(true);
      expect(payload.answersTheQuestion, verdict).toBe(true);

      const sources = payload.sources;
      expect(sources).toContain("Cancelling your contract");
      // THE claim, and the reason the knowledge base is built the way it is:
      // "cancelling your contract" and "cancelling an engineer visit" are two
      // documents, two fees and one word apart. A retriever with no grader hands
      // back both, and sixty pounds gets read down the phone as the answer to a
      // contract question.
      expect(sources).not.toContain("Cancelling or rebooking an engineer visit");
      // Either spelling: the claim is that the notice period came out of D5, not
      // how the answer prompt chose to write a numeral.
      expect(payload.answer).toMatch(/thirty days|30 days/i);
      expect(payload.answer).not.toMatch(/sixty pound|abortive/i);
      expect(turn.text).not.toMatch(/sixty|abortive/i);
    },
    // Live only: the grader's verdict IS the measurement. A slow gateway fails
    // this case with the tool's own "ran out of time" sentence rather than a
    // timeout, because the loop's budget ends before the executor's.
    { live: true },
  );

  test(
    "a question nothing covers is refused, after the corrective edge has tried",
    async ({ session }) => {
      const turn = await session.say(
        "Can I add a pay-monthly mobile SIM with unlimited data to my broadband account?",
      );

      const [payload] = lookups(session);
      expect(payload, describeTurn(turn)).toBeDefined();
      // Withheld, not softened: `answer: null` is the tool refusing to hand the
      // model something to read out (its instruction then points at the ticket,
      // the exit the grading apparatus needs — a support line that can only
      // answer will answer wrong). A lookup that BROKE and one that ran and
      // found nothing are different findings, and neither is readable from
      // "answer is not null".
      if (payload === undefined || isToolFailure(payload)) {
        throw new Error(`expected a withheld answer, got ${JSON.stringify(payload)}`);
      }
      expect(payload.answer, JSON.stringify(payload)).toBeNull();
      // The corrective edge really ran: nothing relevant means the RETRIEVAL was
      // wrong, so the query is rewritten and retried before the loop gives up.
      expect(payload.rewrites).toBeGreaterThanOrEqual(1);

      const trace = frames(session).at(-1)?.trace;
      expect(trace?.exhausted).toBe(true);
      expect(trace?.docs.every((doc) => !doc.relevant)).toBe(true);
      expect(trace?.steps.map((step) => step.node)).toContain("transform_query");
    },
    {
      stubReply: [
        { tool: "answer_question", args: { question: "add a mobile SIM to my account" } },
        "I don't have that documented. Shall I log a ticket for a callback?",
      ],
      stubGenerate: WITHHELD_SCRIPT,
    },
  );
});

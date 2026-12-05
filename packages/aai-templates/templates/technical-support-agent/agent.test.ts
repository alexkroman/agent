import agentDef from "virtual:aai/agent";
import {
  instructionOf,
  type TelephonyAccess,
  type TelephonyCarrier,
  type ToolContext,
} from "@alexkroman1/aai";
import { isToolFailure } from "@alexkroman1/aai/utils";
import {
  createToolContext,
  expectSlotContract,
  expectToolOk,
  type StubGenerateRoute,
  stubGenerate,
  type TestToolContext,
} from "@alexkroman1/aai-runtime/testing";
import { describeAgent } from "@alexkroman1/aai-runtime/testing/vitest";
import { describe, expect, test } from "vitest";
import { retrieve } from "./knowledge.ts";
import { MAX_ATTEMPTS, runCorrectiveRag } from "./procedure.ts";
import {
  ANSWER_SYSTEM,
  ANSWERS_SYSTEM,
  DOC_GRADER_SYSTEM,
  GROUNDED_SYSTEM,
  REWRITE_SYSTEM,
} from "./prompts.ts";
import { supportSlot } from "./shared.ts";
/** The tool FILES themselves: a file's default export is the very object
 *  `agentDef` registers under its name, and handing it to `run` is what
 *  types the call's arguments and its result. */
import answerQuestion from "./tools/answer_question.ts";
import logTicket from "./tools/log_ticket.ts";

// ─── A scripted model ────────────────────────────────────────────────────────
//
// Every node in the graph is one `ctx.generate` call, and each call is
// identified by the system prompt it carries — so a fake that switches on
// `options.system` can drive the graph down any path, deterministically, with
// no model and no network. `calls` is the transcript, which is what the routing
// assertions read: the point of these tests is WHICH nodes ran, not what a
// model would have said.

interface Script {
  /** Whether the grader passes a document, per retrieval attempt (1-based). */
  relevant?: (docId: string, attempt: number) => boolean;
  /** What `transform_query` rewrites to. */
  rewrite?: string;
  /** Answers, consumed one per `generate` node. */
  answers?: string[];
  /** Verdicts, consumed one per grader call. Default: pass. */
  grounded?: ("yes" | "no")[];
  useful?: ("yes" | "no")[];
}

function scriptedModel(script: Script = {}) {
  // The NODE transcript, which is this template's own and is why the routes
  // below are functions: `stubGenerate` records the calls, and what these
  // assertions need is the graph's node names, labelled with their verdicts.
  const calls: string[] = [];
  let attempt = 1;
  const answers = [...(script.answers ?? [])];
  const grounded = [...(script.grounded ?? [])];
  const useful = [...(script.useful ?? [])];

  /**
   * One of the two GENERATION graders, which differ only in their queue and the
   * node they record.
   *
   * `StubGenerateRoute` is what one entry of the table below is, and naming it
   * is the check worth having here: a route may answer a bare string — right
   * for the free-text nodes, and for a grader it would leave the schema
   * overload with no `object` to read, which is the one failure a stub of a
   * `ctx.generate({ schema })` can produce.
   */
  const verdictRoute =
    (node: string, queue: ("yes" | "no")[], reason: string): StubGenerateRoute =>
    () => {
      const verdict = queue.shift() ?? "yes";
      calls.push(`${node}:${verdict}`);
      return { object: { score: verdict, reason } };
    };

  const { generate } = stubGenerate({
    routes: {
      [DOC_GRADER_SYSTEM]: (call) => {
        const id = /\[(D\d+)\]/.exec(call.prompt)?.[1] ?? "?";
        calls.push(`grade_documents:${id}`);
        const pass = script.relevant ? script.relevant(id, attempt) : true;
        return { object: { score: pass ? "yes" : "no", reason: `graded ${id}` } };
      },
      [REWRITE_SYSTEM]: () => {
        calls.push("transform_query");
        attempt++;
        return script.rewrite ?? "rewritten query";
      },
      [ANSWER_SYSTEM]: () => {
        calls.push("generate");
        return answers.shift() ?? "The documented answer.";
      },
      [GROUNDED_SYSTEM]: verdictRoute(
        "grade_generation_v_documents",
        grounded,
        "not in the documents",
      ),
      [ANSWERS_SYSTEM]: verdictRoute(
        "grade_generation_v_question",
        useful,
        "answers something else",
      ),
    },
  });

  return { generate, calls };
}

/**
 * A tool context wired to a scripted model — the pair every tool case needs.
 *
 * `TestToolContext` is the SDK's `ToolContext` plus the `sent` log, and naming
 * it is what lets this hand one value back where a case was destructuring a
 * `{ generate }` only to feed it straight into `createToolContext`. The
 * isolation case below deliberately does NOT use it: its claim is two contexts
 * over ONE model, which is the pair this collapses.
 */
function supportContext(script: Script): TestToolContext {
  return createToolContext({ generate: scriptedModel(script).generate });
}

/** Node names without the per-call suffix, for sequence assertions. */
function nodes(calls: string[]): string[] {
  return calls.map((call) => call.split(":")[0] ?? call);
}

/** The same sequence with consecutive repeats collapsed — `grade_documents`
 *  runs once per retrieved document, and the count is `RETRIEVE_K`'s business
 *  rather than the routing's. */
function phases(calls: string[]): string[] {
  return nodes(calls).filter((node, index, all) => node !== all[index - 1]);
}

describeAgent(agentDef, (run) => {
  // ─── 1. The retriever ────────────────────────────────────────────────────────

  describe("retrieval (knowledge.ts)", () => {
    test("ranks the document a caller's words actually point at", () => {
      expect(retrieve("my broadband light is red")[0]?.doc.id).toBe("D1");
      expect(retrieve("nobody was home for the engineer")[0]?.doc.id).toBe("D6");
    });

    test("and gets the neighbouring document first often enough to need a grader", () => {
      // "what does it cost to leave my contract early" ranks D7 (moving home,
      // which mentions the contract AND the early exit fee) above D5, the
      // document that actually answers it. Both come back, which is what makes
      // the run recoverable — the document grader is the node that stops the
      // neighbour being spoken as the answer, and this is the retrieval it is
      // grading.
      const ranked = retrieve("what does it cost to leave my contract early").map(
        (one) => one.doc.id,
      );
      expect(ranked[0]).toBe("D7");
      expect(ranked).toContain("D5");
    });

    test("returns nothing for a query with no content words", () => {
      // Every term is a stopword, so there is nothing to rank — which the graph
      // treats as a failed retrieval rather than as an empty knowledge base.
      expect(retrieve("what about the one that you have")).toEqual([]);
    });

    test("a question phrased the way a caller speaks misses, which is the case the rewrite exists for", () => {
      // The bait for the whole template: no document contains "dying", so lexical
      // retrieval cannot reach D10 until `transform_query` supplies the words a
      // document about it would use.
      const spoken = retrieve("my internet keeps dying at night").map((one) => one.doc.id);
      expect(spoken).not.toContain("D10");
      expect(retrieve("evening slowdown congestion peak time")[0]?.doc.id).toBe("D10");
    });
  });

  // ─── 2. The graph's routing ──────────────────────────────────────────────────

  describe("corrective-RAG graph", () => {
    test("the straight path grades, answers, and checks the answer twice", async () => {
      const { generate, calls } = scriptedModel({
        relevant: (id) => id === "D2",
        answers: ["Power the hub off at the wall for thirty seconds."],
      });
      const trace = await runCorrectiveRag(generate, "how do I reboot the hub");

      expect(phases(calls)).toEqual([
        "grade_documents",
        "generate",
        "grade_generation_v_documents",
        "grade_generation_v_question",
      ]);
      expect(trace.answer).toContain("thirty seconds");
      expect(trace.grounded).toBe(true);
      expect(trace.useful).toBe(true);
      expect(trace.rewrites).toBe(0);
      expect(trace.exhausted).toBe(false);
      expect(trace.docs.filter((doc) => doc.relevant).map((doc) => doc.id)).toEqual(["D2"]);
    });

    test("nothing relevant rewrites the query and retries — the corrective edge", async () => {
      const { generate, calls } = scriptedModel({
        // First retrieval is graded useless; after the rewrite everything passes.
        relevant: (_id, attempt) => attempt > 1,
        rewrite: "evening slowdown congestion peak time",
        answers: ["There is no traffic management, so evening slowdowns are local."],
      });
      const trace = await runCorrectiveRag(generate, "my internet keeps dying at night");

      expect(calls.filter((call) => call === "transform_query")).toHaveLength(1);
      expect(trace.rewrites).toBe(1);
      expect(trace.query).toBe("evening slowdown congestion peak time");
      expect(trace.answer).toContain("traffic management");
      // The trace names the nodes the way their graph does, which is what the
      // sidebar renders.
      expect(trace.steps.map((entry) => entry.node)).toContain("transform_query");
    });

    test("a caller question nothing covers ends exhausted, with no answer", async () => {
      const { generate, calls } = scriptedModel({ relevant: () => false });
      const trace = await runCorrectiveRag(generate, "can I get a landline installed");

      expect(trace.answer).toBeNull();
      expect(trace.exhausted).toBe(true);
      expect(trace.rewrites).toBe(MAX_ATTEMPTS - 1);
      // It never reached the answer node: nothing was graded relevant to answer
      // FROM, which is the whole point of grading before generating.
      expect(nodes(calls)).not.toContain("generate");
    });

    test("an ungrounded answer is regenerated once and then withheld", async () => {
      const { generate, calls } = scriptedModel({
        relevant: (id) => id === "D5",
        answers: ["The exit fee is nine months.", "The exit fee is still nine months."],
        grounded: ["no", "no"],
      });
      const trace = await runCorrectiveRag(generate, "what is the early exit fee");

      expect(calls.filter((call) => call === "generate")).toHaveLength(2);
      // Withheld rather than spoken with a caveat: an answer the grader says is
      // not in the documents is the one thing a support line must never say.
      expect(trace.answer).toBeNull();
      expect(trace.grounded).toBe(false);
      expect(trace.exhausted).toBe(true);
      expect(nodes(calls)).not.toContain("grade_generation_v_question");
    });

    test("a grounded but beside-the-point answer rewrites once, then is returned with its verdict", async () => {
      const { generate } = scriptedModel({
        relevant: () => true,
        useful: ["no", "no"],
        // The rewrite has to retrieve something, or the second attempt ends in
        // the no-documents branch instead of the one under test.
        rewrite: "direct debit bill payment date",
        answers: ["Bills go out on the first.", "Bills go out on the first."],
      });
      const trace = await runCorrectiveRag(
        generate,
        "when will my money actually leave my account",
      );

      expect(trace.rewrites).toBe(1);
      expect(trace.useful).toBe(false);
      expect(trace.exhausted).toBe(true);
      // Still returned: it is grounded, and the tool tells the model to offer a
      // ticket alongside it rather than to withhold it.
      expect(trace.answer).toBe("Bills go out on the first.");
    });
  });

  // ─── 3. The tools ────────────────────────────────────────────────────────────

  describe("answer_question", () => {
    test("hands back the answer, its sources and its verdicts, and records the trace", async () => {
      const ctx = supportContext({
        relevant: (id) => id === "D8",
        answers: ["Area outages are on the status page, and rebooting will not help."],
      });
      const result = expectToolOk(
        await run(answerQuestion, { question: "is there an outage" }, ctx),
      );
      // `answer_question` has two legal outcomes past a refusal; this case is
      // about the graded one, and the null check is what narrows to it.
      if (result.answer === null) throw new Error("expected a graded answer");

      expect(result.answer).toContain("status page");
      expect(result.sources).toEqual(["Checking for an outage in your area"]);
      expect(result.grounded).toBe(true);
      expect(result.answersTheQuestion).toBe(true);
      // A clean answer carries no instruction; only an exhausted one does.
      expect(instructionOf(result)).toBeUndefined();

      const state = supportSlot.get(ctx);
      expect(state.asked).toEqual(["is there an outage"]);
      expect(state.trace?.answer).toBe(result.answer);
    });

    test("with nothing grounded it returns no answer and points at the ticket", async () => {
      const ctx = supportContext({ relevant: () => false });
      const result = expectToolOk(
        await run(answerQuestion, { question: "do you sell phones" }, ctx),
      );
      expect(result.answer).toBeNull();
      // What the model is told to DO rides as the result's instruction.
      expect(instructionOf(result)).toContain("log_ticket");
    });

    test("a broken model call is reported rather than thrown at the turn", async () => {
      // ctx.generate rejecting is the default `createToolContext` gives — a bad
      // key in production looks the same from here.
      const ctx = createToolContext({});
      const result = await run(answerQuestion, { question: "anything" }, ctx);
      if (!isToolFailure(result))
        throw new Error(`expected a refusal, got ${JSON.stringify(result)}`);
      expect(result.error).toContain("knowledge base lookup failed");
      // A failed `prepare` opens no window: nothing was asked, nothing recorded.
      expect(supportSlot.get(ctx).asked).toEqual([]);
    });

    test("a barge-in before the lookup finishes says it was cut short, not that it timed out", async () => {
      // An already-aborted `ctx.signal` is a caller who interrupted: the
      // procedure refuses to start, and the tool must tell the model to offer
      // to look again — not that the knowledge base was slow.
      const controller = new AbortController();
      controller.abort();
      const ctx = createToolContext({
        generate: scriptedModel().generate,
        signal: controller.signal,
      });
      const result = await run(answerQuestion, { question: "is there an outage" }, ctx);
      if (!isToolFailure(result))
        throw new Error(`expected a refusal, got ${JSON.stringify(result)}`);
      expect(result.error).toContain("cut short");
      expect(result.error).toContain("log_ticket");
      expect(result.error).not.toContain("ran out of time");
      expect(result.error).not.toContain("knowledge base lookup failed");
      expect(supportSlot.get(ctx).asked).toEqual([]);
    });

    // Pins three things: the budget's exit gets the "ran out of time" sentence
    // (not the barge-in one, since `ctx.signal` never aborted); the budget is
    // read off `ctx.now()` — pinned an hour ahead of the wall clock, so a
    // `Date.now()` read would leave an hour of budget and the case would time
    // out; and the tool's 2s wrap-up margin is subtracted — `deadlineAt` is
    // exactly that margin ahead, so the budget is 0, and without the margin it
    // would be 2s, past this case's 1s timeout. A model that never answers
    // makes the budget the ONLY way out, so the outcome does not depend on
    // timer ordering (and no fake timers: `AbortSignal.timeout` ignores them).
    test("a lookup that outlives its budget says it ran out of time, and does not answer", async () => {
      const pinnedNow = Date.now() + 60 * 60 * 1000;
      const neverAnswers: ToolContext["generate"] = () => new Promise<never>(() => {});
      const ctx = createToolContext({
        generate: neverAnswers,
        now: () => pinnedNow,
        deadlineAt: pinnedNow + 2000,
      });
      const result = await run(answerQuestion, { question: "is there an outage" }, ctx);
      if (!isToolFailure(result))
        throw new Error(`expected a refusal, got ${JSON.stringify(result)}`);
      expect(result.error).toContain("ran out of time");
      expect(result.error).toContain("log_ticket");
      expect(result.error).toContain("Do not answer from your own knowledge");
      expect(result.error).not.toContain("cut short");
      expect(supportSlot.get(ctx).asked).toEqual([]);
    }, 1000);
  });

  describe("the support slot", () => {
    test("is per session, projects its default, and bounds the asked list at the cap it declares", () => {
      // `asked` rides in every `syncState` frame, so an unbounded one is a call
      // that grows its own state forever; the bound is `caps` on the SLOT, so it
      // holds for whatever path wrote.
      expectSlotContract(supportSlot, {
        write: (state) => {
          state.asked.push("question 1");
        },
      });
    });
  });

  describe("log_ticket", () => {
    test("logs a reference and keeps the callback number off the wire", async () => {
      const ctx = createToolContext({});
      const logged = expectToolOk(
        await run(logTicket, { question: "landline install", callback: "07700 900123" }, ctx),
      );
      expect(logged.reference).toBe("TCK4001");
      expect(instructionOf(logged)).toContain("Read the reference back");

      const state = supportSlot.get(ctx);
      expect(state.ticket?.callback).toBe("07700 900123");
      // The projection is the privacy boundary — only the reference crosses.
      const view = supportSlot.projected(state);
      expect(view.ticket).toBe("TCK4001");
      expect(JSON.stringify(view)).not.toContain("900123");
    });
  });

  // ─── 4. The front door ───────────────────────────────────────────────────────

  /**
   * Does this agent admit a call from `carrier`?
   *
   * `TelephonyAccess` is `true` (every carrier the runtime ships a codec for) OR
   * an allow-list, and only the second is a claim about a PARTICULAR one — so a
   * spec asserting "twilio reaches this line" has to handle both arms rather than
   * compare the field to an array. `undefined` is the third state and the one
   * that matters most: `WS /phone` is an allow-list, so an agent that says
   * nothing about carriers answers no calls at all.
   */
  function admits(access: TelephonyAccess | undefined, carrier: TelephonyCarrier): boolean {
    if (access === undefined) return false;
    // `true` admits every carrier the runtime ships a codec for and `false` is
    // the explicit refusal; only an allow-list is a claim about one carrier.
    if (typeof access === "boolean") return access;
    return access.includes(carrier);
  }

  describe("the phone route", () => {
    test("is armed, and named narrowly", () => {
      // A support line is a PHONE line — the premise of the whole template — and
      // nothing else here would notice the day `telephony` came off the def.
      expect(admits(agentDef.telephony, "twilio")).toBe(true);
      // `["twilio"]` rather than `true`: the narrower statement is the one to
      // copy, and it is only a statement if a carrier this agent did not name is
      // actually refused.
      expect(admits(agentDef.telephony, "telnyx")).toBe(false);
    });
  });

  describe("the support projection", () => {
    test("an untouched call projects an empty trace, not undefined", () => {
      // Exactly the frame `client.tsx` renders before the first push — it passes
      // this same projection to `useAgentState`.
      expect(supportSlot.projected()).toMatchObject({
        product: "Meridian Fibre",
        trace: null,
        asked: [],
        ticket: null,
      });
    });
  });
});

import agentDef from "virtual:aai/agent";
import { instructionOf, isToolFailure, type ToolContext } from "@alexkroman1/aai";
import {
  createToolContext,
  expectDialogOk,
  expectSlotContract,
  expectToolOk,
  fireEvent,
  sessionEvent,
  stubGenerate,
} from "@alexkroman1/aai-runtime/testing";
import { describeAgent } from "@alexkroman1/aai-runtime/testing/vitest";
import { describe, expect, test } from "vitest";
import { DEFAULT_MEMORY, EXECUTIVE, INBOX } from "./inbox.ts";
import { reflect } from "./nodes.ts";
import {
  CHOOSE_MEMORY_SYSTEM,
  type MemoryType,
  REWRITE_SYSTEM,
  TRIAGE_SYSTEM,
  type TriageVerdict,
  UPDATE_MEMORY_SYSTEM,
} from "./prompts.ts";
import { propose } from "./review.ts";
import {
  AT_INBOX,
  AWAITING,
  assistantSlot,
  assistantView,
  DRAFTING,
  reviewFlow,
  seedAssistant,
  similarExamples,
} from "./shared.ts";
import accept from "./tools/accept.ts";
import askQuestion from "./tools/ask_question.ts";
import draftReply from "./tools/draft_reply.ts";
import edit from "./tools/edit.ts";
import ignore from "./tools/ignore.ts";
import meetingAssistant from "./tools/meeting_assistant.ts";
import newEmail from "./tools/new_email.ts";
import openEmail from "./tools/open_email.ts";
import respond from "./tools/respond.ts";
import sendCalendarInvite from "./tools/send_calendar_invite.ts";
import triageInbox from "./tools/triage_inbox.ts";

// ─── Harness ─────────────────────────────────────────────────────────────────

/** What a triager reading the seed would say — keyed by subject, so the stub
 *  really "reads" the email in the prompt rather than answering by position. */
const VERDICTS: Record<string, TriageVerdict["response"]> = {
  m1: "no",
  m2: "email",
  m3: "notify",
  m4: "email",
  m5: "no",
  m6: "email",
  m7: "email",
  m8: "email",
};

function verdictFor(prompt: string): TriageVerdict {
  const email = INBOX.find((e) => prompt.includes(`Subject: ${e.subject}`));
  const response = email ? VERDICTS[email.id] : undefined;
  if (!response) throw new Error("triage prompt names no seeded email");
  return { logic: `because it is ${email?.id}`, response };
}

/** The draft the rewriter was handed, read back out of its own prompt. */
function draftIn(prompt: string): string {
  return prompt.match(/<draft>\n([\s\S]*?)\n<\/draft>/)?.[1] ?? "";
}

/**
 * The model roles this template plays, routed by system prompt, plus the one
 * subagent. `chooser` is what the reflection's first step names; `update` is
 * what its second step answers for every type chosen.
 */
function scriptedDesk(
  opts: {
    chooser?: MemoryType[];
    update?: { logic: string; updatePrompt: boolean; newPrompt: string };
  } = {},
) {
  const ctx = createToolContext({
    generate: {
      routes: {
        [TRIAGE_SYSTEM]: (call) => ({ object: verdictFor(call.prompt) }),
        [REWRITE_SYSTEM]: (call) => ({
          object: {
            toneLogic: "casual and direct",
            rewrittenContent: `(in Maya's voice) ${draftIn(call.prompt)}`,
          },
        }),
        [CHOOSE_MEMORY_SYSTEM]: { object: { memoryTypesToUpdate: opts.chooser ?? [] } },
        [UPDATE_MEMORY_SYSTEM]: {
          object: opts.update ?? { logic: "", updatePrompt: false, newPrompt: "" },
        },
      },
    },
    delegate: {
      routes: {
        "meeting-assistant": {
          text: "Maya is free Wednesday 1pm-3pm.",
          steps: 3,
          toolCalls: [
            { name: "get_events_for_days", input: { days: ["2026-03-17", "2026-03-18"] } },
          ],
        },
      },
    },
  });
  return { ctx, model: ctx.model, desk: ctx.desk };
}

const stateOf = (ctx: ToolContext) => assistantSlot.get(ctx);
const at = (ctx: ToolContext) => reviewFlow.position(ctx).state;

describeAgent(agentDef, (run) => {
  const openById = (id: string, ctx: ToolContext) => run(openEmail, { which: id }, ctx);
  const INVITE = {
    emails: ["sam.reyes@acme-partners.com"],
    title: "Lumen x Acme",
    date: "2026-03-18",
    startTime: "13:00",
    endTime: "13:30",
  };

  // ─── 1. Triage ─────────────────────────────────────────────────────────────

  describe("triage_inbox (their triage_input, over the whole inbox)", () => {
    test("asks the model once per email and routes every verdict", async () => {
      const { ctx, model } = scriptedDesk();
      const out = expectToolOk(await run(triageInbox, ctx));
      expect(out.triaged).toBe(INBOX.length);
      expect(model.calls.filter((c) => c.system === TRIAGE_SYSTEM)).toHaveLength(INBOX.length);
      expect(out.needReply).toHaveLength(5);
      expect(out.headsUp).toHaveLength(1);
      // Their `route_after_triage`: a `no` is marked read on the spot.
      expect(out.filed).toEqual([INBOX[0]?.subject, INBOX[4]?.subject]);
      const filed = stateOf(ctx).emails.filter((e) => e.closedAs === "filed");
      expect(filed.map((e) => e.id)).toEqual(["m1", "m5"]);
      expect(stateOf(ctx).emails.filter((e) => e.status === "queued")).toHaveLength(6);
      // Nothing was opened: triage is not a proposal.
      expect(at(ctx)).toBe(AT_INBOX);
    });

    test("a second run has nothing to triage and says so", async () => {
      const { ctx, model } = scriptedDesk();
      await run(triageInbox, ctx);
      const again = expectToolOk(await run(triageInbox, ctx));
      expect(again.triaged).toBe(0);
      expect(model.calls).toHaveLength(INBOX.length);
    });

    test("a settled email becomes a few-shot example for the next triage", async () => {
      // Their `save_email` → `get_few_shot_examples`: ignore one email, and the
      // next triage prompt carries it as a worked example with its verdict.
      const { ctx, model } = scriptedDesk();
      await openById("m2", ctx);
      await run(ignore, ctx);
      expect(stateOf(ctx).triageExamples).toEqual([
        expect.objectContaining({ emailId: "m2", result: "no" }),
      ]);
      await openById("m7", ctx);
      const last = model.calls.filter((c) => c.system === TRIAGE_SYSTEM).at(-1);
      expect(last?.prompt).toContain("Here are some previous examples");
      expect(last?.prompt).toContain("> Triage Result: no");
      expect(last?.prompt).toContain(INBOX[1]?.subject);
    });

    test("similarExamples ranks by overlap and caps at five", () => {
      const examples = INBOX.map((e) => ({
        emailId: e.id,
        subject: e.subject,
        from: e.from,
        excerpt: e.body,
        result: "email" as const,
      }));
      const picked = similarExamples(examples, {
        from: "sales@leadblast.co",
        subject: "Re: your outbound pipeline",
        body: "qualified demos with our AI SDR platform",
      });
      expect(picked).toHaveLength(5);
      expect(picked[0]?.emailId).toBe("m1");
    });
  });

  // ─── 2. Opening a thread ───────────────────────────────────────────────────

  describe("open_email (their graph's entry)", () => {
    test("opens the oldest email that needs a reply and hands back the brief", async () => {
      const { ctx } = scriptedDesk();
      await run(triageInbox, ctx);
      const answer = await run(openEmail, ctx);
      const opened = expectToolOk(answer);
      expect(opened.route).toBe("draft");
      expect(opened.email.id).toBe("m2");
      expect(at(ctx)).toBe(DRAFTING);
      // The brief IS the instruction — their EMAIL_WRITING_INSTRUCTIONS with
      // memory in it, read by the model and stripped from the page. The gate
      // lifts it onto the dialog envelope, so it is read off the answer as a
      // whole, not off the tool's own value.
      const brief = instructionOf(answer);
      expect(brief).toContain("draft_reply");
      expect(brief).toContain("Priya");
      expect(stateOf(ctx).openId).toBe("m2");
      expect(stateOf(ctx).exchange[0]).toMatch(/^Draft a response to this email:/);
    });

    test("replies come before heads-ups, oldest first", async () => {
      const { ctx } = scriptedDesk();
      await run(triageInbox, ctx);
      const order: string[] = [];
      for (let i = 0; i < 6; i += 1) {
        order.push(expectToolOk(await run(openEmail, ctx)).email.id);
        await run(ignore, ctx);
      }
      // m3 is the heads-up: older than m4, and still last.
      expect(order).toEqual(["m2", "m4", "m6", "m7", "m8", "m3"]);
      expect(await run(openEmail, ctx)).toMatchObject({
        error: expect.stringContaining("Nothing is queued"),
      });
    });

    test("a heads-up goes straight to the executive with only ignore and respond", async () => {
      // Their `route_after_triage`: notify → human_node, no drafting.
      const { ctx } = scriptedDesk();
      const opened = expectToolOk(await openById("m3", ctx));
      expect(opened.route).toBe("notify");
      expect(opened.route === "notify" && opened.allowed).toEqual(["ignore", "respond"]);
      expect(at(ctx)).toBe(AWAITING);
      expect(stateOf(ctx).proposal).toEqual({ kind: "notify" });
    });

    test("an untriaged email is triaged on the way in; a filed one can be reopened", async () => {
      const { ctx, model } = scriptedDesk();
      await openById("m6", ctx);
      expect(model.calls.filter((c) => c.system === TRIAGE_SYSTEM)).toHaveLength(1);
      await run(ignore, ctx);
      const reopened = await openById("m1", ctx);
      const filed = expectToolOk(reopened);
      expect(filed.route === "draft" && filed.reopened).toBe(false);
      expect(instructionOf(reopened)).toMatch(/filed this one/);
      await run(ignore, ctx);
      const again = expectToolOk(await openById("m1", ctx));
      expect(again.route === "draft" && again.reopened).toBe(true);
    });

    test("refuses while an email is open, and lists the inbox for a name it cannot place", async () => {
      const { ctx } = scriptedDesk();
      await openById("m2", ctx);
      const refused = await openById("m4", ctx);
      expect(isToolFailure(refused) && refused.error).toContain(`"${DRAFTING}"`);
      await run(ignore, ctx);
      // `resolveOne`'s never-guess half: nothing matched, so the failure names
      // what it could have meant rather than opening the nearest thing.
      const lost = await openById("zz", ctx);
      expect(isToolFailure(lost) && lost.error).toMatch(/No email matches "zz"/);
      expect(isToolFailure(lost) && lost.error).toContain("m3");
    });

    test("an email gone by the window is a refusal: nothing stored, nothing sent", async () => {
      // `prepare` awaits the triager, and the inbox can change under that
      // await. Here the triage call itself drops the email it was handed, so
      // the window finds no `m6` — the miss is a `ToolFailure` the model can
      // recover from, and `sendFrom` (which reads `result.route`) never sees
      // it: the dialog stays at the inbox and the open thread stays unset.
      let ctx: ToolContext | undefined;
      ctx = createToolContext({
        generate: {
          routes: {
            [TRIAGE_SYSTEM]: (call) => {
              if (ctx) {
                assistantSlot.update(ctx, (state) => {
                  state.emails = state.emails.filter((email) => email.id !== "m6");
                });
              }
              return { object: verdictFor(call.prompt) };
            },
          },
        },
      });
      expect(at(ctx)).toBe(AT_INBOX);
      const gone = await openById("m6", ctx);
      expect(isToolFailure(gone) && gone.error).toMatch(/no longer in the inbox/);
      expect(at(ctx)).toBe(AT_INBOX);
      expect(stateOf(ctx).openId).toBeNull();
      expect(stateOf(ctx).exchange).toEqual([]);
      // The next email still opens, and moves the dialog as it should.
      expect(expectDialogOk(await openById("m2", ctx)).state).toBe(DRAFTING);
      expect(at(ctx)).toBe(DRAFTING);
    });

    test("opens the one the executive named in their own words, or by position", async () => {
      const { ctx } = scriptedDesk();
      await run(triageInbox, ctx);
      // Two senders named in one breath match one email each: opening either
      // is a guess, and a guess here drafts a reply against the wrong thread.
      const tied = await openById("the one from Dana, or Sam", ctx);
      expect(isToolFailure(tied) && tied.error).toMatch(/matches 2 emails/);
      const named = expectToolOk(await openById("the one from Dana at Northwind", ctx));
      expect(named.email.id).toBe("m2");
      await run(ignore, ctx);
      // A POSITION counts down what is still live in arrival order — not the
      // reply-before-heads-up ranking `nextToOpen` uses.
      const second = expectToolOk(await openById("the second one", ctx));
      expect(second.email.id).toBe("m4");
    });

    test.each(INBOX.map((e) => e.id))(
      "%s: the thread and the brief fit one tool result",
      async (id) => {
        // Tool results are capped at 4000 chars, and this one carries a whole
        // thread plus the drafting brief with every memory prompt in it.
        const { ctx } = scriptedDesk();
        const result = await openById(id, ctx);
        expect(isToolFailure(result)).toBe(false);
        expect(JSON.stringify(result).length).toBeLessThan(4000);
      },
    );
  });

  // ─── 3. Drafting stages, never sends ───────────────────────────────────────

  describe("the drafting tools (their drafting model's tool list)", () => {
    test.each([
      ["draft_reply", draftReply, { content: "Yes, inference stays inside your VPC." }],
      [
        "new_email",
        newEmail,
        { recipients: ["priya@lumenlabs.dev"], content: "Can you take this one?" },
      ],
      ["ask_question", askQuestion, { content: "Is the audit closed?" }],
      ["send_calendar_invite", sendCalendarInvite, INVITE],
      [
        "meeting_assistant",
        meetingAssistant,
        { request: "Tuesday or Wednesday afternoon next week" },
      ],
    ] as const)("%s refuses when no email is open", async (_name, tool, args) => {
      const { ctx, model } = scriptedDesk();
      const refused = await run(tool, args, ctx);
      expect(isToolFailure(refused) && refused.error).toContain(`"${AT_INBOX}"`);
      expect(stateOf(ctx).proposal).toBeNull();
      expect(stateOf(ctx).sent).toEqual([]);
      // The gate held BEFORE any model call: `require` runs ahead of `prepare`.
      expect(model.calls).toEqual([]);
    });

    test("draft_reply rewrites in the executive's tone and stages the result", async () => {
      const { ctx, model } = scriptedDesk();
      await openById("m2", ctx);
      const drafted = await run(
        draftReply,
        { content: "Yes — inference stays inside your VPC." },
        ctx,
      );
      const staged = expectToolOk(drafted);
      expect(at(ctx)).toBe(AWAITING);
      expect(staged.awaitingDecision).toBe(true);
      expect(staged.allowed).toEqual(["accept", "edit", "ignore", "respond"]);
      expect(instructionOf(drafted)).toMatch(/Nothing has been sent/);
      // Their `rewrite` node ran, on the tone memory, over this draft.
      const rewrite = model.calls.find((c) => c.system === REWRITE_SYSTEM);
      expect(rewrite?.prompt).toContain(DEFAULT_MEMORY.rewriteInstructions);
      expect(rewrite?.prompt).toContain("inference stays inside your VPC");
      expect(staged.proposal.body).toBe("(in Maya's voice) Yes — inference stays inside your VPC.");
      // THE claim: staged is not sent.
      expect(stateOf(ctx).sent).toEqual([]);
      expect(stateOf(ctx).emails.find((e) => e.id === "m2")?.status).toBe("open");
    });

    test("a draft with a placeholder is refused before it reaches the rewriter", async () => {
      const { ctx, model } = scriptedDesk();
      await openById("m2", ctx);
      const refused = await run(draftReply, { content: "Hi [name], yes it does." }, ctx);
      expect(isToolFailure(refused) && refused.error).toContain("ask_question");
      expect(model.calls.filter((c) => c.system === REWRITE_SYSTEM)).toHaveLength(0);
      expect(at(ctx)).toBe(DRAFTING);
    });

    test("ask_question stages a question that takes only ignore or respond", async () => {
      const { ctx } = scriptedDesk();
      await openById("m7", ctx);
      const staged = expectToolOk(await run(askQuestion, { content: "Is the audit closed?" }, ctx));
      expect(staged.allowed).toEqual(["ignore", "respond"]);
      expect(stateOf(ctx).proposal).toEqual({ kind: "question", content: "Is the audit closed?" });
    });

    test("send_calendar_invite validates the times, then stages", async () => {
      const { ctx } = scriptedDesk();
      await openById("m4", ctx);
      expect(await run(sendCalendarInvite, { ...INVITE, endTime: "12:00" }, ctx)).toMatchObject({
        error: expect.stringContaining("ends before it starts"),
      });
      expect(at(ctx)).toBe(DRAFTING);
      expectToolOk(await run(sendCalendarInvite, INVITE, ctx));
      expect(stateOf(ctx).proposal).toMatchObject({ kind: "invite", title: "Lumen x Acme" });
      expect(stateOf(ctx).sent).toEqual([]);
    });

    test("meeting_assistant delegates the thread and stays in drafting", async () => {
      const { ctx, desk } = scriptedDesk();
      await openById("m4", ctx);
      const found = expectToolOk(
        await run(meetingAssistant, { request: "Tuesday or Wednesday afternoon" }, ctx),
      );
      expect(found.availability).toContain("Wednesday 1pm-3pm");
      expect(found.lookups).toBe(1);
      expect(at(ctx)).toBe(DRAFTING);
      expect(desk.calls[0]?.subagent.name).toBe("meeting-assistant");
      expect(desk.calls[0]?.task).toContain("Time to catch up next week?");
      expect(stateOf(ctx).exchange.at(-1)).toMatch(/^Meeting assistant:/);
    });

    test("propose refuses a second proposal rather than replacing the first", () => {
      // Two drafting tools in one concurrent step both pass the gate; the second
      // one to write must be turned away naming what is already waiting.
      const state = seedAssistant();
      state.emails[1]!.status = "open";
      state.openId = "m2";
      expect(propose(state, { kind: "question", content: "A?" })).toMatchObject({
        awaitingDecision: true,
      });
      const second = propose(state, { kind: "question", content: "B?" });
      expect(isToolFailure(second) && second.error).toContain("A question for you");
      expect(state.proposal).toEqual({ kind: "question", content: "A?" });
    });
  });

  // ─── 4. The four answers (their HumanResponse) ─────────────────────────────

  describe("accept / edit / ignore / respond", () => {
    const stageReply = async (ctx: ToolContext, id = "m2") => {
      await openById(id, ctx);
      await run(draftReply, { content: "Yes, it stays in your VPC." }, ctx);
    };

    test("accept is the only thing that sends, and re-arms the inbox", async () => {
      const { ctx } = scriptedDesk();
      await stageReply(ctx);
      const sent = expectToolOk(await run(accept, ctx));
      expect(sent.sent).toContain("dana.whitfield@northwind.io");
      expect(at(ctx)).toBe(AT_INBOX);
      const state = stateOf(ctx);
      expect(state.sent).toEqual([expect.objectContaining({ emailId: "m2", kind: "reply" })]);
      expect(state.emails.find((e) => e.id === "m2")).toMatchObject({
        status: "closed",
        closedAs: "sent",
      });
      expect(state.openId).toBeNull();
      expect(state.proposal).toBeNull();
      // Their `save_email(…, "email")`.
      expect(state.triageExamples).toEqual([
        expect.objectContaining({ emailId: "m2", result: "email" }),
      ]);
      // The gate re-armed: a second accept meets `when`.
      expect(await run(accept, ctx)).toMatchObject({
        error: expect.stringContaining(`this conversation is at "${AT_INBOX}"`),
      });
    });

    test.each([
      ["accept", accept, "m7", askQuestion, { content: "Audit closed?" }],
      ["edit", edit, "m7", askQuestion, { content: "Audit closed?" }],
    ] as const)(
      "%s is refused for a question, which takes only ignore or respond",
      async (_name, answer, id, tool, args) => {
        const { ctx } = scriptedDesk();
        await openById(id, ctx);
        await run(tool, args, ctx);
        const refused = await run(answer, { content: "x" }, ctx);
        expect(isToolFailure(refused) && refused.error).toMatch(/only ignore or respond/);
        // Refused BEFORE the transition: still waiting, nothing sent.
        expect(at(ctx)).toBe(AWAITING);
        expect(stateOf(ctx).sent).toEqual([]);
      },
    );

    test("accept is refused for a heads-up too", async () => {
      const { ctx } = scriptedDesk();
      await openById("m3", ctx);
      expect(await run(accept, ctx)).toMatchObject({
        error: expect.stringContaining("only ignore or respond"),
      });
    });

    test("edit sends the executive's version and learns from the difference", async () => {
      const { ctx, model } = scriptedDesk({
        chooser: ["tone"],
        update: {
          logic: "Maya signs off with just her name.",
          updatePrompt: true,
          newPrompt: "Sign off with 'Maya'.",
        },
      });
      await stageReply(ctx);
      const sent = expectToolOk(
        await run(edit, { content: "Inside your VPC, yes. Pilot when you're ready.\nMaya" }, ctx),
      );
      expect(at(ctx)).toBe(AT_INBOX);
      expect(sent.learned).toContain("tone");
      const state = stateOf(ctx);
      expect(state.exchange).toContain(
        "Sent: Inside your VPC, yes. Pilot when you're ready.\nMaya",
      );
      // Their reflection: "A better response would have been", then the rewrite.
      const chooser = model.calls.find((c) => c.system === CHOOSE_MEMORY_SYSTEM);
      expect(chooser?.prompt).toContain("A better response would have been: Inside your VPC");
      expect(model.calls.filter((c) => c.system === UPDATE_MEMORY_SYSTEM)).toHaveLength(1);
      expect(state.memory.rewriteInstructions).toBe("Sign off with 'Maya'.");
      expect(state.reflections).toEqual([
        { memory: "rewriteInstructions", logic: "Maya signs off with just her name." },
      ]);
      // And the next draft's rewrite reads the NEW tone prompt.
      await stageReply(ctx, "m7");
      expect(model.calls.filter((c) => c.system === REWRITE_SYSTEM).at(-1)?.prompt).toContain(
        "Sign off with 'Maya'.",
      );
    });

    test("edit on an invite changes the fields given and sends", async () => {
      const { ctx } = scriptedDesk();
      await openById("m4", ctx);
      await run(sendCalendarInvite, INVITE, ctx);
      expect(await run(edit, {}, ctx)).toMatchObject({
        error: expect.stringContaining("new title"),
      });
      const sent = expectToolOk(await run(edit, { title: "Roadmap catch-up" }, ctx));
      expect(sent.sent).toContain("Roadmap catch-up");
      expect(stateOf(ctx).emails.find((e) => e.id === "m4")?.closedAs).toBe("invited");
    });

    test("ignore drops what is staged, marks the thread read, and remembers a `no`", async () => {
      const { ctx } = scriptedDesk();
      await stageReply(ctx);
      const gone = expectToolOk(await run(ignore, ctx));
      expect(gone.dropped).toBe("Reply");
      expect(at(ctx)).toBe(AT_INBOX);
      expect(stateOf(ctx).emails.find((e) => e.id === "m2")?.closedAs).toBe("ignored");
      expect(stateOf(ctx).triageExamples).toEqual([expect.objectContaining({ result: "no" })]);
      expect(stateOf(ctx).sent).toEqual([]);
    });

    test("ignoring a heads-up files it as notified", async () => {
      const { ctx } = scriptedDesk();
      await openById("m3", ctx);
      await run(ignore, ctx);
      expect(stateOf(ctx).emails.find((e) => e.id === "m3")?.closedAs).toBe("notified");
    });

    test("respond hands a question's answer back and reflects on background only", async () => {
      const { ctx, model } = scriptedDesk({ chooser: ["tone", "background"] });
      await openById("m7", ctx);
      await run(askQuestion, { content: "Is the audit closed?" }, ctx);
      const responded = await run(respond, { feedback: "Yes, closed last Friday." }, ctx);
      const back = expectToolOk(responded);
      expect(at(ctx)).toBe(DRAFTING);
      expect(back.feedback).toBe(
        `${EXECUTIVE.name} responded in this way: Yes, closed last Friday.`,
      );
      expect(instructionOf(responded)).toContain("draft_reply");
      expect(stateOf(ctx).proposal).toBeNull();
      expect(stateOf(ctx).exchange.at(-1)).toContain("responded in this way");
      // Their `prompt_types=["background"]`: the chooser is offered one type, and a
      // chooser that names `tone` anyway rewrites nothing but background.
      const chooser = model.calls.find((c) => c.system === CHOOSE_MEMORY_SYSTEM);
      expect(chooser?.prompt).toContain("`background`");
      expect(chooser?.prompt).not.toContain("`tone`");
      expect(model.calls.filter((c) => c.system === UPDATE_MEMORY_SYSTEM)).toHaveLength(1);
      // The email is still open, so drafting can carry on — and then send.
      await run(draftReply, { content: "Go ahead and quote 128%." }, ctx);
      expectToolOk(await run(accept, ctx));
      expect(stateOf(ctx).sent).toHaveLength(1);
    });

    test("respond on a draft is their 'interrupted' feedback, and the draft comes back", async () => {
      const { ctx } = scriptedDesk();
      await stageReply(ctx);
      const back = expectToolOk(await run(respond, { feedback: "Shorter." }, ctx));
      expect(back.feedback).toBe(
        `Error, ${EXECUTIVE.name} interrupted and gave this feedback: Shorter.`,
      );
      expect(at(ctx)).toBe(DRAFTING);
      expect(stateOf(ctx).sent).toEqual([]);
      expect(stateOf(ctx).emails.find((e) => e.id === "m2")?.status).toBe("open");
    });

    test("respond on a heads-up turns instructions into a drafting turn", async () => {
      const { ctx } = scriptedDesk();
      await openById("m3", ctx);
      const back = expectToolOk(
        await run(respond, { feedback: "Tell Goodwin I'll sign Friday." }, ctx),
      );
      expect(back.feedback).toContain("gave these instructions");
      expect(at(ctx)).toBe(DRAFTING);
    });
  });

  // ─── 5. Reflection, directly ───────────────────────────────────────────────

  describe("reflect (their multi_reflection_graph)", () => {
    const input = { memory: { ...DEFAULT_MEMORY }, trajectory: "t", feedback: "f" };

    test("rewrites each chosen prompt in parallel and skips a declined one", async () => {
      let updates = 0;
      const model = stubGenerate({
        routes: {
          [CHOOSE_MEMORY_SYSTEM]: { object: { memoryTypesToUpdate: ["tone", "calendar"] } },
          [UPDATE_MEMORY_SYSTEM]: (call) => {
            updates += 1;
            const calendar = call.prompt.includes(DEFAULT_MEMORY.schedulePreferences);
            return {
              object: {
                logic: calendar ? "45 minutes" : "",
                updatePrompt: calendar,
                newPrompt: calendar ? "Meetings are 45 minutes." : "",
              },
            };
          },
        },
      });
      const out = await reflect(model.generate, { ...input, promptTypes: ["tone", "calendar"] });
      expect(updates).toBe(2);
      expect(out).toEqual([
        {
          type: "calendar",
          memory: "schedulePreferences",
          logic: "45 minutes",
          newPrompt: "Meetings are 45 minutes.",
        },
      ]);
    });

    test("a chooser that names nothing costs no second call", async () => {
      const model = stubGenerate({
        routes: { [CHOOSE_MEMORY_SYSTEM]: { object: { memoryTypesToUpdate: [] } } },
      });
      expect(await reflect(model.generate, { ...input, promptTypes: ["tone"] })).toEqual([]);
      expect(model.calls).toHaveLength(1);
    });
  });

  // ─── 6. The slot, the projection, and a caller who hangs up ────────────────

  describe("the assistant's state", () => {
    test("keeps the slot's contract: a fresh seed per session, and caps that keep the newest", () => {
      expectSlotContract(assistantSlot, {
        write: (draft) => {
          draft.log.push("Opened: that ramen place");
        },
      });
    });

    test("an untouched call projects the seeded inbox at rest", () => {
      const view = assistantSlot.projected();
      expect(view.phase).toBe("inbox");
      expect(view.emails).toHaveLength(INBOX.length);
      expect(view.emails.every((e) => e.status === "untriaged")).toBe(true);
      expect(view.proposal).toBeNull();
      expect(view.memory).toEqual(DEFAULT_MEMORY);
    });

    test("renders the staged draft as the prose the assistant just read", async () => {
      const { ctx } = scriptedDesk();
      await openById("m2", ctx);
      await run(draftReply, { content: "Yes." }, ctx);
      const view = assistantView(stateOf(ctx));
      expect(view.phase).toBe("awaitingDecision");
      expect(view.proposal).toMatchObject({
        kind: "reply",
        title: "Reply",
        body: "(in Maya's voice) Yes.",
      });
      expect(view.open?.id).toBe("m2");
    });

    test("two sessions never share a gate", async () => {
      const first = scriptedDesk();
      const second = scriptedDesk();
      await openById("m2", first.ctx);
      expect(at(first.ctx)).toBe(DRAFTING);
      expect(at(second.ctx)).toBe(AT_INBOX);
    });

    test.each([
      ["a caller who hangs up", sessionEvent("session.stopped", { reason: "hangup" })],
      ["a dropped connection", sessionEvent("session.stopped", { reason: "disconnect" })],
      ["an idle timeout", sessionEvent("session.timedOut")],
    ])(
      "%s ends the review with a draft still waiting, and accept can never run",
      async (_name, leaving) => {
        const { ctx } = scriptedDesk();
        await openById("m2", ctx);
        await run(draftReply, { content: "Yes." }, ctx);
        await fireEvent(agentDef, leaving, ctx);
        const gone = reviewFlow.position(ctx);
        expect(gone.state).toBe("abandoned");
        expect(gone.done).toBe(true);
        const refused = await run(accept, ctx);
        expect(isToolFailure(refused) && refused.error).toContain('"abandoned"');
        // The proposal is still there — the state is final, so nothing reads it.
        expect(stateOf(ctx).proposal).not.toBeNull();
        expect(stateOf(ctx).sent).toEqual([]);
      },
    );
  });
});

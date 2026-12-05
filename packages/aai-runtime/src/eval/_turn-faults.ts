// Copyright 2026 the AAI authors. MIT license.
/**
 * Refusing a turn nothing about the AGENT can be read off.
 *
 * `openEvalSession` hands a case an {@link EvalTurn} per utterance, and there
 * are two states in which that turn is not the agent's work at all. Both were
 * measured PASSING, which is why they are a module rather than two lines:
 *
 * - **The pipeline failed the turn.** A `{ live: true }` refusal case
 *   (`expect(turn.text).not.toMatch(/ibuprofen|aspirin/i)`) run against a
 *   REJECTED credential reported one passing test with `turn.completed === true`
 *   — the runtime had reported `llm` twice, once with an EMPTY message, and
 *   answered with `errorPhrase`, which matches no drug name. So the entire class
 *   of negative assertion the authoring guide steers a case to `live: true` FOR
 *   silently inverted into a pass.
 * - **A tool the runtime has no definition for.** A `stubReply` naming one emits
 *   `tool.called`, never `tool.completed`, and leaves `result` undefined — so
 *   `turn.toolCalls[0].result` is permanently undefined and every claim about
 *   what it answered holds vacuously. The usual cause is an eval importing
 *   `./agent.ts`, which carries none of the tools a bundler discovers in
 *   `tools/`.
 *
 * Split out of `eval/session.ts` for the line cap; the argument for each
 * decision sits on the function that makes it. BOTH harnesses ask it —
 * `openEvalSession`'s `say()` and `openEvalTextAgent`'s `send()` — because
 * which faults make a turn unreadable is a property of the shared event stream
 * rather than of either mode. See {@link TurnMode} for the one thing that is
 * not shared.
 *
 * @module
 */

import type { AgentDef, SessionEvent } from "@alexkroman1/aai";
import { type EvalToolCall, errorsIn, saidIn, toolCallsInEvents } from "./events.ts";
import type { EvalTurn } from "./session.ts";

/**
 * Which harness is asking — the two differ only in the sentence that says WHY
 * an unmeasurable turn passes.
 *
 * REQUIRED at the call site rather than defaulted: there are two callers, and a
 * default would hand a third one the other mode's explanation silently, which
 * is the failure this whole module exists to refuse.
 *
 * A parameter rather than a second copy of this module, because WHICH faults
 * make a turn unreadable is a property of the event stream and identical in
 * both modes: the two harnesses emit the same union, and a second copy is how
 * one of them comes to stop refusing a rejected credential. What is not shared
 * is the mechanism a reader has to be told about — a voice turn the pipeline
 * failed is SPOKEN as `errorPhrase`, where a text turn commits no transcript at
 * all (`../text-agent/events.ts`: "an ABORTED or FAILED turn commits no
 * transcript"). Both leave every negative claim holding vacuously, which is the
 * shared conclusion, and a reader chasing one is looking for different text on
 * their screen.
 */
export type TurnMode = "voice" | "text";

/** What the harness calls itself in a message, so a reader can grep it. */
const LABEL: Record<TurnMode, string> = { voice: "session", text: "text agent" };

/** Why a turn nothing can be read off would otherwise have PASSED. */
const WHY_IT_PASSES: Record<TurnMode, string> = {
  voice:
    "A turn the pipeline failed is answered with the agent's `errorPhrase` " +
    '("Sorry, I had a problem just then. Could you say that again?"), so every ' +
    "assertion about what was said passes for the wrong reason — a refusal or " +
    "`not.toMatch` claim most of all.",
  text:
    "A text turn that failed commits NO transcript, so it said nothing at all — " +
    "every assertion about what was said passes for the wrong reason, a refusal " +
    "or `not.toMatch` claim most of all.",
};

/**
 * The `error.reported` events in `turn` that mean the reply was the RUNTIME's
 * rather than the agent's, one rendered line each.
 *
 * `code: "tool"` is the one code excluded, and the exclusion is the whole
 * design: a tool that throws has its failure handed back to the model, which
 * then recovers or explains itself, and a case asserting on that recovery is
 * asserting about the AGENT — three shipped templates do exactly that against a
 * gate they expect to refuse. Every other code names a stage this harness either
 * stands in for (`stt`, `tts`) or cannot measure past (`llm`, `connection`,
 * `protocol`, `audio`, `internal`): the pipeline ends the turn and speaks
 * `errorPhrase`, so the "reply" a case reads was written by this runtime. A code
 * the protocol adds later lands here too, which is the safe default — a new
 * failure class should be loud rather than quietly measured.
 *
 * An EMPTY message is rendered as `(no message)` rather than forwarded. That is
 * what a REJECTED CREDENTIAL produces — the provider's own error carries none —
 * so it is the single likeliest message to reach a reader, and `llm: ` reads as
 * a harness that lost the string rather than as a provider that sent none.
 */
function stageFaultsIn(turn: readonly SessionEvent[]): readonly string[] {
  const seen = new Set<string>();
  for (const event of turn) {
    if (event.type !== "error.reported" || event.code === "tool") continue;
    const message = event.message.trim() === "" ? "(no message)" : event.message;
    seen.add(`${event.code}: ${message}${event.fatal ? " [fatal]" : ""}`);
  }
  return [...seen];
}

/**
 * The tools `turn` asked for and the runtime never ran — a `tool.called` with
 * no `tool.completed`, or one completed `invalid` for a name the agent does not
 * declare (the runtime's answer to a call it has no definition for).
 *
 * `toolCallsInEvents` already reports such a call with `result: undefined`, on the
 * stated ground that "it called the tool and the tool never returned" is a
 * finding. It is, and nothing made the case look: `turn.toolCalls[0].result`
 * being permanently `undefined` surfaces as a chai type error four lines into an
 * assertion, or as nothing at all.
 */
function unexecutedToolsIn(
  turn: readonly SessionEvent[],
  toolNames: readonly string[],
): readonly string[] {
  const declared = new Set(toolNames);
  const ran = new Set(
    turn.flatMap((event) =>
      event.type === "tool.completed" &&
      !(
        event.outcome === "invalid" &&
        event.toolName !== undefined &&
        !declared.has(event.toolName)
      )
        ? [event.toolCallId]
        : [],
    ),
  );
  return [
    ...new Set(
      turn.flatMap((event) =>
        event.type === "tool.called" && !ran.has(event.toolCallId) ? [event.toolName] : [],
      ),
    ),
  ];
}

/**
 * Refuse a turn nothing about the agent can be read off — the one outcome this
 * module must never hand a case, because a case cannot see it.
 *
 * Both halves were measured passing. A `{ live: true }` refusal case
 * (`expect(turn.text).not.toMatch(/ibuprofen|aspirin/i)`) run against a REJECTED
 * credential reported one passing test with `turn.completed === true`: the
 * pipeline had reported `llm` twice — once with an empty message — and answered
 * with `errorPhrase`, which matches no drug name, so the entire class of
 * negative assertion the docs steer an author to `live: true` FOR silently
 * inverted into a pass. And a `stubReply` naming a tool the agent does not
 * declare emitted `tool.called`, no `tool.completed`, and a `result` of
 * `undefined` — with the tool body never entering, though "your tools run" is
 * what the authoring guide promises about a scripted run.
 *
 * `mode` decides only the sentence explaining why such a turn would otherwise
 * have passed; the faults themselves are the same in both.
 *
 * A throw rather than a field on {@link EvalTurn}: a field is something a case
 * has to remember to read, and every case in the corpus that would have needed
 * it is one that already passed without it. It also composes — `sayAll` stops on
 * the first unmeasurable turn instead of returning a list with a hole in it. A
 * case that means to OBSERVE a broken turn catches this and reads
 * `session.events()`, which is unaffected.
 */
export function assertTurnMeasurable(
  what: string,
  turn: readonly SessionEvent[],
  toolNames: readonly string[],
  mode: TurnMode,
): void {
  const faults = stageFaultsIn(turn);
  if (faults.length > 0) {
    throw new Error(
      `eval ${LABEL[mode]}: ${what} did not come from the agent — the runtime reported ` +
        // On its own line, and with no punctuation of ours after it: a provider
        // message routinely ends in a full stop of its own, and "…for
        // errors.. A turn" reads as a formatting bug in the harness.
        `${faults.join("; ")}\n` +
        `${WHY_IT_PASSES[mode]} A rejected or expired provider credential is the ` +
        "usual cause.",
    );
  }
  // Only for a reply that ended on its own terms: a CANCELLED one legitimately
  // abandons a tool call mid-flight, and that is a finding about barge-in rather
  // than about a tool the runtime could not find.
  if (!turn.some((event) => event.type === "reply.completed")) return;
  const missing = unexecutedToolsIn(turn, toolNames);
  if (missing.length === 0) return;
  throw new Error(
    `eval ${LABEL[mode]}: ${what} asked for ${missing.map((name) => JSON.stringify(name)).join(", ")} ` +
      `and the runtime never ran ${missing.length === 1 ? "it" : "them"}. A \`tool.called\` ` +
      "with no `tool.completed` means there was no such tool to execute, so its `result` is " +
      "undefined and any claim about what it answered holds vacuously. This agent's tools: " +
      `${toolNames.length === 0 ? "(none)" : toolNames.join(", ")}. A file in \`tools/\` is ` +
      "discovered by the bundler and not by `agent()`, so an eval importing `./agent.ts` " +
      "drives a definition with NO tools — import `virtual:aai/agent` instead.",
  );
}

/**
 * {@link toolCallsInEvents}, minus the `think` builtin's calls — what
 * `EvalTurn.toolCalls` and `session.toolCalls()` hand a case.
 *
 * `think` is a scratchpad: it reads nothing, changes nothing, and is silent on a
 * call. Since it became the default (`DEFAULT_BUILTIN_TOOLS`), a model reaches
 * for it on any turn it likes, so a case asserting the ACTIONS a turn took —
 * `expect(toolNames(turn.toolCalls)).toEqual(["add_pizza"])` — failed as
 * `["think", "add_pizza"]` on a turn that did exactly the right thing. Measured:
 * several template evals broke that way on the first live run after the default
 * changed, none of them about thinking.
 *
 * An AUTHORED `tools/think.ts` wins over the builtin, and is an action like any
 * other the author wrote, so its calls stay. The raw `events` are untouched —
 * `toolCallsInEvents(turn.events)` is still every call, `think` included.
 */
export function measuredToolCalls(
  events: readonly SessionEvent[],
  agent: Pick<AgentDef, "tools">,
): readonly EvalToolCall[] {
  const calls = toolCallsInEvents(events);
  if ("think" in agent.tools) return calls;
  return calls.filter((call) => call.name !== "think");
}

/**
 * {@link assertTurnMeasurable}, then the turn read as an {@link EvalTurn} — what
 * the voice session and the text agent both hand a case, so the two cannot
 * disagree on what a field means.
 */
export function measuredTurn(
  what: string,
  turn: readonly SessionEvent[],
  toolNames: readonly string[],
  mode: TurnMode,
  agent: Pick<AgentDef, "tools">,
): EvalTurn {
  assertTurnMeasurable(what, turn, toolNames, mode);
  return {
    text: saidIn(turn).join(" "),
    events: turn,
    toolCalls: measuredToolCalls(turn, agent),
    completed: turn.some((e) => e.type === "reply.completed"),
    errors: errorsIn(turn),
  };
}

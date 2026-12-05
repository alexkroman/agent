// Copyright 2026 the AAI authors. MIT license.
/**
 * The authoring TYPES of `dialog()` — what a gated tool is handed, what it
 * answers with, and the two ways a dialog's shape can be declared.
 *
 * Split out of `sdk/dialog.ts` when that file crossed the 500-line cap, along
 * the seam an author already reads as one unit: `sdk/dialog.ts` is the FACTORY
 * (it owns a slot, starts actors and stops them), and this is the vocabulary a
 * `tools/` module names without ever calling it. Import them from
 * `@alexkroman1/aai` — `sdk/dialog.ts` re-exports every name here, so nothing
 * about where a dialog type comes from changed.
 *
 * What an author DECLARES is the line this module draws. {@link Dialog} — the
 * handle `dialog()` hands BACK — is `sdk/dialog-handle.ts`, split off when this
 * file reached the 500-line cap in turn; every name from both is re-exported by
 * `sdk/dialog.ts` and by `@alexkroman1/aai`, so the split is invisible to an
 * import.
 *
 * @module dialog-types
 */

import type { PipelineTuning } from "./agent-tuning.ts";
import type { InferSchemaOutput, ToolInputSchema } from "./schema.ts";
import type { SessionEventType } from "./session-event-map.ts";
import type { SlotHolder } from "./session-state.ts";
import type { ToolChoice } from "./tool-def.ts";
import type { ToolContext, ToolDef } from "./types.ts";
import type { ToolFailure } from "./utils.ts";

/**
 * Where a dialog currently is.
 *
 * @sealed
 * @public
 */
export interface DialogPosition {
  /**
   * The active state as a dotted path — `"verifying"`, or `"quote.pending"` for
   * a nested one. Parallel regions are joined with `","`.
   */
  readonly state: string;
  /** Whether the machine has reached a final state. */
  readonly done: boolean;
  /**
   * The active state's `meta.instruction`, when it declares one — what the
   * agent is supposed to be doing here, in the words the state itself carries.
   *
   * Read from the DEEPEST active state node, so a nested state's instruction
   * wins over its parent's rather than being merged with it.
   */
  readonly instruction?: string;
  /**
   * The persona the active state pins, when it declares one — see
   * {@link DialogStateSpec.persona}. Same depth rule as `instruction`.
   */
  readonly persona?: string;
}

/**
 * What a {@link Dialog.tool} answers on success.
 *
 * @typeParam R - The author's own `execute` return type, under `result`.
 *
 * @sealed
 * @public
 */
export interface DialogToolResult<R> extends DialogPosition {
  /** Whatever the tool's own `execute` returned. */
  readonly result: R;
}

/**
 * The keys of a success result `S` whose value names an event of `E` — the
 * STRING form of {@link DialogGate.sendFrom}.
 *
 * A key qualifies when its value is assignable to `E["type"] | undefined`:
 * `{ next?: "QUOTED" | "DECLINED" }` offers `"next"`, and a field typed plain
 * `string` offers nothing, because a string the machine does not know is an
 * event XState would silently ignore. Declare the field's type (an `as const`
 * on the literal, or an annotated return) and the key appears.
 *
 * @typeParam S - The tool's SUCCESS result (the failure arm already removed).
 * @typeParam E - The machine's event union.
 *
 * @public
 */
export type DialogSendFromKey<S, E> = keyof {
  // `keyof` over a key-REMAPPED mapped type rather than an indexed access over
  // a plain one, deliberately: with `E` only in a conditional's `extends`
  // clause and the keys read back through `[keyof S]`, the compiler measured
  // `E` INVARIANT, which made `Dialog<{ type: "X" }>` unassignable to
  // `AnyDialog` (`Dialog<unknown>`) — `agent({ dialogs })` rejected every
  // dialog. This spelling it compares structurally, where a wider `E` only
  // ever admits more keys.
  [K in keyof S as S[K] extends EventNameOf<E> | undefined ? K : never]: never;
} &
  string;

/**
 * The `type` names of a dialog's event union — what a `sendFrom: "field"` key's
 * value must be; `string` for an erased `E` (`AnyDialog`'s `unknown`), so every
 * string-valued field qualifies there. Exported because
 * {@link DialogSendFromKey} is spelled in it.
 *
 * @public
 */
export type EventNameOf<E> = (E & { type: string })["type"];

/**
 * What {@link DialogGate.sendFrom} accepts: a function of the success result
 * answering the event (or `undefined` to stay put), or the NAME of a result
 * field holding that event's `type` — see {@link DialogSendFromKey}.
 *
 * `NoInfer` on `R` in the function arm is what makes the parameter mean
 * anything; the argument is on {@link DialogGate.sendFrom}. The failure arm is
 * subtracted because the gate returns a {@link ToolFailure} before either form
 * is reached — and subtracted OUTSIDE the `NoInfer`, deliberately:
 * `Exclude<NoInfer<R>, …>` never distributes once `R` is a union of object
 * types (a `NoInfer` over one stays a substitution type, which a conditional
 * does not split), so a slot tool whose body answered `X | ToolFailure` handed
 * its `sendFrom` the whole union.
 *
 * **The string arm is a bare `K`, and the key is CHECKED ON THE RESULT**
 * ({@link DialogSendFromChecked}) rather than spelled as
 * {@link DialogSendFromKey} here. It used to be, and that spelling reads `R`
 * at the one moment `R` is not known: an `execute` with an unannotated
 * parameter (`(args, ctx) => …`, the ordinary voice tool) is context-sensitive,
 * so its return is inferred in a second pass — and a key type written over `R`
 * widened the literal `"next"` to `string` in the first, which failed every
 * such tool whether the key sat above `execute`, below it or in the second
 * argument. A naked `K` infers from the literal alone, and the check runs once
 * `R` is settled.
 *
 * @typeParam R - What the tool's `execute` returns, failure arm included.
 * @typeParam E - The machine's event union.
 * @typeParam K - The literal the field-name form was written as; `string`
 *   when the function form (or nothing) was.
 *
 * @public
 */
export type DialogSendFrom<R, E, K extends string = string> =
  | ((result: NoInfer<Exclude<R, ToolFailure>>) => E | undefined)
  | K;

/**
 * The compile error a `sendFrom: "field"` gets when `field` holds no event
 * name of the dialog — a message TYPE, on the pattern of `SyncMutationMisuse`:
 * what `tsc` prints names the rule and the fields that would have worked.
 *
 * @sealed
 * @public
 */
export type DialogSendFromMisuse<K extends string, Keys extends string> = {
  readonly "sendFrom names a result field that holds no event name of this dialog": K;
  readonly "the fields that do": Keys;
};

/**
 * `T` — the tool a gated call answers — unless the field-name `sendFrom`
 * written as `K` names no field of the success result (`R` minus its failure
 * arm) holding an event of `E`, in which case {@link DialogSendFromMisuse}. `string` (no literal
 * was written) is the function form, or none, and passes through.
 *
 * In RETURN position for the reason {@link DialogSendFrom} gives: a check
 * intersected into the parameter type is a conditional over `R`, which is
 * resolved for the contextual type before a context-sensitive `execute` has
 * settled `R`. {@link DialogSendFromGuard} is the parameter-position half
 * that gets around it, and is what makes the misuse fail at the CALL; this
 * stays as the type the failed call still reads as.
 *
 * @public
 */
export type DialogSendFromChecked<K extends string, R, E, T> = string extends K
  ? T
  : [K] extends [DialogSendFromKey<Exclude<R, ToolFailure>, E>]
    ? T
    : DialogSendFromMisuse<K, DialogSendFromKey<Exclude<R, ToolFailure>, E>>;

/**
 * The call-site half of {@link DialogSendFromChecked}: `unknown` (no
 * constraint) unless the field-name `sendFrom` written as `K` names no field
 * of the success result holding an event of `E`, in which case
 * `{ sendFrom: DialogSendFromMisuse }` — which the literal `"count"` cannot
 * satisfy, so the CALL fails on the `sendFrom` line.
 *
 * Intersected into the def (and the second argument) of every gated tool
 * factory, always under `NoInfer`. The return-position check alone only bit
 * once the misuse type was assigned somewhere that wanted a `ToolDef`, and a
 * `tools/<name>.ts` default export never is: `aai typecheck` is plain `tsc`
 * over an untyped `AgentDef`, so `sendFrom: "count"` compiled and threw on
 * the first call.
 *
 * Two arms keep it inert while `R` is still being inferred, which is what
 * {@link DialogSendFromChecked}'s doc meant by a parameter-position check
 * stopping inference. The contextual type of the `sendFrom` property is
 * computed BEFORE a context-sensitive `execute` (unannotated parameters) has
 * settled `R`, with `R` read as `unknown`; a conditional that resolved to the
 * misuse arm then would intersect `never` into that contextual type and widen
 * the literal `"next"` to `string`, failing every field-name `sendFrom` on
 * such a body. `unknown extends R` answers `unknown` for that pass, and the
 * applicability check that follows inference sees the settled `R`. The
 * `NoInfer` is the other half: a string literal inferred against the `keyof`
 * inside {@link DialogSendFromKey} is an inference site for `R` (TypeScript's
 * `LiteralKeyof` priority), and without it `R` collected an empty-object
 * candidate from the misuse arm.
 *
 * @typeParam K - The literal the field-name form was written as; `string`
 *   when the function form (or nothing) was.
 * @typeParam R - What the tool's `execute` returns, failure arm included.
 * @typeParam E - The machine's event union.
 *
 * @public
 */
export type DialogSendFromGuard<K extends string, R, E> = string extends K
  ? unknown
  : unknown extends R
    ? unknown
    : [K] extends [DialogSendFromKey<Exclude<R, ToolFailure>, E>]
      ? unknown
      : { sendFrom: DialogSendFromMisuse<K, DialogSendFromKey<Exclude<R, ToolFailure>, E>> };

/**
 * The second argument of {@link Dialog.tool} (and of a gated slot tool): the
 * transition, declared AFTER the def rather than inside it.
 *
 * It exists for one reason — an inline-arrow `execute` is contextually typed
 * only once the whole object literal is, so a `sendFrom` written ABOVE it in
 * the same literal sees `result` as `unknown` (`TS18046`), and the fix was an
 * ordering rule nobody can see from the declaration. A second argument is
 * checked after the first has settled `R`, so the order inside the def no
 * longer matters. Declaring `send`/`sendFrom` in both places is refused at
 * declaration.
 *
 * @typeParam R - What the tool's `execute` returns.
 * @typeParam E - The machine's event union.
 *
 * @input
 * @public
 */
export interface DialogSendOptions<R, E, K extends string = string> {
  /** The transition the result decides — see {@link DialogGate.sendFrom}. */
  sendFrom: DialogSendFrom<R, E, K>;
}

/**
 * What makes a tool part of a dialog: where it may run, and what it advances.
 *
 * The half of {@link DialogToolDef} that is the dialog's own — the rest is
 * {@link ToolDef}'s, unchanged. Declared on its own so the gate's fields have
 * one home and `DialogToolDef` is BUILT from the two halves rather than
 * restating either; a slot-backed tool carries the same gate beside its
 * `dialog` (see `SlotDialogGate`).
 *
 * @typeParam R - What the tool's `execute` returns, as `sendFrom` reads it.
 * @typeParam E - The machine's event union.
 *
 * @input
 * @public
 */
export interface DialogGate<R, E, K extends string = string> {
  /**
   * The state(s) this tool may run in, as {@link DialogPosition.state} spells
   * them. Anywhere else the body does not run and the call is refused.
   *
   * **Omitted, the tool is legal in EVERY state and never refuses** — a tool
   * that reads or resets the dialog, or one whose only job is the envelope and
   * the `send`. It still answers the `{ ...position, result }` envelope and
   * still honours `send`/`sendFrom`.
   *
   * Every name is checked against the machine's own states when the tool is
   * DECLARED, so a typo is a throw at startup rather than a tool that is
   * silently unreachable for the life of the agent.
   *
   * **The gate holds for the SEND as well as the body.** A step's tool calls run
   * concurrently, so a sibling can move the dialog while this body is awaiting.
   * If it has left every `when` state by the time `execute` settles, the body's
   * result is still returned, but `send`/`sendFrom` is NOT applied, and the
   * position in the result says where the sibling left the conversation.
   * Otherwise the event would fire whatever transition the new state declares
   * for it, moving the dialog out of a state this tool was never allowed in.
   */
  when?: string | readonly string[];
  /**
   * Start the dialog over BEFORE the body runs — for a setup tool (`start_order`,
   * `new_claim`) that begins a fresh pass through the conversation.
   *
   * `when`, if declared, is checked against the position before the reset.
   * The reset itself is applied once every setup stage has passed — after a
   * slot tool's `require` and `prepare`, right before the body — so a tool
   * refused by its own precondition leaves the conversation where it was.
   * The post-body `send`/`sendFrom` is sent to the RESET dialog and is not
   * re-checked against `when` (it was declared for the dialog this tool just
   * started over, which `when` says nothing about). The initial state's
   * `onEnter` does not fire on a reset, the same as on a fresh session.
   */
  reset?: true;
  /**
   * The event to send once `execute` has succeeded — how the conversation moves
   * on. Omit both this and `sendFrom` for a tool that reads without advancing.
   *
   * **Nothing is sent when `execute` returns a {@link ToolFailure}.** A tool
   * that failed did not do the thing, so a dialog that advanced anyway would
   * leave the conversation a step ahead of reality — the single most expensive
   * bug this primitive can have, since every later gate is then wrong too.
   *
   * An event the CURRENT state does not declare (none of its own `on` keys,
   * nor an ancestor's) is a no-op, as it is for `Dialog.send`: XState drops an
   * unhandled event, the position is answered unchanged, and nothing is
   * logged — the same for `sendFrom`.
   */
  send?: E;
  /**
   * The event to send, decided by the RESULT — for a tool whose outcome picks
   * the transition. Return `undefined` to stay put.
   *
   * Separate from `send` rather than a union with it because a union of an
   * event and a function of one cannot be narrowed by `typeof`: an event type is
   * generic here, so TypeScript cannot rule out that it is itself callable, and
   * the check would need a cast to compile. Two fields are also the clearer
   * authoring surface — the static case stays a literal. Declaring both is an
   * error.
   *
   * **`NoInfer` is what makes the parameter mean anything.** `R` is inferred
   * from `execute`, and a bare `(result: R) => …` here puts `R` in a SECOND
   * inference position — so which one wins is decided by the object literal's
   * source order. A `sendFrom` written ABOVE `execute` inferred `R = unknown`
   * from its own parameter, and then compiled: the narrowing an author wrote it
   * for silently stopped meaning anything, with no error anywhere and no way to
   * tell the two orderings apart by reading either one. `NoInfer<R>` takes this
   * position out of the running, so `execute` decides `R` in both orderings and
   * a typo'd property is a `TS2551` in both.
   *
   * **`Exclude<…, ToolFailure>` is the other half, and it was already true at
   * run time**: the failure check returns before `sendFrom` is reached, so a
   * failure is never handed to it. Saying so in the type is what lets a body
   * declared `Order | ToolFailure` be narrowed here without the author
   * re-checking a case that cannot arrive.
   *
   * **The string form reads the event off the result** — `sendFrom: "next"`
   * sends `{ type: result.next }`, or stays put when the field is `undefined`.
   * Typed as a key whose value is `E["type"] | undefined`
   * ({@link DialogSendFromKey}), it needs no callback and so no ordering: an
   * inline `(result) => …` written ABOVE an inline-arrow `execute` still sees
   * `unknown` (`TS18046`), and the field name does not. The other way around
   * that rule is the second argument, {@link DialogSendOptions}.
   */
  sendFrom?: DialogSendFrom<R, E, K>;
}

/**
 * The authoring shape of a gated tool — {@link ToolDef} plus the
 * {@link DialogGate} that makes it part of a dialog.
 *
 * **Built FROM `ToolDef`, not copied from it.** Every field but `execute` is
 * `ToolDef`'s own — `description`, `inputSchema`, `onError`, `messages`, and
 * whatever `ToolDef` grows next — and `execute` is restated only because a gated
 * body may return a {@link ToolFailure} beside `R` (see below). The copy this
 * replaced restated three fields, and the one it missed was `messages`: a gated
 * tool could not declare tool-call speech at all, although `dialog.tool`
 * spreads the def and the runtime would have spoken it.
 *
 * **`onError`'s answer goes to the model AS THE RESULT, so it carries no
 * {@link DialogToolResult} envelope and the dialog does not move.** The handler
 * runs after the gated call has already unwound, which is past the point where
 * `send`/`sendFrom` could have fired — the same answer a RETURNED
 * {@link ToolFailure} gets, for the same reason: a tool that failed did not do
 * the thing. What differs is the SHAPE: where a success carries `state`, `done`
 * and `result`, the model reads the handler's failure or string, so a handler
 * whose message names where the conversation is has to say so itself. A
 * REFUSAL — the model calling this tool from a state `when` does not name — is
 * not a throw and never reaches it.
 *
 * **A `messages.failed` line fires on a refusal**, because a refusal is a
 * {@link ToolFailure} result like any other. A tool whose refusal should be
 * phrased by the model (it carries the state's own instruction) declares
 * `failed` with `role: "system"`, or none at all.
 *
 * @typeParam P - The tool's input schema.
 * @typeParam R - What `execute` returns.
 * @typeParam E - The machine's event union.
 *
 * @input
 * @public
 */
export interface DialogToolDef<
  P extends ToolInputSchema | undefined,
  R,
  E,
  K extends string = string,
> extends Omit<ToolDef<P, R>, "execute">,
    DialogGate<R, E, K> {
  /**
   * The tool body. Runs only in one of `when`'s states.
   *
   * May be async: the result is AWAITED before the failure check and the
   * transition, so `sendFrom` and `result` both see the settled value. Unlike
   * {@link SessionSlot.updateTool} there is no synchronous requirement here —
   * this opens no mutation window around the body, only inside `send`.
   *
   * **`ToolFailure` is in the return type rather than in `R`**, which is what
   * lets `sendFrom` be typed over the SUCCESS value alone. A body that can fail
   * is the ordinary case — it is how a tool reports something the model should
   * recover from — and folding the failure into `R` made every `sendFrom`
   * narrow a value it is never handed: the failure check returns before it runs.
   */
  execute(args: InferSchemaOutput<P>, ctx: ToolContext): R | ToolFailure | Promise<R | ToolFailure>;
}

/**
 * A session event as a dialog names it: the wire type under a leading `@`.
 *
 * `"@session.timedOut"`, `"@speech.started"`, `"@userTranscript.committed"` —
 * every {@link SessionEventType} is one of these, and nothing else is. The
 * prefix is a NAMESPACE rather than decoration: an author's own event names are
 * unconstrained, so a dialog that declared `on: { "reply.completed": … }` for
 * its own purposes would otherwise start firing on every reply the agent made.
 *
 * Declaring one is what lets a dialog move on something the model did not do —
 * the caller went quiet (`"@session.timedOut"`, the idle watchdog ONLY), barged
 * in, said something that called no tool, or the session stopped for any
 * reason: a hang-up, a dropped connection, `endSession(ctx)` or the idle
 * timeout (`"@session.stopped"`, whose `reason` says which). A transition on
 * `"@session.stopped"` is committed before the session's state is kept for the
 * resume window, so a resumed session finds the dialog where the stop left it.
 * The runtime sends them through {@link Dialog.receive}, which is wired up by
 * listing the dialog in {@link AgentDeclaration.dialogs}.
 *
 * @public
 */
export type DialogSessionEventName = `@${SessionEventType}`;

/**
 * A per-state deadline: how long the dialog may stay here, and what to send
 * when it has been that long. See {@link DialogStateSpec.timeout}.
 *
 * @input
 * @public
 */
export interface DialogTimeoutSpec {
  /** How long the dialog may remain in this state, in milliseconds. */
  afterMs: number;
  /**
   * The event to send when it has been. Must name an event this state's own
   * `on` map declares — or one declared by a state containing it, since being
   * in a state is being in all of them — and that is checked when the dialog is
   * DECLARED: a deadline sending an event nothing handles fires into silence
   * and leaves the conversation exactly where it was.
   */
  send: string;
}

/**
 * A deadline as {@link Dialog.timeout} reports it: how long, and the event to
 * send.
 *
 * The event is built for the caller rather than left as a name, so a runtime
 * arming this deadline hands the result straight back to {@link Dialog.send}
 * and never has to know how `timeout.send` is spelled.
 *
 * `E` is the dialog's own event union, so that hand-back type-checks with no
 * cast: `flow.send(ctx, flow.timeout(ctx)!.event)`. It is sound because
 * `dialog()` already refuses, at declaration, a `timeout.send` naming an event
 * the state does not handle. The `& { readonly type: string }` keeps the event
 * readable as an event for an ERASED dialog (`AnyDialog`'s `E` is `unknown`),
 * which is how the runtime arms every deadline; for a concrete union it adds
 * nothing.
 *
 * @typeParam E - The dialog's event union, as {@link Dialog.send} takes it.
 * @input
 * @public
 */
export interface DialogTimeout<E = { type: string }> {
  /** {@link DialogTimeoutSpec.afterMs}, from the state in force. */
  readonly afterMs: number;
  /** The event to send when the deadline passes — one of the dialog's own. */
  readonly event: E & { readonly type: string };
}

/**
 * The per-state voice settings a dialog declares — what {@link Dialog.voiceConfig}
 * answers with, from the deepest active state that declares any of them.
 *
 * Every field is plain JSON, which is a requirement rather than a coincidence:
 * these ride in the state node's `meta`, and a dialog's snapshot is persisted
 * through `structuredClone` for a `durable` session.
 *
 * @input
 * @public
 */
export interface DialogVoiceConfig {
  /**
   * How interruptible the agent is here — the agent's own
   * `PipelineTuning["interruption"]`, verbatim, overriding it field by field
   * while this state is active (`"off"`: nothing cuts the agent off).
   */
  readonly interruption?: PipelineTuning["interruption"];
  /** The model's tool-choice policy while this state is active. */
  readonly toolChoice?: ToolChoice;
  /** The model's sampling temperature while this state is active. */
  readonly temperature?: number;
}

/**
 * One state of a {@link DialogSpec} — the plain-object form of a dialog's shape.
 *
 * It began as the six things every dialog in the templates actually used, and
 * they were not a subset chosen for convenience: a dialog's snapshot is
 * PERSISTED, so it must survive `structuredClone`, which rules out guards,
 * actions, context and invoked actors by construction. What was left was an
 * XState `setup({ types: {} as { events: … } })` block whose event union
 * restated every name already written in the `on` maps, and a
 * `meta: { instruction }` wrapper around every line of guidance.
 *
 * The six became eleven when a dialog had to be able to describe a CALL rather
 * than a form: a deadline (`timeout`) and the per-phase voice knobs
 * (`interruption`, `toolChoice`, `temperature`). Every one of
 * them is plain JSON and rides in the same `meta` the instruction does, so the
 * constraint above is untouched and a `durable: true` dialog written before any
 * of this resumes byte-identically — a state declaring none of them compiles to
 * a node with no `meta` at all.
 *
 * **What is deliberately NOT here is `after`.** XState's delayed transitions are
 * timers owned by a running actor, and a dialog's actor is created, sent to,
 * persisted and stopped inside one synchronous window, so a dialog can never
 * fire one. Declaring it throws at declaration and the message names `timeout`,
 * which is the deadline a runtime can actually arm.
 *
 * **Nor is a per-state `voice`.** The TTS voice is fixed when the provider
 * stream opens, so no transport can change it mid-call, and a knob nothing
 * applies is not allowed on the contracted surface. Declaring one throws at
 * declaration and the message names the agent-level setting,
 * `agent({ tts: assemblyAITts({ voice }) })`.
 *
 * **The reason to type it is a SILENT failure, not the line count.** The
 * instruction is read back out of `meta` untyped (`_dialog-snapshot.ts`), and
 * XState types `meta` as `Record<string, any>` unless a machine declares
 * `types: {} as { meta: … }` — which no template did. So `instructions`
 * (plural), or the field one nesting level off, compiled, deployed, and
 * produced refusals carrying no recovery text at all: exactly the failure the
 * `when` gate exists to prevent, arriving through the field that is supposed to
 * explain it. A declared `instruction?: string` makes that a typo the compiler
 * catches.
 *
 * A dialog that needs anything beyond these six passes a machine instead — the
 * {@link dialog} overload taking one is not going away, and `procedure()` is
 * where full XState lives.
 *
 * @input
 * @public
 */
export interface DialogStateSpec {
  /**
   * What the agent is supposed to be doing here, in this state's own words.
   * Becomes {@link DialogPosition.instruction} while the state is active, which
   * is what a refusal quotes and what every gated tool's result carries.
   */
  instruction?: string;
  /**
   * The transitions out of this state: event name to target state, exactly as
   * an XState `on` map spells it. Every key here joins the event union
   * {@link Dialog.send} and a gated tool's `send`/`sendFrom` accept, so an
   * event a spec never declares is a compile error rather than an event
   * silently ignored at run time.
   *
   * A key starting with `@` is a SESSION event instead — see
   * {@link DialogSessionEventName}. Those are validated against the wire
   * vocabulary at declaration and are deliberately kept OUT of the union above:
   * an author does not send `@speech.started` by hand, the runtime does.
   */
  on?: Record<string, string>;
  /**
   * How long the dialog may stay in this state, and what to send when it has
   * been that long. See {@link DialogTimeoutSpec}.
   *
   * The declarative half of a deadline: nothing here starts a timer, because a
   * dialog holds no live actor to run one. The runtime reads it through
   * {@link Dialog.timeout} for the state the conversation is actually in and
   * arms it around the turn — which is why `send` has to name an event this
   * state (or one containing it) already handles, checked at declaration.
   */
  timeout?: DialogTimeoutSpec;
  /**
   * How interruptible the agent is here — the same
   * `PipelineTuning["interruption"]` the agent declares, overriding it field by
   * field while this state is active. A disclosure state may need to FINISH
   * (`"off"`); a menu state wants `{ minWords: 1 }` so a caller can cut in on
   * the first word. See {@link InterruptionTuning}.
   */
  interruption?: PipelineTuning["interruption"];
  /** The model's tool-choice policy while this state is active. */
  toolChoice?: ToolChoice;
  /** The model's sampling temperature while this state is active. */
  temperature?: number;
  /**
   * The persona that speaks while the conversation is in this state, by name —
   * one of the agent's `personas`. It PINS: `Roster.handoff` to anyone else
   * is refused until the dialog moves on, and the pin is a property of the
   * position rather than a write, so a resumed session is pinned the same way.
   * Checked against the roster by `agent()`.
   */
  persona?: string;
  /**
   * Run when the dialog ENTERS this state — by {@link Dialog.send} or
   * {@link Dialog.receive}, synchronously, inside the same mutation window the
   * position moves in, after the new position has been written to the draft.
   *
   * For the side effect a phase change owns: clearing a scratch slot on
   * `checkout`, stamping a timestamp on `escalated`. It is handed the
   * {@link SlotHolder} the move came through, so it can write OTHER slots; a
   * `send`/`reset` of this dialog from inside it throws (the window is open),
   * and a throw discards the move — nothing is stored, the caller sees the
   * error.
   *
   * **Synchronous, like every slot mutation**: a thenable return is not
   * awaited. **XState's entry semantics**: a nested state fires its parent's
   * hook and then its own; a self-transition does not re-enter. **A restored
   * snapshot does not re-fire it**, nor does a fresh session installing the
   * initial state, nor {@link Dialog.reset} — only a move does.
   *
   * A function, so it is the one field of a state that does not ride in the
   * machine's `meta`; the spec form only (a machine passes XState's own `entry`).
   */
  onEnter?: (ctx: SlotHolder) => void;
  /** Whether reaching this state ENDS the dialog — XState's `type: "final"`. */
  final?: true;
  /** For a state with `states`: which child it starts in. */
  initial?: string;
  /** Nested states, addressed as `parent.child` by `when` and by `matches`. */
  states?: Record<string, DialogStateSpec>;
}

/**
 * A dialog's shape as a plain state map — the argument to the {@link dialog}
 * overload that takes no XState machine. See {@link DialogStateSpec}.
 *
 * @input
 * @public
 */
export interface DialogSpec {
  /** Which state a fresh dialog starts in. */
  initial: string;
  /** The states, keyed by the name `when` and {@link DialogPosition.state} use. */
  states: Record<string, DialogStateSpec>;
}

/**
 * Every event name the `on` maps of a `states` map declare, at every depth.
 *
 * Exported, and owned by the `dialog` capability, because {@link DialogEvent} is
 * written in terms of it and a type a signature reaches but nobody can import is
 * a shape an author has to satisfy without being able to name.
 *
 * Distributed over the map's VALUES first, because `keyof` a UNION of `on` maps
 * is the INTERSECTION of their keys — i.e. `never` for any dialog with more than
 * one state, which is a spec whose events all type-check as nothing at all.
 *
 * The recursion is bounded by {@link DialogStateSpec} declaring `states` as
 * OPTIONAL: `{ states?: … }` does not match `{ states: infer N }`, so walking
 * the bare constraint — which is what `dialog<const S extends DialogSpec>` makes
 * the compiler do while checking the overload — stops at the first level instead
 * of chasing a self-referential type forever. Making that property required
 * would reintroduce a `TS2589` on a declaration nobody has written yet.
 *
 * @public
 */
export type DialogEventNames<M> =
  M extends Record<string, unknown>
    ? M[keyof M] extends infer C
      ? C extends unknown
        ?
            | (C extends { on: infer O } ? Extract<keyof O, string> : never)
            | (C extends { states: infer N } ? DialogEventNames<N> : never)
        : never
      : never
    : never;

/**
 * The event union a {@link DialogSpec} declares — synthesized from its `on`
 * keys at every depth.
 *
 * This is what a spec-declared dialog gets INSTEAD of the `setup({ types: {} as
 * { events: … } })` block it replaces: the names are already written in the
 * `on` maps, so restating them is a second source of truth that can disagree
 * with the first. `dialog.send`, `send` and `sendFrom` are typed against it, so
 * a misspelled event is a compile error at the call site rather than an event
 * XState quietly ignores.
 *
 * **The `@` names are SUBTRACTED**, which is the one thing this union does that
 * the `on` maps do not say by themselves. A session-event transition is driven
 * by the runtime — nobody writes `dialog.send(ctx, { type: "@speech.started" })`
 * — so leaving those names in would put a dozen events an author must never
 * send by hand into the autocomplete for the one they must. See
 * {@link DialogSessionEventName}; {@link Dialog.receive} is how they arrive.
 *
 * @public
 */
export type DialogEvent<S extends DialogSpec> =
  Exclude<DialogEventNames<S["states"]>, `@${string}`> extends infer N
    ? N extends string
      ? { type: N }
      : never
    : never;

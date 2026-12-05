---
summary: >-
  What each dialog voice knob can and cannot do
read_when: >-
  working on `dialog()` or its per-state voice knobs
---

# Dialogs, wired to a session

Reference for `runtime/dialogs.ts`, `runtime/dialog-knobs.ts` and
`transports/pipeline/knobs/dialog.ts` — the runtime half of `dialog()`. A
SIBLING of the package guide rather than a section of it, per the root
`AGENTS.md`: this is read once you are already changing the dialog bridge, and
none of it is needed to work elsewhere in the package. `packages/aai/CLAUDE.md`
owns the authoring half; `sdk/dialog.ts` owns the gate.

## What declaring a dialog on the agent buys

`agent({ dialogs })` is a host-only field, and it is what WIRES a dialog rather
than a formality. Everything `dialog()` promises beyond the tool gate happens
when no tool is running, which is why none of it could work from inside one:

| Promise                                                 | Where                                                    | Reaches                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------- |
| session events move it (`@`-prefixed transitions)       | `SessionDialogs.observe`, called by `session/emitter.ts` | every transport                                                           |
| the active instruction reaches the model on EVERY turn  | `SessionSystemPrompt.setSuffix`                          | pipeline, OpenAI Realtime (see the package guide's per-turn prompt table) |
| a per-state `timeout` is armed and fired                | `createRestartableTimer` per dialog                      | every transport                                                           |
| `interruption` / `toolChoice` / `temperature` per state | `PipelineTransportOptions.dialogTurn`                    | **pipeline only**                                                         |
| `voice` per state                                       | refused by `dialog()` at declaration                     | **nothing — no transport can apply it**                                   |

An UNDECLARED dialog is unchanged: its tool gate, `send`, `position` and
`projection` all work exactly as they did, and an author can still drive one by
hand from an `events` handler (`claim.receive(ctx, e)` — a `SessionEventContext`
IS a `SlotHolder`).

### A hang-up is `@session.stopped`, never `@session.timedOut`

`session.timedOut` is the idle watchdog and nothing else. Every stop — a normal
close (`"hangup"`), a lost connection or runtime shutdown (`"disconnect"`),
`endSession(ctx)` (`"ended"`), the idle close (`"idle"`) — emits
`session.stopped` FIRST in `session/core.ts`'s `stop()`, with the cause noted
beforehand through `ServerSession.noteStopReason` (first note wins; `attach.ts`
notes the close code and `endSession`, the idle watchdog notes itself). Its
transition is committed by the bridge, and `attachSessionState` awaits a flush
before scheduling the resume sweep, so a `?sessionId=` resume rehydrates the
position the stop left. A resume TAKEOVER notes `"superseded"`, which emits
nothing: the caller is still there and both sessions share one id's state.

## The four decisions

### The bridge runs BEFORE the agent's `events` hooks

The emitter's order is record → send → **dialogs** → hooks → commit. A dialog is
part of the session's STATE; a hook is an observer of what the session did, and
by the time an observer runs everything the event caused should already have
happened. So a `"session.timedOut"` handler reading `claim.position(ctx)` sees
the state the dialog moved TO — the state it declared a transition to precisely
in order to handle that event. The other order hands that handler the state the
call has just left, silently, with nothing in the handler to tell.

Nothing wants the other order: no part of the runtime reads a hook's result, and
a hook that drives the dialog by hand is idempotent against the bridge (the
machine has taken the transition, and the same event offered again finds nothing
that handles it).

### Two dialogs concatenate in DECLARATION order

One suffix section, one line per dialog whose active state declares an
`instruction`, in the order `agent({ dialogs })` lists them. Declaration order
is the only order an author wrote down and can see; sorting by key would be
arbitrary, and "last dialog wins" would silently drop the instruction of every
dialog but one, which is the opposite of what declaring two of them asks for. A
state with nothing to say contributes NOTHING — not a blank line, not a
placeholder — and when no dialog contributes, the suffix is `""` and
`SessionSystemPrompt.resolve()` hands back the base string ITSELF.

The VOICE KNOBS merge on a different rule, per KEY with the last declaration
winning, and the asymmetry is not an oversight. Inside one dialog the states are
NESTED, so a phase that pins a tool and a barge-in together means them together
and `toVoiceConfig` is deepest-DECLARATION for that reason. Two dialogs have no
containment relation — neither is a special case of the other — so there is no
"together" to preserve and per-key is the only merge with a meaning. Last writer
wins is what `composePreparers` already does one layer down.

### The deadline clock runs from the dialog's last MOVE

Armed on state entry, re-armed every time the dialog MOVES — including a SELF
transition, which is a move even though the state path is unchanged — and
extended by nothing else. Both shapes a voice call wants are then expressible,
with the runtime guessing nothing:

- **A silence ladder** wants "since we last heard anything". Declare the
  hearing: `on: { "@userTranscript.committed": "listening" }` on the state
  itself is a self transition, so every committed utterance restarts the window
  and only real silence reaches the deadline.
- **An abandonment or escalation deadline** wants wall clock from entry — "still
  verifying after three minutes". Declare no transition on the chatter and the
  window is never extended by it.

A runtime rule instead ("reset on any user speech") would have made the second
unexpressible on any caller who talks, and would have given one written
declaration two meanings depending on which events happened to arrive. The
author names the events that count, which is what `@`-prefixed transitions
already are.

**A move is detected by a WRITE, not by a position comparison.**
`Dialog.receive` writes the slot when — and only when — the active state handled
the event, and it returns the position either way, so comparing positions cannot
see a self transition. The bridge therefore offers events through a
write-counting `SlotStore`, the same instrument `session/emitter.ts` uses on a
hook's context and for the same reason: the commit is what a move costs, and
almost every session event reaches a dialog that declares no transition on it.

**The armed STATE is recorded with the deadline**, because a gated tool can move
the dialog without the bridge seeing it (a tool writes through the executor's
own slot view). At fire time the position is re-read: a mismatch re-arms from
where the dialog actually is instead of firing a transition the conversation has
left.

### All three voice knobs are live; a per-state `voice` is refused

`transports/pipeline/knobs/dialog.ts` carries the table. The short version:

- **`interruption`** — live. The two interim gates in
  `transports/pipeline/speech/user-speech.ts` are read at the moment a partial
  is classified, so they became thunks. `interruption: "off"` is an infinite
  word threshold (the transport's `minBargeInWords: Infinity`): both gates are
  `words >= threshold` tests, so an unreachable threshold is exactly "the agent
  finishes its sentence". The word COUNT is still computed, so a caller talking
  over a disclosure is still transcribed, still opens the speaking edge, and is
  still answered once the reply ends.
- **`toolChoice` / `temperature`** — live, and **per STEP** rather than per
  turn. They arrive as a `prepareStep` preparer composed before
  `forceFinalAnswer`, which is the stronger place: a gated tool can move the
  dialog in the MIDDLE of a turn, so the step after it already runs under the
  next state's knobs. And `forceFinalAnswer` keeps its override of `toolChoice`
  on the reserved answering step, so a state pinning a tool cannot un-reserve
  the one step that exists so the model has no move left but to speak.
- **A demanding `toolChoice` lets go once a step obeys it, for the rest of the
  reply** (`createPinRelease` in `src/_prepare-step.ts`; a persona's pin too).
  The AI SDK fails a step sent with a demand that answers in text
  (`ToolChoiceViolationError`), so a pin held after its tool ran would leave a
  compliant model nothing to do but call it again until `forceFinalAnswer`. Only
  a step SENT with the pin counts, so the call that moved the dialog into a
  `"required"` state does not satisfy it; each reply re-arms it.
- **`voice`** — impossible, so not a knob. `TtsOpenOptions` carries no voice: it
  is baked into the DESCRIPTOR that produced the opener, and the open happens
  once per session; changing it mid-call means closing the socket and dialling a
  new one, a gap in the agent's own sentence. `dialog()` refuses it at
  declaration in both forms (`assertNoSpecDelays`/`assertNoStateVoice`,
  `aai/src/sdk/_dialog-events.ts`), and `toVoiceConfig` never reads it, so it
  cannot shadow a parent's live knobs.
- **The dialogs are PRIMED on the first session event, not when they are
  bound.** A resume hydrates the slot store inside `core.start()`, which runs
  after `createSession` returns. Reading a dialog before that stores the
  machine's fresh initial snapshot over a position the caller had already
  reached, and the call resumes at the top of a script it was halfway through.
  By the first event (`session.configured` at the handshake) the hydrate has
  landed.
- **A transition's own commit does not re-enter the dialogs.** A move writes a
  slot, a write needs a commit, and a commit emits `state.updated` — a session
  event a dialog may declare a transition on. The whole settle runs under a
  latch; an event emitted while it is held is recorded and sent to the client
  like any other and offered to no dialog. Same shape and same argument as the
  emitter's `announcing` guard one layer up. Both `runtime/dialogs.test.ts` and
  `session/emitter.test.ts` A/B it.
- **`refreshSystemPrompt` is called only when the rendered suffix CHANGED.** The
  suffix thunk itself always renders fresh, so pipeline mode is correct with no
  push at all; the push exists for a service holding its instructions as session
  state (OpenAI Realtime), where it is a `session.update` frame and the VAD
  state behind it. A move that changes no words pushes nothing.
- **A move the bridge cannot see leaves the pushed prompt stale until the next
  one.** A gated tool's transition is that move — but it is also the one case
  the model already learns about, because `DialogToolResult` carries the
  position into the tool result on exactly the turn it moved. Pipeline mode is
  unaffected either way.
- **Preemptive generation is turned OFF for a session whose dialogs vary the LLM
  knobs.** The speculation decides once, from the SESSION's `toolChoice`,
  whether speculating is free at all, so a state that pins a tool would make
  every speculation end at the tool boundary with the gate still believing it
  was free. Conservative in one direction on purpose: a dialog declaring only
  `interruption` turns it off too, and preemptive generation ships off by
  default.
- **A throwing dialog is contained PER DIALOG**, exactly as the emitter's two
  hook slots are — they are independent declarations, and this runs from
  transport event dispatch with nothing above it to catch a throw.
- **Deadlines are disarmed when the session stops** (`SessionDialogs.stop`,
  called from `attachSessionState`'s release). A pending `setTimeout` keeps the
  event loop alive and would fire into a session whose slot cache has been
  swept.

### A state may PIN a persona

`DialogStateSpec.persona` names a `speaks: true` entry of `agent({ roster })`,
and `Roster.position` answers it for as long as the conversation is in that
state — a property of the POSITION rather than a write, so a resumed session is
pinned the same way and `handoff` to anyone else is refused until the dialog
moves. `agent()` checks the name against the roster at declaration. The bridge
here does not apply it: `runtime/personas.ts` re-renders the persona section on
the `state.updated` a move commits, which is what pushes a pin change to a
transport holding its prompt as session state.

## Not done

- **A transition cannot run a TOOL, so a state whose exit must also mutate a
  slot cannot safely be timed out.** A deadline and a session event both SEND AN
  EVENT: the dialog moves, and nothing else does. That is fine when the target
  is terminal — `retail-orders-agent` and `travel-concierge-agent` both carry
  `"@session.timedOut"` (and the latter `"@session.stopped"`) into a `final`
  state, where the point is that nothing acts again and nobody reads the staged
  change either. It is NOT fine for the shape it most looks like: a `timeout` on
  a confirmation gate that returns to the browsing state would move the position
  while `pending` still holds a staged change, which is exactly the
  position/store disagreement `retail-orders-agent/store.ts` argues against in
  its own note on why `IDENTIFIED` is not declared on `serving`. Closing it
  means letting a transition name a tool, which is a real design question — a
  tool body is async and a dialog's mutation window is not — and not a gap to
  paper over at a call site.

- **`voice` on the AssemblyAI S2S transport.** That service takes `voice` in
  `session.update`, so a per-state voice is reachable there in a way it is not
  on the pipeline. Wiring it means deciding what a mid-call `session.update`
  costs (the service re-derives VAD state, the same reason `refreshSystemPrompt`
  is change-gated), re-admitting the field on `DialogStateSpec` (on
  `/experimental` first), and a transport-aware warning for the pipeline.
- **A dialog's deadline does not survive a process restart.** It is a
  `setTimeout` in this process; a session that resumes onto a replacement
  process re-arms from the state it hydrates into, with the elapsed window lost.
  Making it durable means a wake hint beside the workflow one, which is its own
  change.

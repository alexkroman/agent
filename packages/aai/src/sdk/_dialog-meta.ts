// Copyright 2026 the AAI authors. MIT license.
/**
 * What a dialog state's `meta` CARRIES, and how it is read back.
 *
 * A state node's `meta` was one string — the `instruction` a refusal quotes —
 * and reading it was four lines in `_dialog-snapshot.ts`. It carries a voice
 * call's per-phase settings now (a deadline, a barge-in policy, the two model
 * knobs), and every one of them is read back by the
 * SAME rule from the SAME place, so the rule and the field list belong in one
 * module rather than repeated per getter.
 *
 * ## `meta` is the only place a per-state setting can live
 *
 * XState carries `meta` through `getPersistedSnapshot`/`createActor({ snapshot
 * })` untouched — it is part of the machine DEFINITION, not of the snapshot, so
 * it costs the stored value nothing and cannot go stale against a resumed
 * session. That is why the settings go here rather than into a table beside the
 * machine: `getMeta()` on a live snapshot answers for exactly the states the
 * dialog is in, parents included, which is the question every reader here asks.
 *
 * The price is that `meta` is typed `Record<string, any>` by XState unless a
 * machine declares `types: {} as { meta: … }`, which is precisely the silent
 * failure {@link DialogStateSpec} was introduced to close: a misspelled
 * `instructions` compiled, deployed, and produced refusals with no recovery
 * text. So every reader below VALIDATES the value it finds rather than trusting
 * it — on the machine form there is nothing else standing between a typo and a
 * setting that silently does not exist.
 *
 * ## Deepest active state wins, and it does not MERGE
 *
 * `getMeta()` is keyed `"<machineId>.<statePath>"` for every ACTIVE node, so a
 * nested state's entry and its parent's both appear and the deepest key is the
 * longest one. Whichever node declares the field DEEPEST supplies it, and a
 * parent contributes nothing to it — the rule `toInstruction` has always used,
 * for the reason it states: a merge would let a parent's general guidance
 * override the specific state the caller is actually in.
 *
 * {@link toVoiceConfig} applies that per DECLARATION rather than per field: the
 * deepest state that declares ANY voice knob supplies the whole config. A phase
 * that pins `interruption` and `toolChoice` together means them together — a
 * per-field merge would hand a disclosure state its parent's interruptible
 * barge-in while honouring its own tool pin, which is the half-applied policy
 * this is here to avoid. Only LIVE knobs take part: a per-state `voice` is
 * refused at declaration in both forms (`_dialog-events.ts`), and it is never
 * read here either, so even a `meta` that slipped past that check could not make
 * a state the "deepest declaration" and shadow a parent's live knobs.
 *
 * Internal (`_`-prefixed, per the repo's file-naming rules): nothing outside
 * this package may import it. `dialog()` is the public surface.
 */

import type { PipelineTuning } from "./agent-tuning.ts";
import type {
  DialogStateSpec,
  DialogTimeout,
  DialogTimeoutSpec,
  DialogVoiceConfig,
} from "./dialog-types.ts";
import { isRecord } from "./is-record.ts";
import { omitUndefined } from "./omit-undefined.ts";
import type { ToolChoice } from "./tool-def.ts";

/**
 * The `meta` a {@link DialogStateSpec} state compiles to, or `undefined` when
 * it declares nothing.
 *
 * The wrapper is applied ONCE, here — `meta.instruction` is what
 * {@link toInstruction} reads back, and the whole reason the spec form exists is
 * that XState cannot type that key. `undefined` rather than an empty object so a
 * state declaring none of these carries no `meta` at all, which is what keeps
 * the compiled machine (and so `getMeta()`, and so every reader here)
 * byte-identical to what a spec with no settings produced before they existed.
 */
export function toStateMeta(state: DialogStateSpec): Record<string, unknown> | undefined {
  const meta = omitUndefined({
    instruction: state.instruction,
    timeout: state.timeout,
    interruption: state.interruption,
    toolChoice: state.toolChoice,
    temperature: state.temperature,
    persona: state.persona,
  });
  return Object.keys(meta).length === 0 ? undefined : meta;
}

/** The persona the active state pins, from the DEEPEST node that names one. */
export function toPersona(meta: Record<string, unknown>): string | undefined {
  return deepest(meta, (declared) =>
    typeof declared.persona === "string" ? declared.persona : undefined,
  );
}

/**
 * Every persona name any state of `machine` pins, for `agent()` to check
 * against the roster at declaration — a name no persona carries would
 * otherwise be a pin that throws on the first turn the dialog reaches it.
 * Walks the machine's own nodes, so it sees the machine form too.
 */
export function declaredPersonas(machine: { states: Record<string, unknown> }): Set<string> {
  const names = new Set<string>();
  const walk = (states: Record<string, unknown>): void => {
    for (const node of Object.values(states)) {
      if (!isRecord(node)) continue;
      if (isRecord(node.meta) && typeof node.meta.persona === "string")
        names.add(node.meta.persona);
      if (isRecord(node.states)) walk(node.states);
    }
  };
  walk(machine.states);
  return names;
}

/**
 * The deepest active state's declaration of one setting.
 *
 * `read` is handed each active node's own `meta` record and answers `undefined`
 * for "this node does not declare it", which is what makes the depth rule apply
 * to the DECLARING node rather than to the deepest node overall: a leaf with no
 * `interruption` does not shadow the parent that set one.
 *
 * Ties keep the LAST entry seen. `getMeta()` has one key per active node and no
 * two of them are the same length unless they are in different parallel
 * regions, where either answer is as good as the other and neither is a merge.
 */
function deepest<T>(
  meta: Record<string, unknown>,
  read: (declared: Record<string, unknown>) => T | undefined,
): T | undefined {
  let deepestKey = "";
  let found: T | undefined;
  for (const [key, value] of Object.entries(meta)) {
    if (!isRecord(value)) continue;
    const declared = read(value);
    if (declared === undefined || key.length < deepestKey.length) continue;
    deepestKey = key;
    found = declared;
  }
  return found;
}

/**
 * The active state's declared instruction, from the DEEPEST node that has one.
 *
 * Moved here from `_dialog-snapshot.ts` when the other two readers were written
 * — all three answer the same question of the same object, and one of them
 * should not be able to change its depth rule while the others keep the old one.
 */
export function toInstruction(meta: Record<string, unknown>): string | undefined {
  return deepest(meta, (declared) =>
    typeof declared.instruction === "string" ? declared.instruction : undefined,
  );
}

/**
 * One state's declared deadline, validated — the raw `meta.timeout` read.
 *
 * Exported because the DECLARATION check needs it too: `_dialog-events.ts` reads
 * each state node's own `meta` to verify that `send` names an event something
 * can actually handle, and a second copy of "what counts as a timeout" is how
 * the check and the reader come to disagree about which states have one.
 *
 * `afterMs` must be finite and positive: `0` and `NaN` both read as "no
 * deadline" to every plausible consumer, and a negative one is a deadline that
 * has already passed, so accepting any of them would put a runtime in the
 * position of inventing the meaning.
 */
export function declaredTimeout(declared: Record<string, unknown>): DialogTimeoutSpec | undefined {
  const timeout = declared.timeout;
  if (!isRecord(timeout)) return undefined;
  const { afterMs, send } = timeout;
  if (typeof afterMs !== "number" || !Number.isFinite(afterMs) || afterMs <= 0) return undefined;
  return typeof send === "string" && send !== "" ? { afterMs, send } : undefined;
}

/**
 * The deadline in force where the dialog is now, as the event it would send.
 *
 * The event is built here rather than by the caller so that the one place that
 * knows `timeout.send` is an event NAME is the one place that turns it into an
 * event OBJECT — a runtime arming this deadline sends it back through
 * {@link Dialog.send} and never has to know that spelling.
 */
export function toTimeout(meta: Record<string, unknown>): DialogTimeout | undefined {
  const declared = deepest(meta, declaredTimeout);
  return declared === undefined
    ? undefined
    : { afterMs: declared.afterMs, event: { type: declared.send } };
}

/**
 * `"off"`, or the `InterruptionTuning` object — anything else is not one.
 * Read field by field off untyped `meta`, so a misspelled key reads as absent.
 */
function toInterruption(value: unknown): PipelineTuning["interruption"] | undefined {
  if (value === "off") return value;
  if (!isRecord(value)) return undefined;
  const { minWords, minDurationMs, backoffMs, continuationWindowMs, resumeFalseInterruption } =
    value;
  return omitUndefined({
    minWords: typeof minWords === "number" ? minWords : undefined,
    minDurationMs: typeof minDurationMs === "number" ? minDurationMs : undefined,
    backoffMs: typeof backoffMs === "number" ? backoffMs : undefined,
    continuationWindowMs:
      typeof continuationWindowMs === "number" ? continuationWindowMs : undefined,
    resumeFalseInterruption:
      typeof resumeFalseInterruption === "boolean" ? resumeFalseInterruption : undefined,
  });
}

/** See {@link ToolChoice}: three names, or the one-tool form. */
function toToolChoice(value: unknown): ToolChoice | undefined {
  if (value === "auto" || value === "required" || value === "none") return value;
  if (!isRecord(value) || value.type !== "tool") return undefined;
  return typeof value.toolName === "string"
    ? { type: "tool", toolName: value.toolName }
    : undefined;
}

/** One state's voice knobs, or `undefined` when it declares none of them. */
function declaredVoiceConfig(declared: Record<string, unknown>): DialogVoiceConfig | undefined {
  const config = omitUndefined({
    interruption: toInterruption(declared.interruption),
    toolChoice: toToolChoice(declared.toolChoice),
    temperature: typeof declared.temperature === "number" ? declared.temperature : undefined,
  });
  return Object.keys(config).length === 0 ? undefined : config;
}

/**
 * The voice settings in force where the dialog is now — see the module doc for
 * why this is deepest-DECLARATION rather than a per-field merge.
 */
export function toVoiceConfig(meta: Record<string, unknown>): DialogVoiceConfig | undefined {
  return deepest(meta, declaredVoiceConfig);
}

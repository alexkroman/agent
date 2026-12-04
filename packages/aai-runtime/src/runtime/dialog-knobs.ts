// Copyright 2026 the AAI authors. MIT license.
/**
 * Whether any declared dialog state carries a knob the pipeline applies, and the
 * translation of those knobs into per-turn settings.
 *
 * `transports/pipeline/knobs/dialog.ts` carries the table of where each knob is
 * fixed. There are three — `interruption`, `toolChoice`, `temperature` — and all
 * three are live. A per-state `voice` cannot be applied (the TTS voice is fixed
 * when the provider stream opens), so `dialog()` refuses it at declaration and
 * no state this module walks can carry one.
 */

import type { AnyDialog, SlotHolder } from "@alexkroman1/aai";
import { isRecord, omitUndefined } from "@alexkroman1/aai/utils";
import type { AnyStateMachine } from "xstate";
import { type DialogTurnKnobs, interruptionKnobs } from "../transports/pipeline/index.ts";

/** The knobs a declared state may carry that the pipeline DOES apply per state. */
const LIVE_KNOBS = ["interruption", "toolChoice", "temperature"] as const;

/** Every state node under a machine's root, and the root itself. */
function nodesOf(machine: AnyStateMachine): readonly AnyStateMachine["root"][] {
  const out: AnyStateMachine["root"][] = [machine.root];
  const walk = (node: AnyStateMachine["root"]): void => {
    for (const child of Object.values(node.states)) {
      out.push(child);
      walk(child);
    }
  };
  walk(machine.root);
  return out;
}

/**
 * One state's own `meta`, or undefined when it declares none.
 *
 * XState types `meta` as `Record<string, any>` unless a machine declares
 * `types: {} as { meta: … }`, and no dialog does — which is the whole reason
 * `DialogStateSpec` exists. So it is read as `unknown` and guarded, exactly as
 * `_dialog-meta.ts` reads it on the other side of the package boundary.
 */
function metaOf(node: AnyStateMachine["root"]): Record<string, unknown> | undefined {
  const meta: unknown = node.meta;
  return isRecord(meta) ? meta : undefined;
}

/**
 * Whether any state of any dialog declares a LIVE knob.
 *
 * What gates the transport seam: `false` means no state anywhere asks for a
 * barge-in, tool-choice or temperature change, so the pipeline is built exactly
 * as it was before dialogs existed — no per-turn thunks in the barge-in gates,
 * no preparer in front of every step, and preemptive generation left on if the
 * agent asked for it.
 *
 * @internal
 */
export function declaresLiveKnobs(dialogs: readonly AnyDialog[]): boolean {
  for (const dialog of dialogs) {
    // A `DialogMachine` is an XState machine under its SDK-owned structural name.
    for (const node of nodesOf(dialog.machine as AnyStateMachine)) {
      const meta = metaOf(node);
      if (meta !== undefined && LIVE_KNOBS.some((knob) => meta[knob] !== undefined)) return true;
    }
  }
  return false;
}

/**
 * Fold the active states' voice configs into one set of turn knobs — LAST
 * declaration wins, per key.
 *
 * The merge rule is per KEY here where `toVoiceConfig` is per DECLARATION inside
 * one dialog, and the two are answering different questions. Within a dialog the
 * states are NESTED, so a phase that pins a tool and a barge-in together means
 * them together and a per-field merge would hand a disclosure state its parent's
 * interruptible barge-in. Two dialogs have no containment relation at all —
 * neither is a special case of the other — so there is no "together" to
 * preserve, and per-key is the only merge with a meaning. Last writer wins is
 * the rule `composePreparers` already uses one layer down.
 *
 * `undefined` when nothing is declared, which is the common case on a call:
 * most states carry an instruction and no knobs, and the transport's thunks
 * then fall straight through to the agent's own settings.
 *
 * @internal
 */
export function mergeTurnKnobs(
  dialogs: readonly AnyDialog[],
  ctx: SlotHolder,
): DialogTurnKnobs | undefined {
  let merged: DialogTurnKnobs | undefined;
  for (const dialog of dialogs) {
    const config = dialog.voiceConfig(ctx);
    if (config === undefined) continue;
    merged = {
      ...merged,
      ...interruptionKnobs(config.interruption),
      ...omitUndefined({
        toolChoice: config.toolChoice,
        temperature: config.temperature,
      }),
    };
  }
  return merged;
}

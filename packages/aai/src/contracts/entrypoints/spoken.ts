// Copyright 2026 the AAI authors. MIT license.
/**
 * Capability contract: `spoken`.
 *
 * Turning what a caller SAID into one of the things a tool holds: digits and
 * positions read out of an utterance, and the pick-exactly-one contract whose
 * whole point is that ambiguity is an answer rather than a guess.
 *
 * Its own capability rather than part of `utils`, because it is a promise about
 * BEHAVIOUR and not only about a signature: an agent built on it relies on a
 * miss and a tie both coming back as a `ToolFailure` that lists the candidates.
 * A change that merely resolved a tie would keep every type in this file and
 * break every caller.
 *
 * Re-exported from `@alexkroman1/aai`. This file is not shipped and nothing
 * imports it — it exists so `pnpm check:api-contracts` can extract a report
 * for this capability alone, hash it, and hold it to a committed epoch. See
 * `scripts/api-contracts.mjs`.
 */

/**
 * The OUTBOUND half, added to this capability rather than given one of its own
 * for the reason above: it is the same promise about BEHAVIOUR seen from the
 * other end. An agent relies on `spokenMoney(1)` saying "1 dollar" and on
 * `mintCode` never drawing an `O`, and both are things a signature cannot say.
 */
/*
 * `mintDigitCode`/`hashCode`/`codeMatches` join for the same reason: the promise
 * is behavioural (an unbiased draw, a read-back normalized by `spokenDigits`, a
 * constant-time compare), and the read-back is this capability's inbound half.
 *
 * `speakable` joins as outbound behaviour too: a web address never reaches the
 * voice, and a markdown link keeps its label.
 */
export {
  codeMatches,
  hashCode,
  type MintCodeOptions,
  mintCode,
  mintDigitCode,
  type ResolveOneOptions,
  resolveOne,
  speakable,
  spokenAlphanumeric,
  spokenDate,
  spokenDigits,
  spokenMoney,
  spokenOrdinal,
  spokenTime,
} from "../../index.ts";

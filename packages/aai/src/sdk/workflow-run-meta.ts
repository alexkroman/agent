// Copyright 2026 the AAI authors. MIT license.
/**
 * A run's `meta` (`StartOptions.meta`): the one check every writer applies, and
 * the lenient read every store's decode uses.
 *
 * Written in more than one place — `ctx.workflows.start` (the client), the
 * recording test client, and the platform's guest handler, which must not
 * believe an untrusted guest's client — so the rule lives here, node-free, and
 * each imports it (`@alexkroman1/aai/host-internal`).
 *
 * The rule is REFUSE, where a label's is normalize: a label is a line for a
 * person and a shorter one is still true, while structured data cut short or
 * coerced is simply wrong — `NaN` would journal as `null`, a dropped key would
 * read back as "not set".
 */

import { isRecord } from "./is-record.ts";
import type { WorkflowRunMeta } from "./workflow-run.ts";

/**
 * Most keys a run's `meta` may carry.
 *
 * @internal
 */
export const MAX_WORKFLOW_RUN_META_KEYS = 16;

/**
 * Most bytes a run's `meta` may take as UTF-8 JSON. Small on purpose: it rides
 * every snapshot of every listing, and a listing reads up to 100 runs.
 *
 * @internal
 */
export const MAX_WORKFLOW_RUN_META_BYTES = 2048;

/** Is `value` one of the flat values a meta record may hold? */
function isMetaValue(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

/** A plain object — not an array, a `Date`, a `Map` or a class instance. */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Entries already checked as flat values, as a fresh frozen record. */
function freezeMeta(entries: [string, unknown][]): WorkflowRunMeta {
  return Object.freeze(Object.fromEntries(entries) as WorkflowRunMeta);
}

/**
 * The meta a run is stored with, or `undefined` for none (absent, or `{}`).
 * THROWS a `TypeError` naming the problem for anything else that is not a flat
 * record within {@link MAX_WORKFLOW_RUN_META_KEYS} keys and
 * {@link MAX_WORKFLOW_RUN_META_BYTES} bytes.
 *
 * Answers a fresh, frozen copy, so a caller mutating its object after `start`
 * cannot change what was recorded.
 *
 * @internal
 */
export function checkRunMeta(value: unknown): WorkflowRunMeta | undefined {
  if (value === undefined) return undefined;
  if (!isPlainRecord(value)) {
    throw new TypeError("Workflow run meta must be a plain object of flat values");
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return undefined;
  if (entries.length > MAX_WORKFLOW_RUN_META_KEYS) {
    throw new TypeError(
      `Workflow run meta has ${entries.length} keys; at most ${MAX_WORKFLOW_RUN_META_KEYS} are allowed`,
    );
  }
  for (const [key, item] of entries) {
    if (!isMetaValue(item)) {
      throw new TypeError(
        `Workflow run meta ${JSON.stringify(key)} must be a string, a finite number, a boolean or null`,
      );
    }
  }
  const copy = freezeMeta(entries);
  const bytes = new TextEncoder().encode(JSON.stringify(copy)).byteLength;
  if (bytes > MAX_WORKFLOW_RUN_META_BYTES) {
    throw new TypeError(
      `Workflow run meta is ${bytes} bytes as JSON; at most ${MAX_WORKFLOW_RUN_META_BYTES} are allowed`,
    );
  }
  return copy;
}

/**
 * A STORED meta read back — the JSON text a journal column or the platform wire
 * holds — or `undefined` when there is none or it is not a flat record.
 *
 * Lenient where {@link checkRunMeta} is strict: every value reaching a store
 * was checked on the way in, so a read never refuses a run over its meta; a
 * malformed one (a hand-edited row) reads as no meta rather than failing the
 * listing it is in.
 *
 * @internal
 */
export function readStoredRunMeta(stored: unknown): WorkflowRunMeta | undefined {
  let value = stored;
  if (typeof stored === "string") {
    try {
      value = JSON.parse(stored);
    } catch {
      return undefined;
    }
  }
  if (!isPlainRecord(value)) return undefined;
  const entries = Object.entries(value);
  if (entries.length === 0 || !entries.every(([, item]) => isMetaValue(item))) return undefined;
  return freezeMeta(entries);
}

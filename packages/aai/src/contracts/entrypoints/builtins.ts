// Copyright 2025 the AAI authors. MIT license.
/**
 * Capability contract: `builtins`.
 *
 * The keyless network builtins callable directly from tool code, and
 * `builtinTool(name)` — any builtin as the DEF a spec or an eval reads it
 * through, since a builtin has no `tools/` file to import.
 *
 * Re-exported from `@alexkroman1/aai/tools`. This file is not shipped and nothing
 * imports it — it exists so `pnpm check:api-contracts` can extract a report
 * for this capability alone, hash it, and hold it to a committed epoch. See
 * `scripts/api-contracts.mjs`.
 */

export {
  builtinTool,
  type CallOptions,
  type FetchJsonOptions,
  fetchJson,
  type UntypedJsonBody,
  visitWebpage,
  type WebPage,
  type WebSearchHit,
  webSearch,
} from "../../host/tools-barrel.ts";

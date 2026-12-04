// Copyright 2026 the AAI authors. MIT license.
/**
 * `@alexkroman1/aai/tools` — the network builtins, callable from your own tool
 * code, and `builtinTool(name)`, any builtin as the DEF a spec reads it through.
 *
 * A FACADE. The subpath resolves here rather than at `agent-tools.ts`, which buys two
 * things the direct form could not. That module can be SPLIT as it grows without
 * moving the published entry point — the path an implementation file happens to
 * have is not a thing to promise anyone — and a name it gains next reaches the
 * public surface only when a line is added below, rather than the moment it is
 * written.
 *
 * Named re-exports rather than `export *` for the second half of that: the
 * wildcard form re-exports whatever arrives, and needs a `noReExportAll`
 * suppression the escape-hatch ratchet only lets move down.
 *
 * @module tools
 */

export {
  type CallOptions,
  type FetchJsonOptions,
  fetchJson,
  type UntypedJsonBody,
  visitWebpage,
  type WebPage,
  type WebSearchHit,
  webSearch,
} from "./agent-tools.ts";
export { builtinTool } from "./builtin-tools.ts";

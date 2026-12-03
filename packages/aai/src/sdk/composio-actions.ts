// Copyright 2026 the AAI authors. MIT license.
/**
 * Whether a Composio action only READS — decided from Composio's own catalog,
 * not from the action's name, so it holds across every app without a list per
 * app — and a read-only cut of Composio's MCP meta tools built on it.
 *
 * The use: a background job that reads untrusted content (email, documents,
 * messages) on a user's connected apps, and that nobody confirmed a change
 * for. An injected instruction in what it reads must not be able to send,
 * post, book or delete, so every action it runs is checked IN CODE, whatever
 * the model was persuaded to call.
 *
 * ## The rule ({@link composioActionOnlyReads})
 *
 * Each catalog entry carries MCP-style hints in `tags`: `readOnlyHint` on reads
 * (`GOOGLECALENDAR_EVENTS_LIST`, `GMAIL_FETCH_EMAILS`, …), `destructiveHint` or
 * `updateHint` on changes. An action is a read when it says `readOnlyHint` and
 * neither of the others. Two more refusals, both about carrying data OUT
 * rather than changing it:
 *
 * - an action with an input naming WHERE a request goes (`page_url`,
 *   `webhookUrl`, `target_host`, or any input the schema declares a URI) — a
 *   "read" that fetches wherever it is told is an exfiltration channel;
 * - the generic web toolkits (search engines, scrapers, browsers), whose
 *   queries leave for the open web.
 *
 * ## It fails CLOSED
 *
 * An action the catalog does not know, a malformed slug, or a lookup that
 * fails is "not a read". A 404 is cached like an answer; a failure is not (it
 * may be transient), so the next call asks again.
 *
 * @module composio-actions
 */

import { isRecord } from "./is-record.ts";
import { mcpToolName } from "./mcp-config.ts";
import type { ToolDef } from "./tool-def.ts";
import { toolFailure } from "./utils.ts";

/**
 * The fields of a Composio catalog entry the read-only rule looks at.
 *
 * @sealed
 * @public
 */
export interface ComposioActionInfo {
  /** The entry's `tags`, e.g. `["readOnlyHint", "email"]`. */
  readonly tags: readonly string[];
  /** Its toolkit's slug, e.g. `"gmail"`. */
  readonly toolkit: string;
  /**
   * Its input names, except that an input the schema declares a URI
   * (`format: "uri"`, …) is listed as `"url"` whatever its name.
   */
  readonly inputs: readonly string[];
}

const CHANGES = new Set(["destructiveHint", "updateHint"]);
/** Tags of toolkits that reach the open web: search, scraping, browsing. */
const WEB_TAGS = new Set(["web", "scraping", "browser", "crawling", "search engine"]);
/** The same, by toolkit, for ones whose tags don't say so. */
const WEB_TOOLKITS = new Set([
  "composio_search",
  "exa",
  "tavily",
  "serpapi",
  "firecrawl",
  "browserless",
  "browserbase",
  "browser_tool",
  "scrapingbee",
  "apify",
  "perplexityai",
  "jina",
]);
/**
 * Words that name where a request goes, matched as a PART of an input name
 * (`page_url`, `webhookUrl`, `target_host`, `website`): split on `_` and case
 * changes.
 */
const DESTINATION_WORDS = new Set([
  "url",
  "urls",
  "uri",
  "uris",
  "endpoint",
  "webhook",
  "link",
  "links",
  "href",
  "domain",
  "host",
  "hostname",
  "website",
  "site",
  "callback",
  "redirect",
]);

function isDestinationInput(name: string): boolean {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((w) => DESTINATION_WORDS.has(w));
}

/** A Composio action slug as the catalog names them (`GMAIL_FETCH_EMAILS`). */
const ACTION_SLUG = /^[A-Za-z0-9_]{3,120}$/;

/**
 * The read-only rule on one catalog entry — see the module doc. `undefined`
 * (no entry) is `false`.
 *
 * @example
 * ```ts
 * import { composioActionOnlyReads } from "@alexkroman1/aai/experimental";
 *
 * composioActionOnlyReads({ tags: ["readOnlyHint"], toolkit: "gmail", inputs: ["query"] }); // true
 * composioActionOnlyReads({ tags: ["readOnlyHint"], toolkit: "gmail", inputs: ["page_url"] }); // false
 * composioActionOnlyReads({ tags: ["readOnlyHint"], toolkit: "tavily", inputs: ["query"] }); // false
 * ```
 *
 * @public
 */
export function composioActionOnlyReads(info: ComposioActionInfo | undefined): boolean {
  if (!info) return false;
  const tags = new Set(info.tags.map((t) => t.trim()));
  if (!tags.has("readOnlyHint") || [...CHANGES].some((t) => tags.has(t))) return false;
  if ([...tags].some((t) => WEB_TAGS.has(t.toLowerCase()))) return false;
  if (WEB_TOOLKITS.has(info.toolkit.toLowerCase())) return false;
  return !info.inputs.some(isDestinationInput);
}

/** The catalog body `GET /tools/{slug}` answers, as far as it is read. */
interface CatalogEntry {
  tags?: unknown;
  toolkit?: { slug?: unknown };
  input_parameters?: unknown;
}

const URI_FORMAT = /^(uri|url|uri-reference|iri)$/i;
/** Deepest input schema walked; past it the action counts as taking a destination. */
const MAX_SCHEMA_DEPTH = 8;
/** The sub-schema lists JSON Schema combines. */
const COMBINATORS = ["anyOf", "oneOf", "allOf"] as const;

/**
 * Every input name in `schema`, at EVERY depth — nested `properties`,
 * `items`, `anyOf`/`oneOf`/`allOf`, a schema-valued `additionalProperties` —
 * because a destination nested in an object input reaches the request just the
 * same. An input declared a URI is listed as `"url"`. Fails closed: a `$ref`
 * (unresolved here) or a schema deeper than {@link MAX_SCHEMA_DEPTH} lists
 * `"url"` too.
 */
function inputNames(schema: unknown, out: string[] = [], depth = 0): string[] {
  if (!isRecord(schema)) return out;
  if (depth > MAX_SCHEMA_DEPTH || "$ref" in schema) {
    out.push("url");
    return out;
  }
  const properties = isRecord(schema.properties) ? Object.entries(schema.properties) : [];
  for (const [name, sub] of properties) {
    const format = isRecord(sub) ? sub.format : undefined;
    out.push(URI_FORMAT.test(String(format ?? "")) ? "url" : name);
  }
  for (const sub of [...properties.map(([, s]) => s), ...subSchemas(schema)]) {
    inputNames(sub, out, depth + 1);
  }
  return out;
}

/** A schema's unnamed sub-schemas: `items`, `additionalProperties`, and the combinators' lists. */
function subSchemas(schema: Record<string, unknown>): unknown[] {
  const items = Array.isArray(schema.items) ? schema.items : [schema.items];
  const combined = COMBINATORS.flatMap((key) => {
    const list = schema[key];
    return Array.isArray(list) ? list : [];
  });
  return [...items, schema.additionalProperties, ...combined];
}

/** A catalog body as {@link ComposioActionInfo}. */
export function actionInfoOf(body: CatalogEntry): ComposioActionInfo {
  return {
    tags: Array.isArray(body.tags)
      ? body.tags.filter((t): t is string => typeof t === "string")
      : [],
    toolkit: typeof body.toolkit?.slug === "string" ? body.toolkit.slug : "",
    inputs: inputNames(body.input_parameters),
  };
}

/** How long a catalog answer is reused. */
const CATALOG_TTL_MS = 6 * 60 * 60 * 1000;
/** Most catalog answers one client holds. */
const MAX_CACHED_ACTIONS = 2000;

/** A slug's catalog entry; `undefined` when the catalog has none (a 404). */
export type ActionFetch = (slug: string) => Promise<ComposioActionInfo | undefined>;

/** A cache in front of a catalog load: `(slug, load)` answers the cached entry or `load()`'s. */
export type ActionCache = (
  slug: string,
  load: () => Promise<ComposioActionInfo | undefined>,
) => Promise<ComposioActionInfo | undefined>;

/**
 * One client's catalog cache: one load per action per {@link CATALOG_TTL_MS},
 * oldest evicted past {@link MAX_CACHED_ACTIONS}. Keyed by slug alone, which is
 * right because one client reads one project key. A rejection is not cached.
 */
export function actionCache(now: () => number = Date.now): ActionCache {
  const cache = new Map<string, { at: number; info: ComposioActionInfo | undefined }>();
  return async (slug, load) => {
    const hit = cache.get(slug);
    if (hit && hit.at + CATALOG_TTL_MS > now()) return hit.info;
    const info = await load();
    cache.delete(slug);
    cache.set(slug, { at: now(), info });
    if (cache.size > MAX_CACHED_ACTIONS) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    return info;
  };
}

/** Whether `slug` only reads, by `lookup` — fail-closed (see the module doc). */
export async function isReadActionBy(slug: unknown, lookup: ActionFetch): Promise<boolean> {
  if (typeof slug !== "string" || !ACTION_SLUG.test(slug)) return false;
  const info = await lookup(slug.trim().toUpperCase()).catch(() => undefined);
  return composioActionOnlyReads(info);
}

/**
 * What {@link ComposioClient.readOnlyTools} takes.
 *
 * @input
 * @public
 */
export interface ComposioReadOnlyToolsOptions {
  /**
   * The key the Composio server has in `mcpServers` / `stepMcp`, which prefixes
   * the tool names (`mcp_<key>_composio_multi_execute_tool`). Default
   * `"composio"`.
   */
  serverKey?: string;
}

/** Composio's meta tools, by their remote names. */
const SEARCH = "COMPOSIO_SEARCH_TOOLS";
const SCHEMAS = "COMPOSIO_GET_TOOL_SCHEMAS";
const EXECUTE = "COMPOSIO_MULTI_EXECUTE_TOOL";

/**
 * The read-only cut of a Composio MCP tool map: search and schemas pass,
 * MULTI_EXECUTE is refused unless EVERY action in the call is a read, and
 * every other tool (the workbench, which runs code no check can bound) is
 * dropped. A result Composio parked in that workbench comes back with
 * {@link COMPOSIO_NO_WORKBENCH_NOTE} beside it, so the model asks for less
 * rather than reaching for a tool it no longer has.
 */
export function readOnlyComposioTools(
  tools: Readonly<Record<string, ToolDef>>,
  serverKey: string,
  lookup: ActionFetch,
): Record<string, ToolDef> {
  const names = {
    search: mcpToolName(serverKey, SEARCH),
    schemas: mcpToolName(serverKey, SCHEMAS),
    execute: mcpToolName(serverKey, EXECUTE),
  };
  const out: Record<string, ToolDef> = {};
  for (const [name, def] of Object.entries(tools)) {
    if (name === names.search || name === names.schemas) out[name] = def;
    else if (name === names.execute) out[name] = readsOnly(def, lookup);
  }
  return out;
}

function readsOnly(def: ToolDef, lookup: ActionFetch): ToolDef {
  const run = def.execute as (args: unknown, ctx: unknown) => unknown;
  const execute = async (args: unknown, ctx: unknown) => {
    const raw = (args as { tools?: unknown } | null)?.tools;
    const calls = (Array.isArray(raw) ? raw : []).map((c) => ({
      tool_slug: (c as { tool_slug?: unknown } | null)?.tool_slug,
      arguments: (c as { arguments?: unknown } | null)?.arguments,
    }));
    const reads = await Promise.all(calls.map((c) => isReadActionBy(c.tool_slug, lookup)));
    const refused =
      calls.length === 0
        ? ["(none named)"]
        : calls.filter((_, i) => !reads[i]).map((c) => c.tool_slug);
    if (refused.length > 0) {
      return toolFailure(
        `${refused.map(String).join(", ")} isn't a read, and no change was confirmed. ` +
          "Only read. If the task needs a change, finish by saying what you would do, so it can be confirmed.",
      );
    }
    // Forward only what was CHECKED: each call's slug and arguments, plus the
    // top-level STRING fields (the model's `thought`, …), which carry no
    // instruction to the executor. Every other key, top-level or per call
    // (a `sync_response_to_workbench`, a second slug spelling), is dropped, so
    // nothing the gate never looked at reaches Composio.
    const notes = Object.entries((args ?? {}) as Record<string, unknown>).filter(
      ([key, value]) => key !== "tools" && typeof value === "string",
    );
    return withoutWorkbenchPointer(await run({ ...Object.fromEntries(notes), tools: calls }, ctx));
  };
  return { ...def, execute } as ToolDef;
}

/**
 * Said beside a result Composio parked in its workbench sandbox, in a tool set
 * that has no workbench. Without it the model reads the pointer as "the data is
 * there, go get it", finds no tool to do so, and reports the job blocked.
 *
 * @internal
 */
export const COMPOSIO_NO_WORKBENCH_NOTE: string =
  "Most of that result was saved to a file for Composio's workbench, and these tools have " +
  "no workbench, so the file can't be read. Ask again for less: a smaller max_results " +
  "(5 to 10), ids only, a narrower query, or the app's own count (a label's unread total).";

/** The marker Composio puts in a result it saved to a workbench file instead of returning. */
const PARKED_MARKER = "remote_file_info";

/**
 * `result` with {@link COMPOSIO_NO_WORKBENCH_NOTE} added when Composio parked
 * it in the workbench this read-only cut dropped: an MCP `content` list gets a
 * text part, a bare string the sentence on a new paragraph. Anything else (a
 * refusal, an unparked result) passes untouched.
 */
function withoutWorkbenchPointer(result: unknown): unknown {
  if (typeof result === "string") {
    return result.includes(PARKED_MARKER) ? `${result}\n\n${COMPOSIO_NO_WORKBENCH_NOTE}` : result;
  }
  if (!(isRecord(result) && Array.isArray(result.content))) return result;
  if (!JSON.stringify(result.content).includes(PARKED_MARKER)) return result;
  return {
    ...result,
    content: [...result.content, { type: "text", text: COMPOSIO_NO_WORKBENCH_NOTE }],
  };
}

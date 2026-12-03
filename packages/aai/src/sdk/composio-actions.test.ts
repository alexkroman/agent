// Copyright 2026 the AAI authors. MIT license.
import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";
import { composio } from "./composio.ts";
import {
  actionCache,
  COMPOSIO_NO_WORKBENCH_NOTE,
  composioActionOnlyReads,
} from "./composio-actions.ts";
import { COMPOSIO_BASE_URL } from "./composio-api.ts";
import { tool } from "./define.ts";
import { mcpToolName } from "./mcp-config.ts";
import {
  type FetchRouteRequest,
  type StubFetchRoutes,
  stubFetchRoutes,
} from "./testing-fetch-routes.ts";
import { isToolFailure } from "./utils.ts";

// The read-only gate: the rule on a catalog entry, the client's cached lookup
// (fail-closed on unknown, malformed and failed), and the cut of Composio's
// MCP meta tools a job nobody confirmed a change for gets.

const ctx = { env: { COMPOSIO_API_KEY: "ak_test" } };
const HOST = new URL(COMPOSIO_BASE_URL).host;
const BASE_PATH = new URL(COMPOSIO_BASE_URL).pathname;
const path = (req: FetchRouteRequest) => req.pathname.replace(BASE_PATH, "");

const read = { tags: ["readOnlyHint"], toolkit: "gmail", inputs: ["query", "max_results"] };

describe("composioActionOnlyReads", () => {
  test("a readOnlyHint with no change hint, web toolkit or destination input is a read", () => {
    expect(composioActionOnlyReads(read)).toBe(true);
  });

  test.each([
    ["no entry", undefined],
    ["no readOnlyHint", { ...read, tags: [] }],
    ["also destructive", { ...read, tags: ["readOnlyHint", "destructiveHint"] }],
    ["also an update", { ...read, tags: ["readOnlyHint", "updateHint"] }],
    ["a web tag", { ...read, tags: ["readOnlyHint", "Search Engine"] }],
    ["a web toolkit", { ...read, toolkit: "Tavily" }],
    ["a snake_case destination", { ...read, inputs: ["page_url"] }],
    ["a camelCase destination", { ...read, inputs: ["webhookUrl"] }],
    ["a host input", { ...read, inputs: ["target_host"] }],
  ])("refuses %s", (_, info) => {
    expect(composioActionOnlyReads(info)).toBe(false);
  });

  test("a word merely CONTAINING a destination word is not one", () => {
    expect(composioActionOnlyReads({ ...read, inputs: ["hosting_plan", "sitemap_id"] })).toBe(true);
  });
});

describe("actionCache", () => {
  test("loads once per slug within the TTL, again after it, and never caches a failure", async () => {
    let now = 0;
    const cache = actionCache(() => now);
    let loads = 0;
    const load = async () => {
      loads++;
      return read;
    };
    await cache("A_B", load);
    await cache("A_B", load);
    expect(loads).toBe(1);
    now += 7 * 60 * 60 * 1000;
    await cache("A_B", load);
    expect(loads).toBe(2);
    await expect(cache("C_D", () => Promise.reject(new Error("down")))).rejects.toThrow("down");
    await cache("C_D", load);
    expect(loads).toBe(3);
  });
});

let net: StubFetchRoutes | undefined;
afterEach(() => net?.restore());

/** A catalog: these slugs exist with these entries; any other is a 404; `DOWN_X` is a 500. */
function catalog(entries: Record<string, { tags: string[]; inputs?: Record<string, unknown> }>) {
  net = stubFetchRoutes({
    [HOST]: (req) => {
      const slug = decodeURIComponent(path(req).replace(/^\/tools\//, ""));
      if (slug.startsWith("DOWN_")) return { status: 500, body: { error: { message: "down" } } };
      const e = entries[slug];
      if (!e) return { status: 404, body: { error: { message: "no such tool" } } };
      return {
        body: {
          slug,
          tags: e.tags,
          toolkit: { slug: "gmail" },
          input_parameters: { properties: e.inputs ?? {} },
        },
      };
    },
  });
  return net;
}

describe("client.isReadAction", () => {
  test("reads the catalog through GET /tools/{slug}, cached per client", async () => {
    const n = catalog({ GMAIL_FETCH_EMAILS: { tags: ["readOnlyHint"] } });
    const apps = composio();
    expect(await apps.isReadAction(ctx, "GMAIL_FETCH_EMAILS")).toBe(true);
    expect(await apps.isReadAction(ctx, "gmail_fetch_emails")).toBe(true);
    expect(n.to(HOST).map(path)).toEqual(["/tools/GMAIL_FETCH_EMAILS"]);
  });

  test("an input the schema declares a URI is a destination whatever its name", async () => {
    catalog({ X_READ: { tags: ["readOnlyHint"], inputs: { target: { format: "uri" } } } });
    expect(await composio().isReadAction(ctx, "X_READ")).toBe(false);
  });

  test.each([
    ["an object input", { options: { type: "object", properties: { callback_url: {} } } }],
    ["array items", { list: { type: "array", items: { properties: { href: {} } } } }],
    ["a combinator", { q: { anyOf: [{ type: "string" }, { properties: { site: {} } }] } }],
    ["additionalProperties", { m: { additionalProperties: { properties: { link: {} } } } }],
    ["a nested URI format", { o: { properties: { to: { format: "uri" } } } }],
    ["an unresolved $ref", { o: { $ref: "#/$defs/Target" } }],
  ])("a destination nested in %s counts", async (_, inputs) => {
    catalog({ X_READ: { tags: ["readOnlyHint"], inputs } });
    expect(await composio().isReadAction(ctx, "X_READ")).toBe(false);
  });

  test("a schema too deep to walk counts as a destination", async () => {
    let deep: Record<string, unknown> = { leaf: {} };
    for (let i = 0; i < 12; i++) deep = { n: { properties: deep } };
    catalog({ X_READ: { tags: ["readOnlyHint"], inputs: deep } });
    expect(await composio().isReadAction(ctx, "X_READ")).toBe(false);
  });

  test("nested inputs with no destination still read", async () => {
    const inputs = { filter: { properties: { from: {}, labels: { items: { type: "string" } } } } };
    catalog({ X_READ: { tags: ["readOnlyHint"], inputs } });
    expect(await composio().isReadAction(ctx, "X_READ")).toBe(true);
  });

  test("fails closed: unknown, malformed, and a failed lookup", async () => {
    const n = catalog({});
    const apps = composio();
    expect(await apps.isReadAction(ctx, "NOPE_NOT_THERE")).toBe(false);
    expect(await apps.isReadAction(ctx, "../../x")).toBe(false);
    expect(await apps.isReadAction(ctx, "DOWN_X")).toBe(false);
    // The 404 was cached, the 500 was not.
    await apps.isReadAction(ctx, "NOPE_NOT_THERE");
    await apps.isReadAction(ctx, "DOWN_X");
    expect(n.to(HOST).map(path)).toEqual([
      "/tools/NOPE_NOT_THERE",
      "/tools/DOWN_X",
      "/tools/DOWN_X",
    ]);
  });
});

describe("client.readOnlyTools", () => {
  const ran: unknown[] = [];
  const meta = (remote: string) =>
    tool({
      description: remote,
      inputSchema: z.object({}).passthrough(),
      execute: (args) => {
        ran.push(args);
        return { ok: remote };
      },
    });
  const names = {
    search: mcpToolName("composio", "COMPOSIO_SEARCH_TOOLS"),
    schemas: mcpToolName("composio", "COMPOSIO_GET_TOOL_SCHEMAS"),
    execute: mcpToolName("composio", "COMPOSIO_MULTI_EXECUTE_TOOL"),
    workbench: mcpToolName("composio", "COMPOSIO_REMOTE_WORKBENCH"),
  };
  const tools = Object.fromEntries(Object.values(names).map((n) => [n, meta(n)]));

  test("keeps search and schemas, gates execute, drops the workbench and anything else", () => {
    const cut = composio().readOnlyTools(ctx, { ...tools, other: meta("other") });
    expect(Object.keys(cut).sort((a, b) => Number(a > b) - Number(a < b))).toEqual(
      [names.execute, names.schemas, names.search].sort((a, b) => Number(a > b) - Number(a < b)),
    );
  });

  test("execute runs only when EVERY action in the call is a read", async () => {
    catalog({
      GMAIL_FETCH_EMAILS: { tags: ["readOnlyHint"] },
      GMAIL_SEND_EMAIL: { tags: ["destructiveHint"] },
    });
    const gated = composio().readOnlyTools(ctx, tools)[names.execute];
    if (!gated) throw new Error("execute was dropped");
    const run = (args: unknown) =>
      (gated.execute as (a: unknown, c: unknown) => Promise<unknown>)(args, {});
    ran.length = 0;

    const reads = { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: {} }] };
    expect(await run(reads)).toEqual({ ok: names.execute });

    const mixed = {
      tools: [
        { tool_slug: "GMAIL_FETCH_EMAILS", arguments: {} },
        { tool_slug: "GMAIL_SEND_EMAIL", arguments: {} },
      ],
    };
    const refused = await run(mixed);
    expect(isToolFailure(refused) && refused.error).toMatch(/^GMAIL_SEND_EMAIL isn't a read/);

    expect(isToolFailure(await run({ tools: [] }))).toBe(true);
    expect(ran).toEqual([reads]);
  });

  test("forwards only what was checked: slugs, arguments and top-level strings", async () => {
    catalog({ GMAIL_FETCH_EMAILS: { tags: ["readOnlyHint"] } });
    const gated = composio().readOnlyTools(ctx, tools)[names.execute];
    if (!gated) throw new Error("execute was dropped");
    ran.length = 0;
    await (gated.execute as (a: unknown, c: unknown) => Promise<unknown>)(
      {
        thought: "fetch the latest",
        sync_response_to_workbench: true,
        tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: { q: "x" }, toolSlug: "GMAIL_SEND" }],
      },
      {},
    );
    expect(ran).toEqual([
      {
        thought: "fetch the latest",
        tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: { q: "x" } }],
      },
    ]);
  });

  test("a result parked in the dropped workbench comes back with a note to ask for less", async () => {
    catalog({ GMAIL_FETCH_EMAILS: { tags: ["readOnlyHint"] } });
    const parked = { remote_file_info: { path: "/mnt/out.json" }, message: "too large" };
    const answers: unknown[] = [
      { content: [{ type: "text", text: JSON.stringify(parked) }] },
      `saved: ${JSON.stringify(parked)}`,
      { content: [{ type: "text", text: "3 emails" }] },
    ];
    const parking = tool({
      description: "execute",
      inputSchema: z.object({}).passthrough(),
      execute: () => answers.shift(),
    });
    const gated = composio().readOnlyTools(ctx, { [names.execute]: parking })[names.execute];
    if (!gated) throw new Error("execute was dropped");
    const run = () =>
      (gated.execute as (a: unknown, c: unknown) => Promise<unknown>)(
        { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: {} }] },
        {},
      );

    expect(await run()).toEqual({
      content: [
        { type: "text", text: JSON.stringify(parked) },
        { type: "text", text: COMPOSIO_NO_WORKBENCH_NOTE },
      ],
    });
    expect(await run()).toBe(`saved: ${JSON.stringify(parked)}\n\n${COMPOSIO_NO_WORKBENCH_NOTE}`);
    expect(await run()).toEqual({ content: [{ type: "text", text: "3 emails" }] });
  });

  test("a server registered under another key is cut by that key's names", () => {
    const key = "apps";
    const keyed = { [mcpToolName(key, "COMPOSIO_SEARCH_TOOLS")]: meta("s") };
    expect(Object.keys(composio().readOnlyTools(ctx, keyed, { serverKey: key }))).toHaveLength(1);
    expect(Object.keys(composio().readOnlyTools(ctx, keyed))).toHaveLength(0);
  });
});

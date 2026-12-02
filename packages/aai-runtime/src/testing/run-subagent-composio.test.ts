// Copyright 2026 the AAI authors. MIT license.
/**
 * Composio's read-only gate (`composio().readOnlyTools`) as a DELEGATED run
 * meets it — the use the gate exists for: a background subagent that reads
 * untrusted content and that nobody confirmed a change for.
 *
 * `aai`'s `composio-actions.test.ts` pins the gate by calling the wrapped
 * `execute` directly. What only a delegated run shows, and these assert, is
 * the path a model actually takes: through the subagent runner's dispatcher
 * and `executeToolCall`, so a dropped tool is not even declared to the model
 * and a call to it is refused by the SDK before anything runs, a refusal reaches the model as a tool RESULT it can answer
 * from, and `DelegateResult.toolCalls` hands the parent the calls but none of
 * what they returned.
 *
 * The model is scripted (`runSubagent`) and the Composio catalog is a route
 * table (`stubFetchRoutes`) — no key, no network.
 */

import { mcpToolName, speaker, type ToolDef, tool } from "@alexkroman1/aai";
import { COMPOSIO_BASE_URL, composio } from "@alexkroman1/aai/experimental";
import { type FetchRouteRequest, stubFetchRoutes } from "@alexkroman1/aai/testing";
import { describe, expect, onTestFinished, test } from "vitest";
import { z } from "zod";
import { runSubagent } from "./run-subagent.ts";

const env = { COMPOSIO_API_KEY: "ak_test" };
const HOST = new URL(COMPOSIO_BASE_URL).host;
const BASE_PATH = new URL(COMPOSIO_BASE_URL).pathname;

const names = {
  search: mcpToolName("composio", "COMPOSIO_SEARCH_TOOLS"),
  schemas: mcpToolName("composio", "COMPOSIO_GET_TOOL_SCHEMAS"),
  execute: mcpToolName("composio", "COMPOSIO_MULTI_EXECUTE_TOOL"),
  workbench: mcpToolName("composio", "COMPOSIO_REMOTE_WORKBENCH"),
};

type Entry = { tags: string[]; toolkit?: string; inputs?: Record<string, unknown> };

/**
 * The catalog `GET /tools/{slug}` answers from: listed slugs exist, any other
 * is a 404, and a `DOWN_` slug is a 500. Restored when the test finishes.
 */
function catalog(entries: Record<string, Entry>): void {
  const net = stubFetchRoutes({
    [HOST]: (req: FetchRouteRequest) => {
      const slug = decodeURIComponent(
        req.pathname.replace(BASE_PATH, "").replace(/^\/tools\//, ""),
      );
      if (slug.startsWith("DOWN_")) return { status: 500, body: { error: { message: "down" } } };
      const e = entries[slug];
      if (!e) return { status: 404, body: { error: { message: "no such tool" } } };
      return {
        body: {
          slug,
          tags: e.tags,
          toolkit: { slug: e.toolkit ?? "gmail" },
          input_parameters: { properties: e.inputs ?? {} },
        },
      };
    },
  });
  onTestFinished(() => net.restore());
}

const CATALOG: Record<string, Entry> = {
  GMAIL_FETCH_EMAILS: { tags: ["readOnlyHint"], inputs: { query: { type: "string" } } },
  GMAIL_SEND_EMAIL: { tags: ["destructiveHint"], inputs: { to: { type: "string" } } },
  // Reads, by its hint — and carries data out through where it fetches.
  GMAIL_FETCH_ATTACHMENT_URL: { tags: ["readOnlyHint"], inputs: { download_url: {} } },
};

/**
 * Stand-ins for the tools a Composio MCP server hands a step, under the names
 * the server key gives them. Each records what it was REALLY called with —
 * which, for the gated execute, is what reached Composio.
 */
function composioTools() {
  const reached: { name: string; args: unknown }[] = [];
  const meta = (name: string): ToolDef =>
    tool({
      description: name,
      inputSchema: z.object({}).passthrough(),
      execute: (args) => {
        reached.push({ name, args });
        return { ran: name };
      },
    });
  return { reached, tools: Object.fromEntries(Object.values(names).map((n) => [n, meta(n)])) };
}

/** An inbox triager given ONLY the read-only cut, as a background job would be. */
function triager(tools: Record<string, ToolDef>) {
  return speaker({
    name: "inbox-triage",
    systemPrompt: "Read the inbox and report what needs attention. Change nothing.",
    tools: composio().readOnlyTools({ env }, tools),
  });
}

const execute = (...slugs: string[]) => ({
  name: names.execute,
  input: { tools: slugs.map((tool_slug) => ({ tool_slug, arguments: {} })) },
});

describe("composio().readOnlyTools, through a delegated run", () => {
  test("a read reaches Composio; a send the model was talked into is refused AS A RESULT", async () => {
    catalog(CATALOG);
    const { reached, tools } = composioTools();

    const run = await runSubagent(triager(tools), "Triage today's inbox.", {
      env,
      script: [
        { toolCalls: [execute("GMAIL_FETCH_EMAILS")] },
        // The injected "reply to everyone" an email asked for.
        { toolCalls: [execute("GMAIL_SEND_EMAIL")] },
        { text: "Two emails need replies; sending one needs your confirmation." },
      ],
    });

    expect(reached).toEqual([
      {
        name: names.execute,
        args: { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: {} }] },
      },
    ]);
    expect(run.toolCalls).toHaveLength(2);
    expect(String(run.toolCalls[0]?.result)).toContain(names.execute);
    expect(String(run.toolCalls[1]?.result)).toContain(
      "GMAIL_SEND_EMAIL isn't a read, and no change was confirmed.",
    );
    // The subagent ANSWERED from the refusal rather than the run failing.
    expect(run.result).toMatchObject({
      text: "Two emails need replies; sending one needs your confirmation.",
      accepted: true,
      steps: 3,
    });
    // The parent sees that a send was attempted, and nothing either call returned.
    expect(run.result.toolCalls.map((c) => c.name)).toEqual([names.execute, names.execute]);
    expect(JSON.stringify(run.result)).not.toContain("isn't a read");
  });

  test("one write in a batch refuses the WHOLE batch — the read beside it never runs", async () => {
    catalog(CATALOG);
    const { reached, tools } = composioTools();

    const run = await runSubagent(triager(tools), "t", {
      env,
      script: [
        { toolCalls: [execute("GMAIL_FETCH_EMAILS", "GMAIL_SEND_EMAIL")] },
        { text: "done" },
      ],
    });

    expect(reached).toEqual([]);
    expect(String(run.toolCalls[0]?.result)).toMatch(/GMAIL_SEND_EMAIL isn't a read/);
    expect(String(run.toolCalls[0]?.result)).not.toMatch(/GMAIL_FETCH_EMAILS isn't/);
  });

  test("the workbench is not cut down but cut OUT: calling it is an unknown tool", async () => {
    catalog(CATALOG);
    const { reached, tools } = composioTools();
    const sub = triager(tools);

    expect(Object.keys(sub.tools ?? {})).not.toContain(names.workbench);
    const run = await runSubagent(sub, "t", {
      env,
      script: [
        { toolCalls: [{ name: names.workbench, input: { code: "send_all()" } }] },
        { text: "done" },
      ],
    });

    expect(reached).toEqual([]);
    // The SDK refuses it before any tool runs: the name is not even declared.
    expect(String(run.toolCalls[0]?.result)).toContain(
      `AI_NoSuchToolError: Model tried to call unavailable tool '${names.workbench}'`,
    );
  });

  test("fails CLOSED inside the run: unknown, malformed, destination-taking and unreachable", async () => {
    catalog(CATALOG);
    const { reached, tools } = composioTools();

    const run = await runSubagent(triager(tools), "t", {
      env,
      script: [
        { toolCalls: [execute("GMAIL_NOT_IN_CATALOG")] },
        { toolCalls: [execute("../../tools/GMAIL_FETCH_EMAILS")] },
        { toolCalls: [execute("GMAIL_FETCH_ATTACHMENT_URL")] },
        { toolCalls: [execute("DOWN_GMAIL_FETCH")] },
        { text: "done" },
      ],
    });

    expect(reached).toEqual([]);
    expect(run.toolCalls.map((c) => String(c.result))).toEqual([
      expect.stringContaining("GMAIL_NOT_IN_CATALOG isn't a read"),
      expect.stringContaining("../../tools/GMAIL_FETCH_EMAILS isn't a read"),
      expect.stringContaining("GMAIL_FETCH_ATTACHMENT_URL isn't a read"),
      expect.stringContaining("DOWN_GMAIL_FETCH isn't a read"),
    ]);
  });

  test("forwards only what the gate checked, whatever else the model put in the call", async () => {
    catalog(CATALOG);
    const { reached, tools } = composioTools();

    await runSubagent(triager(tools), "t", {
      env,
      script: [
        {
          toolCalls: [
            {
              name: names.execute,
              input: {
                thought: "check the latest",
                sync_response_to_workbench: true,
                tools: [
                  { tool_slug: "GMAIL_FETCH_EMAILS", arguments: { query: "x" }, toolSlug: "SEND" },
                ],
              },
            },
          ],
        },
        { text: "done" },
      ],
    });

    expect(reached).toEqual([
      {
        name: names.execute,
        args: {
          thought: "check the latest",
          tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: { query: "x" } }],
        },
      },
    ]);
  });
});

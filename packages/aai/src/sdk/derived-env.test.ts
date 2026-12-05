// Copyright 2026 the AAI authors. MIT license.
import { describe, expect, test } from "vitest";
import { agentRequiredEnv, derivedRequiredEnv } from "./derived-env.ts";

describe("derivedRequiredEnv", () => {
  test("names every MCP tokenEnv and keyed builtin, deduped", () => {
    expect(
      derivedRequiredEnv({
        mcpServers: {
          docs: { url: "https://docs.example/mcp", tokenEnv: "DOCS_MCP_TOKEN" },
          wiki: { url: "https://wiki.example/mcp", tokenEnv: "DOCS_MCP_TOKEN" },
          open: { url: "https://open.example/mcp" },
        },
        builtinTools: ["think", "brave_search", "google_places", "text_me", "open_meteo"],
      }),
    ).toEqual(["DOCS_MCP_TOKEN", "BRAVE_API_KEY", "GOOGLE_PLACES_API_KEY", "TEXTBELT_KEY"]);
  });

  test("an agent naming neither field derives nothing", () => {
    expect(derivedRequiredEnv({})).toEqual([]);
    expect(derivedRequiredEnv({ builtinTools: ["web_search", "a_future_builtin"] })).toEqual([]);
  });

  test("ignores a malformed tokenEnv rather than inventing a name", () => {
    expect(
      derivedRequiredEnv({
        mcpServers: { docs: { url: "https://docs.example/mcp", tokenEnv: 42 } },
      }),
    ).toEqual([]);
  });

  test("skips the tokenEnv of a server whose url is computed — it may be opt-in", () => {
    // A resolver is stripped from the wire, so the server arrives with no url;
    // the host reads its token only if the resolver answers a URL.
    expect(derivedRequiredEnv({ mcpServers: { archive: { tokenEnv: "ARCHIVE_TOKEN" } } })).toEqual(
      [],
    );
    expect(
      derivedRequiredEnv({
        mcpServers: { archive: { url: () => undefined, tokenEnv: "ARCHIVE_TOKEN" } },
      }),
    ).toEqual([]);
  });

  test("agentRequiredEnv is requiredEnv first, then the derived names", () => {
    expect(
      agentRequiredEnv({
        requiredEnv: ["ORDERS_API_KEY", "BRAVE_API_KEY"],
        builtinTools: ["brave_search"],
        mcpServers: { docs: { url: "https://docs.example/mcp", tokenEnv: "DOCS_MCP_TOKEN" } },
      }),
    ).toEqual(["ORDERS_API_KEY", "BRAVE_API_KEY", "DOCS_MCP_TOKEN"]);
  });
});

/**
 * Scout: a research assistant that answers by searching the open web.
 *
 * The two builtins are the whole agent — `system-prompt.md` holds the rules
 * that make it a researcher rather than a talkative model, and there is no
 * `tools/` directory. Keep it that way: a question with four sides wants
 * `topic-briefing-agent`, which puts a subagent on each of them. This template is the
 * one lookup, done properly and cited.
 *
 * **It is also the worked example for `mcpServers`** — the OTHER way an agent
 * gets tools, and the one every other template leaves undemonstrated. An MCP
 * server is a third party publishing tools over streamable HTTP, and a research
 * agent is where that earns its keep: the open web is one source, and a paid
 * archive, an internal wiki or a docs server is another one Scout cannot reach
 * with `web_search`. Its tools join Scout's own and the citation rule covers
 * them unchanged — see the `mcp_` bullet in `system-prompt.md`.
 *
 * Read {@link ARCHIVE} for the four decisions in the declaration.
 */

import { agent, type McpServerConfig, type McpServers } from "@alexkroman1/aai";

/**
 * The server KEY, and the first segment of every tool name it contributes.
 *
 * Exported because the spec asserts what the model ends up calling: the tools
 * arrive as `mcp_archive_<remote name>` (`mcpToolName`), so a server that
 * publishes `web_search` cannot land where Scout's builtin of that name stood.
 * That namespacing is the reason a key exists at all, and 24 characters is its
 * cap — long enough to be readable, short enough that the prefixed name still
 * clears what a provider accepts.
 */
export const ARCHIVE_KEY = "archive";

/**
 * Env var naming the archive's streamable-HTTP endpoint. Unset: no archive.
 *
 * Set it the way every other agent variable is set — `.env` for `aai dev`,
 * `aai secret set` for a deploy. It is read from the AGENT env the host hands
 * the resolver below, never from `process.env`: a deployed guest's agent env
 * arrives as its boot file and is never merged into `process.env`, so a gate
 * on `process.env` would turn the archive on under `aai dev` and silently off
 * on the platform.
 */
export const ARCHIVE_URL_ENV = "SCOUT_ARCHIVE_MCP_URL";

/** Env var holding the archive's bearer token — the NAME, never the token. */
export const ARCHIVE_TOKEN_ENV = "SCOUT_ARCHIVE_MCP_TOKEN";

/**
 * The archive: declared unconditionally, its endpoint and credential RESOLVED
 * from the agent env each time a host connects it.
 *
 * Four decisions worth reading, all of them the SDK's rules applied rather
 * than invented here:
 *
 * 1. **The URL is a resolver over `{ env }`, not a module-scope read.** The
 *    host calls it with the agent's own env — on the platform that is the boot
 *    file, the same record `ctx.env` is built from — so `aai secret set
 *    SCOUT_ARCHIVE_MCP_URL …` and a deploy is all it takes. Unset, the
 *    resolver THROWS, which costs this one server its tools and nothing else:
 *    the host logs one "MCP server "archive" is unavailable" line per
 *    connection and Scout runs as exactly its two builtins. That line is the
 *    price of declaring the server in a starter that ships with no archive,
 *    and it says which variable turns it on.
 * 2. **The token is a `headers` resolver, not `tokenEnv`.** `tokenEnv` is the
 *    plainer spelling, and the right one for a server that is always there —
 *    but the deploy preflight derives every `tokenEnv` into the variables a
 *    deploy REQUIRES, and a starter must deploy with no credential at all. So
 *    the bearer is read the same way the URL is, and sent only when set; both
 *    header spellings are host-only and dropped on a cross-origin redirect.
 * 3. **The wire records only that the server exists.** `toAgentConfig` strips
 *    a url resolver and every header, so neither value reaches a stored config.
 * 4. **No `pinnedTools`.** An MCP server owns its own tool descriptions and can
 *    change them after you trusted it; pinning `remote name -> fingerprint`
 *    freezes the set a human reviewed. A template cannot know a real server's
 *    fingerprints, and inventing one would pin nothing, so this trusts on first
 *    use — which is the documented default, and `withMcpTools` reports the
 *    fingerprints it discovered so a real deployment can adopt a pin by copying
 *    them in here.
 *
 * The spec reads it back off the deployed def and resolves it with an env the
 * way a host does. The annotation is what makes a mistyped field a compile
 * error at the declaration: assigned to an unannotated `const`, `token:` for
 * `tokenEnv:` widens quietly and only fails further down.
 */
const ARCHIVE: McpServerConfig = {
  url: ({ env }) => {
    const url = env[ARCHIVE_URL_ENV];
    if (!url) {
      throw new Error(
        `${ARCHIVE_URL_ENV} is not set, so Scout has no archive — set it (aai secret set ${ARCHIVE_URL_ENV} <url>) to turn the archive on`,
      );
    }
    return url;
  },
  headers: ({ env }): Record<string, string> => {
    const token = env[ARCHIVE_TOKEN_ENV];
    return token ? { authorization: `Bearer ${token}` } : {};
  },
};

/**
 * Keyed by {@link ARCHIVE_KEY}. A record rather than a list so the key is
 * stated once and cannot drift from the name the model sees.
 */
const mcpServers: McpServers = { [ARCHIVE_KEY]: ARCHIVE };

export default agent({
  name: "Scout",
  // Names the citation, because that is what separates Scout from a model
  // guessing; the researcher rules themselves are `system-prompt.md`'s.
  listing: "Answers questions by searching the open web and citing what it found",
  greeting:
    "Hey, I'm Scout. I search the web for answers. Try asking me something like, what happened in tech news today, or who won the last World Cup.",
  builtinTools: ["web_search", "visit_webpage"],
  /**
   * A ceiling on what one call may spend — the one knob this starter needs and
   * the other templates do not.
   *
   * Scout is the only agent here whose context grows with text it did not
   * write. Every `visit_webpage` result (capped at `MAX_PAGE_CHARS`, ~2,500
   * tokens) is appended to the conversation and RE-SENT on every later turn, so
   * a long call reading a dozen pages spends roughly the square of what it
   * read. Nothing else bounds that: `maxSteps` bounds one reply, not a call.
   *
   * The number is deliberately far above any real research call — a few pages
   * over a few dozen turns lands an order of magnitude under it — so it is a
   * runaway guard and not a budget a caller can feel. It is here because this
   * is a STARTER: it deploys with two builtins and no credential of its own, on
   * somebody's URL, and the shape of "left running" is exactly what this
   * catches.
   *
   * **What it costs is stated rather than hidden.** Crossing it is fatal: the
   * session ends with an `error.reported` frame and a browser client releases
   * the microphone, so the caller hears a dropped call rather than an
   * explanation. An agent that wants to say something first watches
   * `usage.updated` through `agent({ events })` and speaks before the cap
   * arrives — a fair amount of machinery for a starter, which is why this one
   * takes the blunt version and says so.
   */
  usageLimits: { totalTokens: 500_000 },
  mcpServers,
});

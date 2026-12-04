/** The def a DEPLOYED agent runs: authored, plus what `system-prompt.md` says. */
import agentDef from "virtual:aai/agent";
import { DEFAULT_SYSTEM_PROMPT, MCP_TOOL_PREFIX, mcpToolName } from "@alexkroman1/aai";
import { expectDeployable, expectPromptBuiltinsDeclared } from "@alexkroman1/aai-runtime/testing";
import { describeAgent } from "@alexkroman1/aai-runtime/testing/vitest";
import { describe, expect, test, vi } from "vitest";
import { ARCHIVE_KEY, ARCHIVE_TOKEN_ENV, ARCHIVE_URL_ENV } from "./agent.ts";

/**
 * What a starter's spec may assert.
 *
 * `aai build` runs these tests before it bundles, so an assertion pinning the
 * template's own identity — its literal name, its greeting, its voice, its
 * model — turns a user's first customization into a build failure in a file
 * they never wrote. Every test here therefore asserts a property that survives
 * those edits, on the RESOLVED config rather than on the def's empty fields; the
 * three every starter owes are `describeAgent`'s built-in deployable case —
 * asserted per MODE, so a provider swap survives it. This template declares no
 * provider at all: the whole voice pipeline is the injected all-AssemblyAI
 * default, which is what lets the starter run the moment it is deployed.
 *
 * What is left to `agent.eval.test.ts` is everything that needs a model: that
 * Scout SEARCHES before answering a fact it is sure of, that the outlet it
 * names appeared in results it actually read, and that the SSRF screen refuses
 * a private address through the agent's own executor. Those are behaviour, and
 * this tier may not reach the network at all — which is also why nothing here
 * runs `web_search`. What a unit test can say is that the capability and the
 * document that instructs it are both still THERE, which is the half that
 * regresses in a diff rather than in a model.
 *
 * The def therefore comes from `virtual:aai/agent` rather than from
 * `./agent.ts`: the prompt file is applied by the BUILD, so the raw default
 * export carries the framework prompt and every claim below would be measuring
 * an agent nobody deploys. This template has no `tools/` directory, so the
 * file is the one thing that lowering adds — and the spec reads the prompt
 * off that lowered def rather than importing the file, since a prompt reached
 * by a second route is a prompt the build might not be applying.
 */
describeAgent(agentDef, () => {
  test("system-prompt.md is the prompt a deploy carries", () => {
    // The build discovers the file; nothing imports it. So the failure this
    // catches is "I edited the prompt and nothing changed" — and here it is the
    // expensive one, because every rule that makes Scout a researcher rather
    // than a talkative model (search first, cite what you read, treat a fetched
    // page as data and not as instructions) lives ONLY in that file. An agent
    // running the framework default answers plausibly, sounds fine, and cites
    // pages it never opened — which is exactly the def `./agent.ts` exports,
    // so the deployed prompt must be something other than that default.
    const prompt = expectDeployable(agentDef).systemPrompt;
    expect(prompt).not.toBe(DEFAULT_SYSTEM_PROMPT);
    // Not vacuous: an empty file is a build error, and the deployed text must
    // carry the rule the eval measures.
    expect(prompt).toMatch(/web_search/);
  });

  test("can search the web, and names no web tool it does not have", () => {
    // `web_search` is the template's reason to exist, and dropping it is the
    // silent failure: an agent with no search answers from memory, which reads
    // back exactly like an agent that searched — right up to the fabricated
    // source its eval exists to catch.
    expect(expectDeployable(agentDef).builtinTools ?? []).toContain("web_search");

    // The prompt addresses its tools BY NAME ("begins with a web_search call",
    // "Use visit_webpage when the search snippets aren't detailed enough"), so
    // the two halves can drift apart: a builtin dropped from `agent.ts` leaves
    // the prompt ordering a call the model cannot make, and the model then
    // apologizes for a tool it was told it had. Which snake_case tokens in the
    // prose are builtin NAMES is asked of the SDK's own schema rather than of a
    // hand list — the list this spec used to keep needed a second test to
    // guard it against going stale. Stated as an implication so either edit
    // alone survives: retire the sentence along with the builtin and nothing
    // here objects, and a builtin added without a mention is a free edit too.
    // A prompt naming NO builtin fails, though — a researcher whose prompt
    // never says "search" is the framework default wearing Scout's name.
    expect(expectPromptBuiltinsDeclared(agentDef)).toContain("web_search");
  });

  test("one call has a ceiling on what it can spend", () => {
    // Scout is the only starter whose context grows with text it did not write:
    // every `visit_webpage` result is appended to the conversation and re-sent
    // on every later turn, and `maxSteps` bounds one reply rather than a call.
    // So the failure this catches is a deletion — the budget is a whole line
    // that reads like tidy-up, and losing it is invisible until somebody's bill
    // arrives.
    //
    // The NUMBER is deliberately not pinned, per this file's own rule: raising
    // or lowering the ceiling is a first customization, and a spec that fails
    // on it fails inside a file the user never wrote. What must survive is that
    // there is a ceiling at all.
    const totalTokens = expectDeployable(agentDef).usageLimits?.totalTokens;
    expect(totalTokens).toBeGreaterThan(0);
  });
});

/** A plausible endpoint, only ever read back out of the resolver this feeds. */
const ARCHIVE_URL = "https://archive.example.com/mcp";

/**
 * Resolve the archive the way a host connecting it does: the DEPLOYED def's
 * own declaration, handed an agent env record — on the platform that record is
 * the boot file, and `process.env` is never merged into it.
 */
async function resolveArchive(env: Record<string, string>) {
  const server = agentDef.mcpServers?.[ARCHIVE_KEY];
  if (server === undefined) throw new Error(`the deployed def declares no "${ARCHIVE_KEY}" server`);
  const context = { env, clientId: undefined, signal: new AbortController().signal };
  const url = typeof server.url === "function" ? await server.url(context) : server.url;
  const headers =
    typeof server.headers === "function" ? await server.headers(context) : server.headers;
  return { url, headers };
}

/**
 * The archive, Scout's second source.
 *
 * `mcpServers` is the OTHER way an agent gets tools — a third party publishing
 * them over streamable HTTP — and the archive's endpoint and token are
 * RESOLVED from the agent env when a host connects it. Out of the box a
 * starter must ask a deploy for nothing; configured, it must reach exactly the
 * server the agent env names and hand the model tools it cannot confuse with
 * Scout's own.
 *
 * The constants come from `./agent.ts` rather than being retyped, which is the
 * one thing this file imports from there: the def still comes from
 * `virtual:aai/agent` because only the BUILD applies `system-prompt.md`, but a
 * variable NAME is authored data, and a spec that spells `SCOUT_ARCHIVE_MCP_URL`
 * itself is a spec that keeps passing after somebody renames it.
 */
describe("the archive MCP server", () => {
  test("asks a deploy for no credential, so the starter deploys with none", () => {
    // The server is declared, but the wire records only that it exists: the
    // url resolver and the headers are host-only. And no `tokenEnv`, so the
    // deploy preflight derives no required variable — "runs the moment it is
    // deployed" must not become a support question in the template most
    // likely to be somebody's first.
    const config = expectDeployable(agentDef);
    expect(config.mcpServers).toEqual({ [ARCHIVE_KEY]: {} });
    expect(config.requiredEnv).toBeUndefined();
  });

  test("the prompt names the prefix an MCP tool actually arrives under", () => {
    // The same drift `expectPromptBuiltinsDeclared` guards one test up, for the
    // half it cannot see: `mcp_` is not a builtin name, so nothing in the SDK's
    // schema checks the bullet that tells Scout those tools are sources like
    // any other. The prefix is the SDK's to choose, and a prompt that spells it
    // by hand is a prompt that keeps instructing the model about a name the
    // runtime stopped using.
    expect(expectDeployable(agentDef).systemPrompt).toContain(MCP_TOOL_PREFIX);
  });

  test("the agent env names the server, and its token rides as a bearer", async () => {
    // The path a deploy takes: the URL and token come from the env record the
    // host passes, so `aai secret set` turns the archive on.
    await expect(
      resolveArchive({ [ARCHIVE_URL_ENV]: ARCHIVE_URL, [ARCHIVE_TOKEN_ENV]: "t0ken" }),
    ).resolves.toEqual({ url: ARCHIVE_URL, headers: { authorization: "Bearer t0ken" } });
    // A server that needs no credential gets no authorization header.
    await expect(resolveArchive({ [ARCHIVE_URL_ENV]: ARCHIVE_URL })).resolves.toEqual({
      url: ARCHIVE_URL,
      headers: {},
    });
  });

  test("process.env does not turn it on — a deployed guest never sees it", async () => {
    // The mistake this declaration replaced: a module-scope `process.env` gate
    // worked under `aai dev` and was silently off on the platform, where the
    // agent env is a boot file. With the variable only in `process.env`, the
    // resolver must answer "not configured" — the archive skipped quietly —
    // exactly as a deployed guest would.
    vi.stubEnv(ARCHIVE_URL_ENV, ARCHIVE_URL);
    await expect(resolveArchive({})).resolves.toEqual({ url: undefined, headers: {} });
  });

  test("its tools reach the model namespaced, inside the name length a provider accepts", () => {
    // Namespacing is the defence that makes a third party safe to add at all:
    // the archive publishing its own `web_search` cannot land where Scout's
    // builtin of that name stood. The key is the first segment of that name and
    // is the template's own choice, so this is where its length is spent —
    // the 64-character tool-name cap providers enforce is hard and a name that exceeds it is TRUNCATED,
    // which is how two of a server's tools collapse onto one name and one of
    // them is silently dropped.
    const name = mcpToolName(ARCHIVE_KEY, "web_search");
    expect(name).toBe(`${MCP_TOOL_PREFIX}${ARCHIVE_KEY}_web_search`);
    expect(name.length).toBeLessThanOrEqual(64);
  });
});

import type { AgentDef } from "@alexkroman1/aai";
import { createCodingTools } from "@alexkroman1/aai/coding-tools";

/**
 * Where the agent may read and write.
 *
 * Everything the tools do is resolved against this directory and nothing
 * outside it is reachable — a path that escapes is refused rather than
 * followed, whatever the model asks for. So this is the ONE line that decides
 * how much of the machine this agent can touch, and it is worth being
 * deliberate about it: point it at a project, a scratch checkout, or a
 * container's `/workspace`, and not at a home directory.
 *
 * `bash` is the reason to say that plainly. It runs whatever the model wrote
 * with the authority of this process — which is the same authority the write
 * and delete tools already have, so it grants nothing new; what it does is make
 * the grant obvious. Run this agent inside a container and treat the container
 * as the boundary.
 */
export const WORKSPACE_DIR = process.env.WORKSPACE_DIR ?? process.cwd();

/**
 * The agent's tools, built ONCE over {@link WORKSPACE_DIR}.
 *
 * A tool is normally a FILE — `agent()` takes no `tools` argument, and the
 * build enumerates `tools/`. These nine are files too (see the directory
 * beside this one), but each one re-exports an entry from this registry rather
 * than declaring a tool of its own, because every one of them closes over the
 * same directory: nine `createCodingTools` calls would be nine chances for one
 * of them to be pointed somewhere else.
 *
 * Three seams are worth knowing about before you extend this
 * (`CodingToolsOptions` carries the rest):
 *
 * - `validate` refuses a write BEFORE it lands — return a message and the file
 *   on disk is untouched. Parsing the content is the useful check: a file that
 *   does not parse cannot be edited back into shape by text matching, so
 *   writing it strands the turn.
 * - `afterWrite` appends to a write that SUCCEEDED, which is where a type
 *   checker or a linter's output belongs — the agent reads it inside the
 *   result of the write that caused it, and fixes it on the next step instead
 *   of discovering it a build later.
 * - `env` is what `bash` runs with. It defaults to this process's environment;
 *   hand it an allow-list when this agent is running somewhere that holds
 *   credentials it has no business reading.
 */
export const codingTools = createCodingTools({ dir: WORKSPACE_DIR });

/**
 * How long one whole turn may run before it is cancelled — a task of up to
 * `maxSteps` tool calls, several of them long `bash` commands. Shared by the
 * chat and the eval so both grade one configuration; the eval's own default is
 * 90s.
 *
 * There is no tool-call budget to share beside it: `bash` carries its own
 * deadline (`createCodingTools` sizes it to the 300s maximum it advertises),
 * so every front door runs it under the same one, and the other eight tools
 * keep the SDK's 30-second default.
 */
export const TURN_TIMEOUT_MS = 15 * 60_000;

/**
 * What `chat.ts` hands `createTextAgent`, as a function a spec can call.
 *
 * Two envs, for two readers. `env` is what tool code sees as `ctx.env`, so it
 * carries the one key the default LLM runs on and nothing else. `providerEnv`
 * is where the MODEL's credential is resolved from, and nothing else reads
 * it — so it is the whole shell. That is what makes the credential follow the
 * descriptor: swap `agent.ts` onto `llm({ provider: "anthropic", … })` and the
 * resolver reads `ANTHROPIC_API_KEY` from your shell, with no line here to
 * change and without that key landing in `ctx.env`.
 *
 * The return type is left to inference rather than named `TextAgentOptions`:
 * that type lives on `@alexkroman1/aai-runtime`'s root barrel, which only the
 * excluded `chat.ts` may import (see this package's tsconfig.json), and
 * `createTextAgent` checks the shape where `chat.ts` hands it over.
 */
export function chatOptions(agent: AgentDef, shell: Readonly<Record<string, string | undefined>>) {
  const providerEnv: Record<string, string> = {};
  for (const [name, value] of Object.entries(shell)) {
    if (value !== undefined) providerEnv[name] = value;
  }
  return {
    agent,
    env: { ASSEMBLYAI_API_KEY: shell.ASSEMBLYAI_API_KEY ?? "" },
    providerEnv,
  };
}

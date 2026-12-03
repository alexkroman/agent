// Copyright 2026 the AAI authors. MIT license.
/**
 * Resolving the three pipeline provider instances — and, more interestingly,
 * deciding WHEN to.
 *
 * Split from `runtime.ts` because the "when" is a policy with a bug behind it,
 * not a line of construction. Resolution is per RUNTIME rather than per session
 * (every session reuses the same three openers — each `open()` takes the
 * session's key and mints its stream or model), and credentials come from
 * `providerEnv` like every other provider-facing path: resolving from `env`
 * bypassed `withHostCredentialFallback` and killed `aai dev` for pipeline agents
 * on shell-exported keys.
 */

import type { AgentDef } from "@alexkroman1/aai";
import type { LlmProvider } from "@alexkroman1/aai/llm";
import type { SessionMode } from "@alexkroman1/aai/manifest";
import type { SttProvider } from "@alexkroman1/aai/stt";
import type { TtsProvider } from "@alexkroman1/aai/tts";
import { resolveLlmOpener, resolveStt, resolveTts } from "../providers/resolve.ts";
import { declaredContextTokens } from "../transports/pipeline/index.ts";
import type { ResolvedPipelineProviders } from "./transport.ts";

/** The effective providers a runtime resolved for itself, plus its mode. */
type EffectiveProviders = {
  mode: SessionMode;
  stt: SttProvider | undefined;
  llm: LlmProvider | undefined;
  tts: TtsProvider | undefined;
};

/**
 * Resolve the three provider instances. Null unless the mode is pipeline and
 * all three are present.
 */
function resolvePipelineProviders(
  p: EffectiveProviders,
  env: Record<string, string>,
): ResolvedPipelineProviders | null {
  if (p.mode !== "pipeline" || !(p.stt && p.llm && p.tts)) return null;
  // Each stage's env var travels with its opener, so nothing downstream has to
  // keep the raw descriptors around just to re-derive a credential — and every
  // stage, the LLM included, is KEYED per session, at open.
  return {
    stt: resolveStt(p.stt, env),
    llm: resolveLlmOpener(p.llm, env),
    llmContextWindow: declaredContextTokens(p.llm),
    tts: resolveTts(p.tts, env),
  };
}

/**
 * A memoized resolver, resolved EAGERLY for a voice agent and deferred for a
 * workflow app.
 *
 * Eager is what makes a voice agent report an unknown provider kind at startup
 * rather than at whatever moment someone first speaks. A missing KEY is no
 * longer found here: every stage, the LLM included, is keyed at `open`, once per
 * session — `requiredProviderEnvVars` is the preflight that reports it at boot.
 *
 * Never for a `mode: "workflow-app"` agent. That server declines `/websocket` and
 * defaults telephony off, so its providers are the default triple
 * `defaultProviders` injected into an agent that declared none — a credential
 * nothing will ever dial. Resolving it anyway was FATAL: a workflow app with no
 * AssemblyAI key could not boot, dying on "AssemblyAI LLM: missing API key"
 * under `aai dev` and answering 500 on the workflow API of a deployed app whose
 * workflows are fine. (`requiredProviderEnvVars` is the same rule for the
 * preflights; "Workflow apps" in `packages/aai-ui/src/CLAUDE.md` has the story.)
 *
 * DEFERRED rather than skipped, because one path can still open a session on a
 * static agent — an embedder passing `createServerForRuntime({ telephony: true })` — and
 * it should report the missing key by name rather than the transport factory's
 * "no transport for session", which is what a hardcoded null would produce.
 *
 * @internal
 */
export function createPipelineProviderResolver(opts: {
  agent: Pick<AgentDef, "mode">;
  effectiveProviders: EffectiveProviders;
  providerEnv: Record<string, string>;
}): (sessionEnv?: Record<string, string>) => ResolvedPipelineProviders | null {
  // Boxed rather than a bare `??=`: `null` is a legitimate resolved value (an
  // S2S agent), and nullish-assignment would re-resolve it on every call.
  let resolved: { value: ResolvedPipelineProviders | null } | undefined;
  // A session on its client's OWN keys (`RuntimeOptions.credentials`) resolves
  // against THAT env: a `fallback([...])` stage keys each member from the env it
  // was resolved with, so the runtime's resolution would open every member past
  // the first on the operator's keys. One per env object — a session holds one
  // for its life — and resolution builds nothing, so this costs a lookup.
  const bySessionEnv = new WeakMap<object, ResolvedPipelineProviders | null>();
  const resolve = (sessionEnv?: Record<string, string>): ResolvedPipelineProviders | null => {
    if (sessionEnv !== undefined && sessionEnv !== opts.providerEnv) {
      if (!bySessionEnv.has(sessionEnv)) {
        bySessionEnv.set(sessionEnv, resolvePipelineProviders(opts.effectiveProviders, sessionEnv));
      }
      return bySessionEnv.get(sessionEnv) ?? null;
    }
    resolved ??= { value: resolvePipelineProviders(opts.effectiveProviders, opts.providerEnv) };
    return resolved.value;
  };
  if (opts.agent.mode !== "workflow-app") resolve();
  return resolve;
}

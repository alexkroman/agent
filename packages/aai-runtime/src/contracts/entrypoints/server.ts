// Copyright 2026 the AAI authors. MIT license.
/**
 * Capability contract: `server`.
 *
 * Serving an agent over HTTP and a WebSocket: the three entry points a
 * self-hosted deployment picks between and the env types they take. The
 * credential fallback and the preflight derivation (`withHostCredentialFallback`,
 * `requiredProviderEnvVars`) are the CLI's, on `/internal`. WHO may open a
 * session is the `auth` capability's (`/auth`); the options here name its
 * opaque `SessionAuth` handle and nothing behind it.
 *
 * Re-exported from `@alexkroman1/aai-runtime`. This file is not shipped and
 * nothing imports it — it exists so `pnpm check:api-contracts` can extract a
 * report for this capability alone, hash it, and hold it to a committed epoch.
 * See `scripts/api-contracts.mjs`.
 */

export {
  type AgentEnv,
  type AgentServer,
  type AgentServerOptions,
  type ClientCredentials,
  createAgentServer,
  createHostServer,
  createServerForRuntime,
  DEFAULT_LISTEN_HOST,
  type HostServerOptions,
  type HostSessionDefaults,
  type ProviderEnv,
  type RuntimeServerOptions,
  type ServerCredentials,
  type ServerExposure,
  type ServerGate,
  type ServerGateIdentity,
  type ServerRequestHook,
  type ServerRouteFamily,
  type ServerUpgradeHook,
  type SharedServerOptions,
} from "../../runtime-barrel.ts";

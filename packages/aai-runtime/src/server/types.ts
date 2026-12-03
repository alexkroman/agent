// Copyright 2026 the AAI authors. MIT license.
/**
 * The agent server's public shape, split from its implementation.
 *
 * `server.ts` sat at the 500-line cap and these four exported types are ~135
 * of those lines with no behaviour in them — the same seam
 * `session/core-types.ts` takes, for the same reason. `server.ts` re-exports
 * all four, so every existing import path is unchanged.
 */

import type http from "node:http";
import type { AgentDef, ToolUi } from "@alexkroman1/aai";
import type { Logger } from "../logger.ts";
import type { AgentRuntime } from "../runtime/index.ts";
import type { CarrierName } from "../telephony/carriers.ts";
import type { ServerExposure, ServerGate } from "./access-gate.ts";
import type { SessionAuth } from "./session-auth.ts";

/**
 * The session-facing slice of a runtime — all {@link createServerForRuntime} needs.
 * A runtime built with `createRuntime` satisfies it directly.
 *
 * Narrowed to these members (rather than demanding a full `AgentRuntime`) so an
 * embedder can supply a lazily-built runtime facade. `workflows` is optional on
 * `AgentRuntime` itself, so a facade written before it existed still satisfies
 * this — the workflow API then answers 404, which is the truthful reply for a
 * runtime that offers no client.
 */
export type SessionRuntime = Pick<
  AgentRuntime,
  "startSession" | "shutdown" | "workflows" | "sessionEvents" | "deliverWorkflow" | "serveRoute"
>;

/**
 * First look at every WebSocket upgrade. Return true to claim it (the server
 * then leaves the socket alone); return false to fall through to the standard
 * `/websocket` session handling. Lets an embedder (the platform's guest
 * harness) add its own upgrade surface — its host control channel — without a
 * second HTTP server.
 *
 * @public
 */
export type ServerUpgradeHook = (
  req: http.IncomingMessage,
  socket: import("node:stream").Duplex,
  head: Buffer,
) => boolean;

/**
 * First look at every HTTP request (after `/health`). Return true to claim it —
 * the server then leaves the response alone. The {@link ServerUpgradeHook}'s
 * HTTP twin: lets an embedder (the platform's guest harness) add its own HTTP
 * surface — the studio coding agent's chat endpoint — without a second HTTP
 * server.
 *
 * @public
 */
export type ServerRequestHook = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: string,
  method: string,
) => boolean;

export type { ClientCredentials, ServerCredentials } from "../providers/client-credentials.ts";

/**
 * The options every front door over {@link createServerForRuntime} passes straight
 * through — a logger and the two request hooks.
 *
 * Shared rather than restated because {@link createAgentServer} and
 * `createHostServer` are wrappers, not alternative APIs: a hook added here has
 * to reach both, and three identically-documented fields copied into each is
 * how one of them silently stops offering it.
 *
 * Spreading a bag of these into {@link RuntimeServerOptions} is the point, and for a
 * while it did not compile. An optional field spreads as `T | undefined`, so
 * the three matching fields on `RuntimeServerOptions` have to ACCEPT `undefined` or
 * `exactOptionalPropertyTypes` rejects the whole object (TS2379) — which meant
 * the one bag that exists to reach all three front doors could not be handed to
 * any of them, and each wrapper forwarded the fields one at a time instead.
 * They carry `| undefined` now, on both sides; do not narrow either back.
 *
 * Each field is DECLARED here rather than indexed out of
 * `RuntimeServerOptions["…"]`: an indexed field has no doc of its own and
 * moves whenever the other type does, so a change to one door's option read
 * as a change to every door's.
 *
 * @input
 */
export type SharedServerOptions = {
  /** Structured logger. Defaults to the console logger. */
  logger?: Logger | undefined;
  /** First look at every WebSocket upgrade — see {@link ServerUpgradeHook}. */
  upgrade?: ServerUpgradeHook | undefined;
  /** First look at every HTTP request — see {@link ServerRequestHook}. */
  request?: ServerRequestHook | undefined;
  /**
   * Who may open a session on `WS /websocket` — a handle from
   * `createSessionAuth()` on `@alexkroman1/aai-runtime/auth`. Off unless
   * configured: `AAI_SESSION_SECRET` in the server's env turns the built-in
   * ticket check on without it.
   */
  auth?: SessionAuth | undefined;
  /**
   * Per-user tenancy: identify every request and WebSocket upgrade, force its
   * `?client=` to the identity (whatever the caller wrote), let `public` paths
   * through with `?client=` stripped, hand sign-in routes to `handle`, and
   * answer anonymous ones per `anonymous`. Refuses a non-canonical URL (an
   * encoded separator or dot, a dot segment, an empty segment) with 400 before
   * anything else reads it. Off unless set. See `ServerGate`.
   *
   * Behind a gate, `expose` defaults to every family but `workflows` and
   * `sessionEvents`: both read records by id with no notion of a client.
   */
  gate?: ServerGate | undefined;
  /**
   * Which route families this server answers — `"all"` (the default without a
   * `gate`) or a list such as `["phone"]` for a phone-only deployable.
   * Anything outside it answers 404 (an upgrade, a bare 404) before any
   * handler sees it. `/health` is always exposed. See `ServerRouteFamily`.
   */
  expose?: ServerExposure | undefined;
};

/**
 * Configuration for {@link createServerForRuntime}.
 *
 * @input
 */
export type RuntimeServerOptions = {
  /** The runtime sessions are started on — see `createRuntime`. */
  runtime: SessionRuntime;
  /** Display name served by `GET /client-config`. Defaults to `"agent"`. */
  name?: string;
  /** Directory of static client assets to serve at `/`. */
  clientDir?: string;
  /** Structured logger. Defaults to the console logger. */
  logger?: Logger | undefined;
  /**
   * Environment for host-mode connections (a `?host=1` WebSocket whose first
   * `config` frame supplies its own agent) and the source of secrets for the
   * per-connection runtime.
   *
   * Supplying `env` does not by itself enable host mode: it is opt-in via
   * `AAI_ALLOW_HOST` (see `isHostAllowed`). Omitting `env` disables host mode
   * unconditionally — any `?host=1` connection is rejected.
   *
   * It need not carry provider credentials at all: a client may bring its own
   * in the handshake's `credentials` block, which wins over anything here for
   * that connection. A server holding only `AAI_ALLOW_HOST` is the multi-tenant
   * shape — every session runs on the caller's key, so an unauthenticated
   * client has no operator credential to spend. See `examples/host-server`.
   */
  env?: Record<string, string>;
  /**
   * The deployed agent. Host-mode sessions inherit its `stt`/`llm`/`tts`
   * provider config so they run the operator's configured pipeline instead of
   * the default S2S path. Only prompt/greeting/tools come from the client.
   */
  hostBaseAgent?: AgentDef;
  /** Agent greeting, included in the `GET /client-config` response. */
  greeting?: string;
  /**
   * Each tool's declared icon and label (`tool({ ui })`), by name, included in
   * the `GET /client-config` response so a page renders a call the way the
   * tool said to. `toolUiMap(agentToolsets(agent))` builds it;
   * `createAgentServer` passes it for you.
   */
  tools?: Record<string, ToolUi> | undefined;
  /**
   * Base URL of a PLATFORM that serves this agent's upload bytes for it.
   *
   * Its presence puts workflow uploads on the brokered path, where every byte operation
   * goes to `<uploadBroker>/uploads/<id>/<offset>` and this process holds no bucket
   * credential; absent, the store reads the `AAI_UPLOAD_STORAGE_*` keys and talks to a
   * bucket itself, as `aai dev` does. `host/_upload-blobs.ts` has the argument.
   *
   * **Deliberately NOT `publicUrl`.** That one answers "where do third parties reach
   * me", which a self-hosted agent behind a proxy also answers — reusing it would put
   * such an agent on a byte route nothing serves. This is a claim about the DEPLOYMENT.
   */
  uploadBroker?: string;
  /** First look at every WebSocket upgrade — see {@link ServerUpgradeHook}. */
  upgrade?: ServerUpgradeHook | undefined;
  /** First look at every HTTP request (after `/health`) — see {@link ServerRequestHook}. */
  request?: ServerRequestHook | undefined;
  /**
   * What this server's front door IS: `"static"` for a `mode: "workflow-app"`
   * agent (see `AgentDef.mode`), else `"voice"`. Defaults to `"voice"`.
   *
   * `"static"` turns off the voice surfaces rather than merely not advertising
   * them: `/websocket` is declined with a reason. It is reported in
   * `GET /client-config` so a browser knows before it dials. (Telephony is off
   * for a static agent because it is off for EVERY agent that does not declare
   * a carrier — see `telephony` below.)
   */
  page?: "voice" | "static";
  /**
   * Which phone carriers may open a media stream on `WS /phone` — see
   * `AgentDef.telephony`. Defaults to NONE: the route refuses every upgrade
   * unless something declares a carrier.
   *
   * `createAgentServer` reads the declaration off the agent, which is where it
   * belongs; this is the same statement for an embedder that hands in a runtime
   * rather than an agent, and it is what that door forwards.
   *
   * It used to default ON for any voice agent, on the argument that the route
   * grants exactly what `/websocket` beside it grants — the same session, agent
   * and credentials. True, and beside the point: this is the one door dialled
   * from OUTSIDE the deployment, by a carrier following a phone number, and an
   * agent with no phone number was serving it without ever saying so.
   */
  telephony?: boolean | readonly CarrierName[];
  /**
   * Check carrier signatures on `/phone`. Off unless set; `createAgentServer`
   * sets it, so `aai start` and a scaffold `server.mjs` check.
   *
   * When set and the agent `env` holds `TWILIO_AUTH_TOKEN` (or
   * `TELNYX_PUBLIC_KEY`), the call-answering webhook (`GET|POST /phone`) must
   * carry a valid carrier signature, and so must Twilio's Media Streams
   * handshake on `WS /phone` — a bad or missing one is refused with 403. An env
   * with neither secret checks nothing. `AAI_PHONE_SIGNATURE=log` in the env
   * logs a failed check instead of refusing, for migrating a deployment.
   *
   * `publicUrl` is the origin (plus any path prefix) the carrier dials — the
   * phone number's webhook URL minus `/phone`. Twilio signs the URL it
   * requested, so behind a TLS-terminating proxy this is REQUIRED for the
   * check to pass; absent, the request's `Host` and `X-Forwarded-Proto` stand
   * in, which is right only when the proxy forwards both unchanged.
   */
  telephonySignatures?: { publicUrl?: string | undefined } | undefined;
  /**
   * Who may open a session on `WS /websocket`: a session ticket check, an
   * `Origin` allowlist, and resume bound to the identity that opened the
   * session — a handle from `createSessionAuth()` on
   * `@alexkroman1/aai-runtime/auth`. Off unless configured:
   * `AAI_SESSION_SECRET` in `env` turns the built-in ticket check on without
   * this.
   *
   * A FIELD rather than something plugged through {@link ServerUpgradeHook},
   * because that hook cannot express it: it answers synchronously, so an async
   * ticket check cannot decide there; a claimed socket cannot be handed back to
   * the session path once admitted; resume ownership has to be recorded on the
   * session this server STARTS; and the ticket subprotocol must be kept out of
   * this server's own handshake reply. The field is one opaque handle, and every
   * type behind it is the `auth` capability's.
   */
  auth?: SessionAuth | undefined;
  /**
   * Per-user tenancy: identify every request and WebSocket upgrade, force its
   * `?client=` to the identity (whatever the caller wrote), let `public` paths
   * through with `?client=` stripped, hand sign-in routes to `handle`, and
   * answer anonymous ones per `anonymous`. Refuses a non-canonical URL (an
   * encoded separator or dot, a dot segment, an empty segment) with 400 before
   * anything else reads it. Off unless set. See `ServerGate`.
   *
   * Behind a gate, `expose` defaults to every family but `workflows` and
   * `sessionEvents`: both read records by id with no notion of a client.
   */
  gate?: ServerGate | undefined;
  /**
   * Which route families this server answers — `"all"` (the default without a
   * `gate`) or a list such as `["phone"]` for a phone-only deployable.
   * Anything outside it answers 404 (an upgrade, a bare 404) before any
   * handler sees it. `/health` is always exposed. See `ServerRouteFamily`.
   */
  expose?: ServerExposure | undefined;
};

/**
 * Handle returned by {@link createServerForRuntime}.
 *
 * @sealed
 */
export type AgentServer = {
  /**
   * Start listening. `host` defaults to {@link DEFAULT_LISTEN_HOST} (loopback)
   * — pass `"0.0.0.0"` to deliberately expose the server on other interfaces.
   */
  listen(port?: number, host?: string): Promise<void>;
  close(): Promise<void>;
  /**
   * The bound port, or `undefined` when this server is not listening.
   *
   * Read off the underlying {@link AgentServer.node} rather than recorded by
   * {@link AgentServer.listen}, so it is right no matter who bound the socket
   * — a host that took {@link AgentServer.node} and called `listen` on it
   * itself gets the port here, where a value latched by our own `listen` would
   * answer `undefined` for a server that is plainly serving.
   */
  port: number | undefined;
  /**
   * The `node:http` server underneath — fully wired (routes, the WebSocket
   * upgrade handler, the timeouts) and deliberately NOT listening.
   *
   * It is here because a serverless host is handed a server rather than
   * asked to start one: Vercel's Node runtime wants
   * `export default <http.Server>` from the module and binds the socket
   * itself, and Fastify/Express-shaped embedders likewise mount onto a server
   * object. Without this the only route was to `listen()` on an ephemeral port
   * inside the function and proxy HTTP plus upgrades to it — a hop that buys
   * nothing.
   *
   * ```ts
   * // deployed to Vercel through its own `@vercel/node` builder
   * import { agent } from "@alexkroman1/aai";
   * import { createAgentServer } from "@alexkroman1/aai-runtime";
   *
   * const server = createAgentServer({
   *   agent: agent({ name: "Support" }),
   *   env: { ASSEMBLYAI_API_KEY: process.env.ASSEMBLYAI_API_KEY ?? "" },
   * });
   *
   * export default server.node; // no listen() — the platform binds it
   * ```
   *
   * **`close()` still works** — it closes whatever is listening, so it does not
   * care which side called `listen`.
   *
   * ## A host that never raises `upgrade` can still serve a WebSocket
   *
   * This used to say Vercel Functions were request/response only and that
   * `WS /websocket` and `WS /phone` were therefore unreachable there. That is
   * wrong, and it is the claim a voice agent's whole deployment turns on. What
   * is true is narrower: some hosts do not raise the EVENT. Vercel exposes the
   * raw `{ req, socket, head }` through a per-request context instead
   * (`globalThis[Symbol.for("@vercel/request-context")].get().upgradeWebSocket()`),
   * and re-emitting that triple onto this server is the whole adapter — see
   * `VERCEL_ENTRY_SOURCE` in `@alexkroman1/aai-cli`, which `aai build --target
   * vercel` emits, and which is verified against a real handshake.
   *
   * So the rule is: reach for the host's own upgrade channel before concluding
   * it has none. A host that genuinely has neither still runs the HTTP surface
   * — `/health`, `/client-config`, `/workflows/*`, the webhook route, static
   * assets — which is what a `mode: "workflow-app"` workflow app needs and all it
   * needs.
   */
  node: http.Server;
};

/**
 * Default bind address. Loopback, not every interface: this server
 * authenticates no one unless `auth` or `AAI_SESSION_SECRET` is set, so
 * binding `0.0.0.0` by default put a
 * developer's agent — and the provider credentials backing it — in reach of
 * anyone on the same network (a shared office or cafe LAN). Exposing it is now
 * an explicit choice by the caller.
 */

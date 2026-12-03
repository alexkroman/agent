// Copyright 2026 the AAI authors. MIT license.
/**
 * Serve one agent — the front door over `createRuntime` + `createServerForRuntime`.
 *
 * The two-layer pair underneath stays exported and unchanged: an embedder that
 * needs `runtime.startSession(ws)` inside an existing HTTP stack, or a server
 * whose runtime does not exist yet (the guest harness builds its runtime on the
 * first session, after the bundle arrives over RPC), still reaches for them
 * directly. This is for the ordinary case — you have an agent, serve it — which
 * had to say three things by hand, one of which failed silently:
 *
 * - **`name` and `greeting` were re-stated from the agent.** `SessionRuntime` is
 *   deliberately narrowed to `startSession`/`shutdown`, so `createServerForRuntime` cannot
 *   see the agent and the caller passed both again. Omitting `greeting` raised
 *   nothing — `GET /client-config` just served none, and the browser client
 *   rendered no greeting. A dropped field with no failure signal is the bug
 *   class the canonical-config rule exists to prevent; here the fields come off
 *   the agent, so there is nothing to drop.
 * - **`clientDir` meant module archaeology.** Use `defaultClientDir` from
 *   `@alexkroman1/aai-ui/client-dir`.
 * - **Shutdown ordering.** `AgentServer.close()` already shuts the runtime down,
 *   so callers who also called `runtime.shutdown()` were doing it twice.
 * - **The TABLES did not come with the database.** A `DATABASE_URL` puts session
 *   state and durable runs in Postgres and the boot line said so, while nothing
 *   on this path created either set of tables — the two public `ensure*Schema`
 *   functions had production callers in `aai-cli` alone. See
 *   `agent-server-schemas.ts`, which is the fourth instance of this module's
 *   own failure class: a door that reports a capability it did not wire.
 *
 * **A field this bag does not carry is a field nobody can reach**, which is the
 * failure mode a front door has and a two-call pair does not: dropping back to
 * `createRuntime` + `createServerForRuntime` to set one option means restating by hand
 * every field this function derives, i.e. re-opening the silent drop above.
 * `telephony` was the sharp instance — on by default for any voice agent, and
 * unreachable from here, so every server built through this door mounted a
 * `WS /phone` nobody had asked for and nobody could switch off. Its neighbour
 * `page` was worse: the agent DECLARES it and nothing carried the declaration
 * through. Both are here now, and telephony is a declaration too: the default
 * is what the agent says, which is nothing unless it names a carrier.
 *
 * What deliberately stays out is `createServerForRuntime`'s host-mode pair (`env`,
 * `hostBaseAgent`) — a server whose sessions run agents their callers supply is
 * `createHostServer`, not this — and `createRuntime`'s testing and sandbox seams
 * (`executeTool`, `toolSchemas`, `createWebSocket`, `runCode`, `fetch`), which
 * are `@internal` and belong to the platform's own harness.
 *
 * Import via `@alexkroman1/aai-runtime`. See `examples/self-hosted-server`.
 */

import type http from "node:http";
import type { AgentDef } from "@alexkroman1/aai";
import type { AgentEnv, ProviderEnv } from "@alexkroman1/aai/host-internal";
import {
  publishClientInboxDefaults,
  publishStepEnv,
  publishStepPublicUrl,
} from "@alexkroman1/aai/host-internal";
import { frontDoorOf, toolUiMap } from "@alexkroman1/aai/internal";
import { omitUndefined } from "@alexkroman1/aai/utils";
import type { RunCodeExecutor } from "../host-agent-options.ts";
import { consoleLogger } from "../logger.ts";
import type { Db } from "../postgres-db.ts";
import type { ServerCredentials } from "../providers/client-credentials.ts";
import { createRuntime } from "../runtime/index.ts";
import type { CarrierName } from "../telephony/carriers.ts";
import { enabledCarriers } from "../telephony/telephony-server.ts";
import type { WorkflowJournal } from "../workflow/journal/handle.ts";
import { handleWorkflowRequest } from "../workflow/serve.ts";
import { ensureOwnedSchemas, ownedSchemaUrl } from "./agent-server-schemas.ts";
import { agentServerEnv } from "./env.ts";
import { routeMatches, SERVER_ROUTES, type ServerRoute } from "./routes.ts";
import { type AgentServer, createServerForRuntime, type SharedServerOptions } from "./server.ts";

/**
 * `HEAD /health` — the verb the health route did not answer.
 *
 * {@link SERVER_ROUTES}`.health` declares `GET` alone, so a HEAD fell past the
 * dispatch, past the embedder hook, past static serving, and out of the 404 at
 * the end: `GET /health` 200, `HEAD /health` 404, on the one route an operator
 * points a probe at. HEAD is what a load balancer sends by DEFAULT — HAProxy's
 * `option httpchk`, several ALB and nginx checks — so the deployment that most
 * needs a health check is the one that was told there is none.
 *
 * A HEAD answer is the GET's headers with no body (RFC 9110), and Node drops
 * the body of a HEAD response itself, so there is nothing here to keep in step
 * with what `GET /health` serializes.
 *
 * Claimed through this door's `request` hook rather than in `createServerForRuntime`,
 * which is not this package's to widen from here. If that dispatch ever adds
 * the verb, this stops being REACHED rather than starting to disagree — the
 * health route is matched there before any hook runs.
 */
const HEALTH_HEAD_ROUTE = {
  ...SERVER_ROUTES.health,
  methods: ["HEAD"],
} as const satisfies ServerRoute;

/** Configuration for {@link createAgentServer}. */
// An interface rather than an intersection: TypeDoc documents inherited
// members of an interface, and cannot resolve a `{@link X.member}` into one
// side of an `A & B` alias — which is how the `providerEnv` link below broke.
/** @input */
export interface AgentServerOptions extends SharedServerOptions {
  /**
   * The agent to serve. Its `name` and `greeting` feed `GET /client-config`.
   *
   * Declared rather than indexed out of `RuntimeOptions["agent"]`, so this
   * door's contract is written on its own page; `agent-server-forwarding.ts`
   * is what holds it assignable to what `createRuntime` accepts.
   */
  agent: AgentDef;
  /**
   * The agent's own env — what tool code sees as `ctx.env`, and where provider
   * credentials resolve from unless {@link AgentServerOptions.providerEnv} is
   * set. Nothing falls back to the host's `process.env`: assembling this is
   * deliberate, not boilerplate.
   *
   * The SERVER reads it too, and for a long time it did not: this option was
   * forwarded to the runtime alone, so three of the four things `createServerForRuntime`
   * takes out of an env were silently dropped by the door most self-hosters use.
   * `AAI_WORKFLOW_API_TOKEN` — documented as what CLOSES `/workflows/*` — did
   * nothing, so an operator who set it was still serving that API, and its
   * upload write routes, open; `AAI_SESSION_EVENTS_TOKEN` did nothing one route
   * over; and `DATABASE_URL` did nothing, so a workflow upload's record went to
   * this process's temp directory and was gone by the time a resumed run read
   * it, however the app's database was provisioned. The guest harness had the
   * same bug and the same three symptoms — see `agentServerEnv`, which is also
   * what keeps `AAI_ALLOW_HOST` from riding along.
   */
  env: AgentEnv;
  /**
   * Env used to resolve provider credentials, when they should NOT also be
   * visible to tool code as `ctx.env` — see `RuntimeOptions.providerEnv`.
   */
  providerEnv?: ProviderEnv | undefined;
  /**
   * Static client assets to serve at `/`. For the prebuilt browser client,
   * pass `defaultClientDir` from `@alexkroman1/aai-ui/client-dir`.
   */
  clientDir?: string;
  /**
   * SQL database backing the runtime's OWN stores — session slots, the workflow
   * journal and its key index. Never handed to tool code; see
   * `RuntimeOptions.db`.
   */
  db?: Db | undefined;
  /**
   * The durable-run journal this deployment OWNS — see `RuntimeOptions.journal`.
   * Absent, the runtime resolves its own and the boot line names which.
   *
   * The FOURTH silent drop through this door, and the one that says the pattern
   * needs a check rather than more vigilance: `telephony` mounted an
   * unauthenticated surface nobody could switch off, `page` served a static
   * agent the voice routes, `env` left `AAI_WORKFLOW_API_TOKEN` doing nothing,
   * and this left a deployment that owns a database unable to say so — its runs
   * went wherever the runtime guessed. Each was found by somebody needing the
   * option, which is the wrong detector. {@link ForwardingGap} is the right one.
   */
  journal?: WorkflowJournal | undefined;
  /**
   * Where this server is reachable from outside — see `RuntimeOptions.publicUrl`.
   * `ctx.workflows.publicWebhookUrl()` is the only reader; without it, it throws.
   *
   * Declared HERE and not on {@link SharedServerOptions}, although the two
   * other front doors share that bag. The bag exists so a hook added to it reaches
   * both wrappers, and this is not that shape: `createServerForRuntime` builds no workflow
   * client (its runtime is handed in), and `createHostServer`'s sessions run
   * caller-supplied agents, which declare no workflows. On either it would be a
   * field that quietly does nothing.
   */
  publicUrl?: string | undefined;
  /**
   * Each signed-in client's OWN provider keys — see `RuntimeOptions.credentials`,
   * which this sets. The server asks it before each session's handshake, so it
   * requires a `gate` (construction throws otherwise). Declared HERE, not on
   * {@link SharedServerOptions}: it belongs to the runtime this door builds,
   * and `createServerForRuntime` reads it from the runtime it is handed.
   */
  credentials?: ServerCredentials | undefined;
  /**
   * What this server's front door IS — see `RuntimeServerOptions.page`. Defaults to
   * what the agent's own `mode` implies (`"static"` for `mode: "workflow-app"`,
   * else `"voice"`), so declaring the mode on the agent is enough.
   *
   * Read off the agent for the same reason `name` and `greeting` are, and it is
   * the same silent drop: a `mode: "workflow-app"` agent served through this door
   * still mounted `/websocket` and `/phone`, and answered `GET /client-config`
   * as a voice agent, because nothing carried the declaration through. Set it
   * here only to override what the agent says.
   */
  page?: "voice" | "static" | undefined;
  /**
   * Which phone carriers may open a media stream on `WS /phone` — see
   * `AgentDef.telephony`. Defaults to the agent's own declaration, so
   * `agent({ telephony: ["twilio"] })` is enough and an agent that declares
   * nothing serves no carrier.
   *
   * Read off the agent for the same reason `page` is, and set here only to
   * override what the agent says — an operator who wants the surface gone from
   * one deployment of an agent that does declare a carrier passes `false`.
   */
  telephony?: boolean | readonly CarrierName[] | undefined;
  /**
   * The `run_code` executor — see `RuntimeOptions.runCode`. Absent, the builtin
   * refuses, as it always has off-platform.
   *
   * Forwarded, where the other sandbox seams are not, because a self-hosted
   * server now has one worth passing: `aai start` hands the zero-permission
   * Deno executor through here when `AAI_RUN_CODE=deno` (see `aai-cli`'s
   * `_run-code-deno.ts`). An executor that evaluates in THIS process would
   * defeat the reason the builtin refuses; pass one that isolates.
   */
  runCode?: RunCodeExecutor | undefined;
  /**
   * Base URL of a PLATFORM that serves this agent's upload bytes for it — see
   * `RuntimeServerOptions.uploadBroker`. Absent, this process talks to a bucket
   * itself.
   */
  uploadBroker?: string | undefined;
}

/**
 * Serve ONE AGENT DEFINITION over HTTP + WebSocket — the self-hosting front
 * door. It builds the runtime itself and reads `name`, `greeting`, `page` and
 * `telephony` off the agent; reach for `createServerForRuntime` only when the
 * runtime already exists (or is built later), and `createHostServer` when
 * callers bring their own agents.
 *
 * Serves `GET /health`, `GET /client-config`, static assets when `clientDir` is
 * set, and voice sessions on `WS /websocket`. Tools declared on the agent
 * execute IN THIS PROCESS on the credentials in `env` — the opposite
 * arrangement from `createHostServer`, where callers bring their own agent and
 * run their own tools.
 *
 * {@link AgentServer.listen} binds loopback by default; pass `"0.0.0.0"` to
 * expose it deliberately (sessions are open to anyone who can reach the port
 * unless `auth` or `AAI_SESSION_SECRET` is set — see `SessionAuthOptions`).
 * {@link AgentServer.close} shuts the runtime down too.
 *
 * @example
 * ```ts
 * import { agent } from "@alexkroman1/aai";
 * import { createAgentServer } from "@alexkroman1/aai-runtime";
 *
 * const server = createAgentServer({
 *   agent: agent({ name: "Support" }),
 *   env: { ASSEMBLYAI_API_KEY: process.env.ASSEMBLYAI_API_KEY ?? "" },
 * });
 * await server.listen(3000);
 * ```
 *
 * @public
 */
export function createAgentServer(options: AgentServerOptions): AgentServer {
  const {
    agent,
    env,
    providerEnv,
    clientDir,
    db,
    journal,
    publicUrl,
    credentials,
    page,
    telephony,
    uploadBroker,
    runCode,
    ...hooks
  } = options;
  const runtime = createRuntime({
    agent,
    env,
    ...omitUndefined({
      providerEnv,
      db,
      journal,
      publicUrl,
      runCode,
      credentials,
      logger: hooks.logger,
    }),
  });

  /**
   * The database this deployment owes tables to, or none — see
   * `agent-server-schemas.ts`, which owns both the decision and the applier.
   */
  const ownedDatabaseUrl = ownedSchemaUrl({ env, providerEnv });

  /**
   * Started at CONSTRUCTION, awaited by `listen()` — and the split is the whole
   * design.
   *
   * `listen()` is where it has to be AWAITED: the tables must exist before a
   * session or a delivery can reach a store, and the bind is the moment the
   * first one becomes possible. But `listen()` is also the one thing a
   * serverless host skips — it is handed `AgentServer.node` and binds the socket
   * itself — and `src/CLAUDE.md` records the rule that came out of the step
   * env doing exactly that: anything `listen()` does that is not the bind runs
   * in dev and silently not in production. So the WORK starts here, at the point
   * every route in goes through, and `listen()` only waits for it. A host that
   * binds `node` gets the DDL best-effort and concurrently, which is the same
   * posture the warn-rather-than-throw applier already takes.
   */
  const ownedSchemas = ownedDatabaseUrl
    ? ensureOwnedSchemas(ownedDatabaseUrl, hooks.logger ?? consoleLogger)
    : undefined;

  /**
   * What this door will actually mount, decided HERE rather than in
   * `createServerForRuntime`.
   *
   * `page` was already resolved here (the agent declares it); `telephony`'s
   * `?? !isStatic` lived one layer down, so this function could not say which
   * routes it was about to serve. The boot line below NAMES them, and a line
   * that re-derives a default is a line that can lie — so the value is resolved
   * once and FORWARDED, which makes the log and the mount one decision instead
   * of two that agree today.
   *
   * This is the one place the `listen()` comment's rule — forward, never
   * re-default — is broken on purpose, and what pays for it is
   * `agent-server.test.ts`, which probes every route the line names (and the
   * absence of every route it omits) over the wire. If `createServerForRuntime`'s default
   * moves, that spec fails rather than the log quietly becoming false.
   */
  const effectivePage = page ?? frontDoorOf(agent.mode);
  const isStatic = effectivePage === "static";
  const servesCarriers = enabledCarriers(telephony ?? agent.telephony);
  const servesWorkflows = Object.keys(agent.workflows ?? {}).length > 0;

  /**
   * Answer `HEAD /health` — see {@link HEALTH_HEAD_ROUTE}.
   *
   * Headers only. Node drops a HEAD response's body itself, so writing one
   * would be a second copy of `GET /health`'s payload that nothing on the wire
   * could ever disagree with.
   */
  function answerHealthHead(res: http.ServerResponse, url: string, method: string): boolean {
    if (!routeMatches(HEALTH_HEAD_ROUTE, url, method)) return false;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end();
    return true;
  }

  /**
   * The routes this server answers, as an operator would probe them.
   *
   * Undocumented until now, and recovered the hard way: the WebSocket paths
   * appear in no guide, so somebody containerizing an agent found `/websocket`
   * and `/phone` by grepping the minified client bundle. A boot line is where
   * that belongs — it is what an operator already reads, it cannot drift out of
   * date the way a guide can, and it states what THIS deployment mounts rather
   * than what the product can mount.
   *
   * `/session-events/:id` and `POST /workflow-queue` are deliberately absent:
   * both are mounted and both refuse everything unless something this door does
   * not decide is true (`AAI_SESSION_EVENTS_TOKEN` is set; a platform vouches
   * for the caller, which a self-hosted server has none of). Each 404s or 401s
   * naming its own reason, which is a better place to learn it than a line
   * advertising a surface the deployment does not have.
   */
  function servedRoutes(): { http: string[]; ws: string[] } {
    const httpRoutes = [
      `GET,HEAD ${SERVER_ROUTES.health.path}`,
      `GET ${SERVER_ROUTES.clientConfig.path}`,
      `GET ${SERVER_ROUTES.root.path}${clientDir === undefined ? "" : " (static assets)"}`,
    ];
    // Mounted unconditionally, but with no declared workflow every route under
    // it 404s naming the reason — so listing it would advertise a surface this
    // agent does not have.
    if (servesWorkflows) httpRoutes.push(`${SERVER_ROUTES.workflows.path}/*`);
    const wsRoutes: string[] = isStatic ? [] : [SERVER_ROUTES.session.path];
    // Named one carrier per line rather than `?carrier=<name>`, because the set
    // is now the agent's own declaration: a Twilio-only agent that prints
    // `<name>` advertises a Telnyx door it will refuse.
    for (const carrier of servesCarriers) {
      wsRoutes.push(`${SERVER_ROUTES.phone.path}?carrier=${carrier}`);
    }
    return { http: httpRoutes, ws: wsRoutes };
  }

  const server = createServerForRuntime({
    runtime,
    // The agent's env, MINUS the host-mode gate: `createServerForRuntime` reads the two
    // route tokens and `DATABASE_URL` out of it, and `agentServerEnv` carries
    // the argument for why the fourth key it reads may not arrive by this door.
    env: agentServerEnv(env),
    // Read off the agent rather than asked for again — see the module doc.
    // `page` joins them, and an explicit one still wins: the field is the more
    // specific statement, the same rule `telephony` follows in `createServerForRuntime`.
    name: agent.name,
    // Resolved above rather than left to the layer underneath — see
    // `servedRoutes`. `telephony` is no longer `omitUndefined`'d: it is a
    // resolved carrier LIST by the time it gets here, and the list passed is
    // exactly the one the boot line names.
    telephony: servesCarriers,
    // Carrier signatures are checked on this door — self-hosted, the server is
    // the only thing between a phone number and the agent. Signed against
    // `publicUrl`, the URL the carrier dialled behind a proxy. The guest does
    // not set this: the platform checks the webhook before brokering it.
    telephonySignatures: { publicUrl },
    ...omitUndefined({
      greeting: agent.greeting,
      page: effectivePage,
      clientDir,
      uploadBroker,
      // Each tool's `ui`, by name, for the same front door `name`/`greeting`
      // reach a page through.
      tools: toolUiMap(agent),
    }),
    // The hook bag, SPREAD — legal only because every field on
    // `SharedServerOptions` accepts `undefined`. Naming the three by hand
    // instead is how a fourth one added to that bag reaches the other front
    // door and silently not this one.
    ...hooks,
    // `POST /workflow-queue`, the platform's delivery door — mounted exactly as
    // `aai dev` and the guest harness mount it. It used to be the DevKit's
    // `flow`/`step` callbacks and the sentence "without the hook a run sits
    // `pending` forever" went with them: the replay engine executes a run in
    // this process, so what EXECUTES a self-hosted run is the dispatcher's own
    // timers and this door answers 401 to everything (see below).
    //
    // Composed with the caller's own hook rather than replacing it — a
    // self-hoster adding an HTTP surface of their own must not silently turn
    // workflows off. The workflow handler goes FIRST, and it claims exactly one
    // unnamespaced path: an embedder that wants `POST /workflow-queue` for
    // something else cannot have it, since with no `allowRemote` the handler
    // answers 401 rather than declining. Every other request returns false and
    // reaches the caller's hook.
    request: (req, res, url, method) =>
      // `HEAD /health` first, for the reason the route constant carries: the
      // dispatch underneath claims `GET /health` before any hook runs and lets
      // the other verb fall through to a 404, which is the verb a load balancer
      // sends by default.
      answerHealthHead(res, url, method) ||
      handleWorkflowRequest(
        req,
        res,
        url,
        method,
        // The DELIVERY hook, so this door serves the platform's queue message the
        // same way the guest harness does. No `allowRemote` beside it, which is
        // deliberate: a self-hosted server has no platform to be vouched for by,
        // so the door stays refused here and the engine's own in-process timers
        // are what deliver. What this buys is that the wiring is identical on both
        // doors, rather than one of them silently lacking a route.
        omitUndefined({ deliver: () => runtime.deliverWorkflow, logger: hooks.logger }),
      ) ||
      (hooks.request?.(req, res, url, method) ?? false),
  });

  /**
   * Publish what a STEP body reads with `stepEnv()`.
   *
   * All that is left of a sequence that used to configure the DevKit's world,
   * build a compiled surface out of two strings on the bundle, and start a
   * queue. The replay engine needs none of it: it executes a run in this process
   * off the agent's own `workflows` declaration, so there is no artifact to load
   * and no world to resolve — which is also why this no longer has to happen
   * before the port is bound.
   *
   * It publishes the AGENT env rather than `providerEnv`, so a step sees exactly
   * what `.env` declares and cannot come to depend on a shell-exported key that
   * will not exist after a deploy.
   *
   * GUARDED on the agent declaring workflows, and the guard is not frugality:
   * this writes a module-global, so publishing for every `createAgentServer`
   * would leak one test's env into the next (`unstubEnvs` only undoes
   * `vi.stubEnv`).
   */
  function publishWorkflowStepEnv(): void {
    if (!agent.workflows || Object.keys(agent.workflows).length === 0) return;
    publishStepEnv(env);
    // Beside the env and for its reason: `stepSayOnClient`'s default rate is the
    // agent's declaration, read by a step in the bundle's copy of the SDK.
    publishClientInboxDefaults(agent.clientInbox ?? {});
    // `stepPlaceCall`'s default `agentUrl` — `aai dev`'s tunnel when it has one.
    publishStepPublicUrl(publicUrl);
  }

  // Published at CONSTRUCTION, not from `listen()`. It used to sit just before
  // the bind, which was correct while `listen()` was the only way this server
  // could come to serve a request — and it is not: a host that takes
  // `AgentServer.node` and binds it itself never calls our `listen`, so a
  // deployed workflow's steps read `process.env` instead of the agent env, and
  // a key resolved in `aai dev` (which does bind through this door) is absent
  // once deployed. That is the develop-one-way/deploy-another failure this
  // guide keeps recording, and construction is the one point every route in.
  //
  // Nothing was waiting for the bind: the ordering this replaces belonged to
  // the DevKit world, which had to be configured before a request could
  // memoize an unconfigured one. The replay engine resolves no world.
  publishWorkflowStepEnv();

  return {
    // Spread carries `node` — the raw `http.Server` a serverless host exports —
    // along with `close`, both of which this door has nothing to add to.
    ...server,
    get port() {
      return server.port;
    },
    // The arguments are FORWARDED rather than re-defaulted, so this door and the
    // one underneath cannot disagree about what `listen()` with no port means —
    // `createServerForRuntime` owns that default (3000), and restating it here is the kind
    // of second copy that drifts.
    async listen(...args: Parameters<AgentServer["listen"]>) {
      // BEFORE the bind, so the first session cannot race the DDL — the
      // ordering `npm start` and `aai dev` already keep by applying it before
      // they build a server at all. On a healthy database this is already
      // settled by now (it was issued at construction) and costs nothing.
      await ownedSchemas;
      await server.listen(...args);
      // After the bind, so a server that could not take the port advertises
      // nothing.
      (hooks.logger ?? consoleLogger).info("Serving", servedRoutes());
    },
  };
}

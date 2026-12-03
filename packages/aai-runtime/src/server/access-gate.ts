// Copyright 2026 the AAI authors. MIT license.
/**
 * The access gate: who a request is, and which of this server's routes it may
 * reach — decided ONCE, at the outermost point, for HTTP and WebSocket alike.
 *
 * ## Why it exists
 *
 * `createServerForRuntime` authenticates nobody on HTTP, and its `/api`,
 * `/inbox` and `/websocket` routes take the caller's identity from a
 * `?client=` the CALLER writes. That is right for one device on a LAN and wrong
 * for anything with more than one user: a self-hosted app serving several
 * signed-in people had to wrap `AgentServer.node` in a SECOND `http.Server` that
 * re-parsed every URL, refused the ones that read differently to two parsers,
 * looked the user up from a cookie, overwrote `?client=`, let a few public
 * paths through, and caught its own errors — per request AND per upgrade, since
 * a WebSocket is the other half of the same tenancy. Every one of those is a
 * security invariant an app had to re-derive, and the two in the wild each
 * carried a slightly different copy.
 *
 * ## What it guarantees
 *
 * 1. **One parse, one URL.** The request target is parsed here and refused
 *    (400) unless it is already CANONICAL: origin-form, no encoded separator or
 *    dot (`%2f`, `%5c`, `%2e`, `%00`, a raw backslash), no empty segment, and a
 *    path the WHATWG parser leaves unchanged (no dot segments, nothing it would
 *    re-encode). The router behind the gate is then handed exactly the string
 *    the gate classified, so the check and the dispatch cannot read two paths
 *    out of one request. Upgrades get the same treatment.
 * 2. **The caller never names the client.** Behind a {@link ServerGate}, every
 *    `client` query parameter a request carries is deleted; an identified
 *    request gets exactly one, the identity's; a public one gets none.
 * 3. **The same decision for HTTP and WebSocket**, except that `handle` (app
 *    routes such as a sign-in page) is HTTP-only and an anonymous upgrade is
 *    always a 401.
 * 4. **A failure is one request's.** A throw or rejection from `identify`,
 *    `handle` or the dispatch behind the gate answers that request 500 (or
 *    drops that socket) and is logged; it never reaches the process.
 *
 * `expose` is the other half: a phone-only deployable lists `["phone"]` and
 * every other route answers 404 without the server behind it seeing the
 * request.
 *
 * @module access-gate
 */

import type http from "node:http";
import { STATUS_CODES } from "node:http";
import type { Duplex } from "node:stream";
import { requestPath } from "@alexkroman1/aai/internal";
import { errorMessage } from "@alexkroman1/aai/utils";
import type { Logger } from "../logger.ts";
import { safeReturnPath } from "./cookie-sign-in.ts";
import { routeMatches, SERVER_ROUTES, WORKFLOW_CALLBACK_ROUTES } from "./routes.ts";

/**
 * Who a request belongs to, as {@link ServerGate.identify} reports it.
 *
 * @input
 */
export type ServerGateIdentity = {
  /**
   * The client id this request acts as — written into `?client=` for `/api`,
   * `/inbox` and `/websocket`, replacing whatever the request carried. Must be
   * a non-empty string; anything else is treated as a failure of `identify`.
   */
  client: string;
};

/**
 * Per-user tenancy for a self-hosted server: who each request is, and what an
 * anonymous one gets. See `RuntimeServerOptions.gate`.
 *
 * @example
 * ```ts
 * import type { ServerGate } from "@alexkroman1/aai-runtime";
 *
 * // Your own session lookup — a signed cookie, a database row.
 * async function userIdFromCookie(cookie: string | undefined): Promise<string | undefined> {
 *   return cookie?.startsWith("sid=") ? cookie.slice(4) : undefined;
 * }
 *
 * export const gate: ServerGate = {
 *   identify: async (req) => {
 *     const id = await userIdFromCookie(req.headers.cookie);
 *     return id ? { client: id } : undefined;
 *   },
 *   public: ["/api/webhooks/*"],
 *   // Your sign-in routes: answer them and return true.
 *   handle: (_req, res, url) => {
 *     if (url.pathname !== "/login") return false;
 *     res.writeHead(200, { "content-type": "text/html" });
 *     res.end("<form>…</form>");
 *     return true;
 *   },
 *   anonymous: { redirect: "/login" },
 * };
 * ```
 *
 * @input
 */
export type ServerGate = {
  /**
   * Who sent this request: an identity, or `undefined` for nobody signed in.
   * May be async. Called for every request and upgrade that is not public and
   * not claimed by {@link ServerGate.handle}; a throw (or an identity without a
   * non-empty `client`) answers that request 500 rather than letting it
   * through.
   */
  identify(
    req: http.IncomingMessage,
  ): ServerGateIdentity | undefined | Promise<ServerGateIdentity | undefined>;
  /**
   * Paths reached without an identity, HTTP and WebSocket alike — a health
   * probe, a webhook that verifies its own signature. Each entry is an exact
   * path (`"/api/webhooks/stripe"`) or a prefix written `"/x/*"`, which matches
   * `/x` and everything under `/x/`. Any `client` query parameter is STRIPPED
   * from a public request, so a public route cannot be told whose it is.
   * `/health` is always public.
   *
   * Two families are public without being listed, because their callers are
   * third parties that carry no identity and prove themselves another way:
   * `webhook` (a workflow webhook URL's token IS its credential) and, when this
   * server checks carrier signatures (`TWILIO_AUTH_TOKEN` /
   * `TELNYX_PUBLIC_KEY` in the agent env), `phone`. Without a carrier secret,
   * `/phone` behind a gate needs an identity no carrier sends — the server
   * warns at boot; list it here, or configure the secret.
   */
  public?: readonly string[] | undefined;
  /**
   * The app's own HTTP routes, offered every canonical request before anything
   * else — a sign-in page, an OAuth callback, a sign-out. Return (or resolve)
   * `true` once you have answered; `false` passes the request on. Not called
   * for WebSocket upgrades, and not subject to `expose`. `req.url` is already
   * canonical, and `url` is its parse.
   */
  handle?(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): boolean | Promise<boolean>;
  /**
   * What a request with no identity gets. `401` (the default) answers every one
   * `401` with a JSON body. `{ redirect }` sends a page load — a `GET` or
   * `HEAD` whose `Accept` names `text/html` — a `302` to that location (a path
   * on this server, or an absolute `http(s)` URL), and answers everything else
   * `401`. A local redirect gains `next=<the requested path and query>`, so a
   * sign-in page such as `cookieSignIn`'s returns the user to where they were
   * headed; a page load OF the redirect path itself is answered `401` rather
   * than redirected to itself. An anonymous upgrade is always `401`.
   */
  anonymous?: { redirect: string } | 401 | undefined;
};

/**
 * A family of routes `createServerForRuntime` serves, as `expose` names it.
 *
 * - `page` — `/`, `/client-config`, the static client, and any other path no
 *   other family claims (an embedder `request` hook's own routes included).
 * - `session` — `WS /websocket`. `inbox` — `WS /inbox`. `api` — `/api/*`.
 * - `phone` — `POST|GET /phone` (the carrier webhook) and `WS /phone`.
 * - `workflows` — `/workflows/*` and `POST /workflow-queue`.
 * - `sessionEvents` — `/session-events/*`.
 * - `webhook` — `/.well-known/workflow/v1/webhook/*`.
 * - `upgrades` — a WebSocket upgrade to any other path (an embedder `upgrade`
 *   hook's own surface).
 *
 * `/health` belongs to no family: it is always exposed.
 *
 * @input
 */
export type ServerRouteFamily =
  | "page"
  | "session"
  | "inbox"
  | "api"
  | "phone"
  | "workflows"
  | "sessionEvents"
  | "webhook"
  | "upgrades";

/**
 * Which route families a server answers: `"all"`, or a list. See
 * `RuntimeServerOptions.expose`.
 *
 * @input
 */
export type ServerExposure = "all" | readonly ServerRouteFamily[];

/** Exactly the members of {@link ServerRouteFamily} — the `Record` makes the compiler check both ways. */
const FAMILY_KEYS: Record<ServerRouteFamily, true> = {
  page: true,
  session: true,
  inbox: true,
  api: true,
  phone: true,
  workflows: true,
  sessionEvents: true,
  webhook: true,
  upgrades: true,
};

/** Every family, in the order {@link ServerRouteFamily} documents them. @internal */
export const SERVER_ROUTE_FAMILIES: readonly ServerRouteFamily[] = Object.keys(
  FAMILY_KEYS,
) as ServerRouteFamily[];

/**
 * The families a GATED server exposes when `expose` is not given: every one
 * but the two that read records by id with no notion of a client.
 *
 * `/workflows/*` starts a run with whatever `clientId` its BODY names and reads
 * any run by id, and `/session-events/*` reads any session by id — the gate
 * can force `?client=` but cannot rewrite a body or know whose a record is. So
 * behind a gate they are off until listed by name (or `expose: "all"`), and
 * each still has its own bearer gate besides.
 *
 * @internal
 */
export const GATED_DEFAULT_EXPOSURE: readonly ServerRouteFamily[] = SERVER_ROUTE_FAMILIES.filter(
  (family) => family !== "workflows" && family !== "sessionEvents",
);

/** The query parameter the gate owns. @internal */
export const CLIENT_PARAM = "client";

/**
 * A path that hides a separator — or a dot, or a NUL — from one parser but not
 * another. Tested on the RAW path only: an encoded slash in a query value
 * (`?path=a%2Fb`) is ordinary data.
 */
const HIDDEN_SEPARATOR = /%2f|%5c|%2e|%00|\\/i;

/** A base nothing can resolve to; a parse that lands anywhere else is refused. */
const PARSE_BASE = "http://gate.invalid";

/**
 * The request target as ONE canonical URL, or `undefined` for a target the
 * gate will not forward. See guarantee 1 in the module doc.
 *
 * @internal
 */
export function canonicalRequestUrl(raw: string | undefined): URL | undefined {
  // Origin-form only: an absolute-form target (`http://h/x`) or `*` is a
  // proxy's or an OPTIONS's, and `//x` would parse as a HOST.
  if (raw === undefined || !raw.startsWith("/") || raw.startsWith("//")) return;
  // A fragment never belongs in a request target, and the parser would drop it
  // from the query the gate hands on while a raw reader would not.
  if (raw.includes("#")) return;
  const rawPath = requestPath(raw);
  if (HIDDEN_SEPARATOR.test(rawPath) || rawPath.includes("//")) return;
  let url: URL;
  try {
    url = new URL(raw, PARSE_BASE);
  } catch {
    return;
  }
  if (url.origin !== PARSE_BASE) return;
  // The parser rewrote it (a dot segment, a fragment, a character it encodes):
  // two readers could now disagree, so neither gets it.
  if (url.pathname !== rawPath) return;
  return url;
}

/** `pathname` + `search`, the form a router behind the gate is handed. */
function targetOf(url: URL): string {
  return `${url.pathname}${url.search}`;
}

/**
 * The request target as the caller SENT it: the canonical path (identical to
 * the raw one, by {@link canonicalRequestUrl}) plus the raw query, untouched.
 * A query the gate has no reason to change must reach the route byte for byte —
 * a webhook that signs its full URL (Twilio does) fails verification once
 * `URLSearchParams` re-serializes it (`%20` → `+`).
 */
function rawTargetOf(url: URL, raw: string): string {
  const q = raw.indexOf("?");
  return q === -1 ? url.pathname : `${url.pathname}${raw.slice(q)}`;
}

/**
 * Which family a canonical path belongs to.
 *
 * Classified with the SAME `routeMatches` predicates the dispatch uses, by
 * path alone (a method the route does not take is still that route's family),
 * so every handler's claim is a subset of its family and a request cannot
 * reach a handler through a family the server does not expose.
 *
 * @internal
 */
export function routeFamily(path: string, transport: "http" | "ws"): ServerRouteFamily | "health" {
  if (transport === "ws") {
    if (routeMatches(SERVER_ROUTES.session, path)) return "session";
    if (routeMatches(SERVER_ROUTES.phone, path)) return "phone";
    if (routeMatches(SERVER_ROUTES.inbox, path)) return "inbox";
    return "upgrades";
  }
  if (routeMatches(SERVER_ROUTES.health, path)) return "health";
  if (
    routeMatches(SERVER_ROUTES.workflows, path) ||
    routeMatches(WORKFLOW_CALLBACK_ROUTES.queue, path)
  ) {
    return "workflows";
  }
  if (routeMatches(WORKFLOW_CALLBACK_ROUTES.webhook, path)) return "webhook";
  if (routeMatches(SERVER_ROUTES.sessionEvents, path)) return "sessionEvents";
  if (routeMatches(SERVER_ROUTES.api, path)) return "api";
  if (routeMatches(SERVER_ROUTES.phoneWebhook, path)) return "phone";
  return "page";
}

/** One `public` entry, compiled. */
type PublicMatcher = (path: string) => boolean;

function compilePublic(entries: readonly string[]): PublicMatcher[] {
  return entries.map((entry) => {
    const prefix = entry.endsWith("/*") ? entry.slice(0, -2) : undefined;
    const path = prefix ?? entry;
    // A malformed entry fails the BOOT: an entry that can never match (or one
    // that matches more than it reads) is a silent hole either way.
    // `"/*"` would make the whole server public: refused rather than honoured.
    const wholeServer = path === "" || (path === "/" && prefix !== undefined);
    if (wholeServer || canonicalRequestUrl(path)?.pathname !== path) {
      throw new Error(`gate.public: ${JSON.stringify(entry)} is not a canonical path`);
    }
    if (prefix === undefined) return (p: string) => p === path;
    const under = `${prefix}/`;
    return (p: string) => p === prefix || p.startsWith(under);
  });
}

function checkRedirect(location: string): string {
  const local = safeReturnPath(location) !== undefined;
  let absolute = false;
  try {
    const parsed = new URL(location);
    absolute = parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    absolute = false;
  }
  if (!(local || absolute)) {
    throw new Error(
      `gate.anonymous.redirect: ${JSON.stringify(location)} is neither a path on this server nor an http(s) URL`,
    );
  }
  return location;
}

/** What the gate needs from the server it sits in front of. @internal */
export type AccessGateOptions = {
  gate?: ServerGate | undefined;
  expose?: ServerExposure | undefined;
  /**
   * Whether `/phone` verifies the carrier's signature on this server. Makes
   * the `phone` family public behind a gate — see {@link ServerGate.public}.
   */
  phoneVerified?: boolean | undefined;
  logger: Logger;
};

/**
 * The families a gate lets through with no identity, beyond `gate.public`:
 * each one's callers authenticate themselves. See {@link ServerGate.public}.
 */
function selfAuthenticating(phoneVerified: boolean): ReadonlySet<ServerRouteFamily> {
  return new Set<ServerRouteFamily>(phoneVerified ? ["webhook", "phone"] : ["webhook"]);
}

/**
 * `location` with `next` set to the anonymous request's own target, when the
 * location is a path on this server; an absolute URL is left as written.
 */
function redirectWithNext(location: string, target: string): string {
  if (!location.startsWith("/")) return location;
  const url = new URL(location, PARSE_BASE);
  url.searchParams.set("next", target);
  return `${url.pathname}${url.search}`;
}

/**
 * The compiled gate: one entry for each event the server raises. Each calls
 * `next` with `req.url` rewritten to the canonical target, or answers the
 * request itself; neither ever throws or rejects.
 *
 * @internal
 */
export type AccessGate = {
  request(req: http.IncomingMessage, res: http.ServerResponse, next: () => void): void;
  upgrade(req: http.IncomingMessage, socket: Duplex, next: () => void): void;
};

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
} as const;

function answer(res: http.ServerResponse, status: number, error: string): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, JSON_HEADERS);
  res.end(JSON.stringify({ error }));
}

function refuseUpgrade(socket: Duplex, status: number): void {
  if (socket.destroyed) return;
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? "Error"}\r\n` +
      "Connection: close\r\nContent-Length: 0\r\n\r\n",
  );
}

function wantsPage(req: http.IncomingMessage): boolean {
  const method = req.method ?? "GET";
  const accept = req.headers.accept;
  return (
    (method === "GET" || method === "HEAD") &&
    typeof accept === "string" &&
    accept.toLowerCase().includes("text/html")
  );
}

/** Behind a gate with no carrier check, `/phone` needs an identity no carrier sends: say so at boot. */
function warnUnverifiedPhone(isPublic: readonly PublicMatcher[], logger: Logger): void {
  if (isPublic.some((matches) => matches(SERVER_ROUTES.phone.path))) return;
  logger.warn(
    "Access gate: /phone is exposed but needs an identity no carrier sends — set " +
      "TWILIO_AUTH_TOKEN or TELNYX_PUBLIC_KEY so it verifies the carrier instead, " +
      'list "/phone" in gate.public, or leave "phone" out of expose',
  );
}

/**
 * `gate.anonymous` checked: `undefined` for a plain 401, else the redirect and,
 * when it is local, its path — a page load OF that path gets a 401, not a
 * redirect to itself.
 */
function compileAnonymous(
  gate: ServerGate | undefined,
): { redirect: string; path: string | undefined } | undefined {
  const anonymous = gate?.anonymous ?? 401;
  if (anonymous === 401) return;
  const redirect = checkRedirect(anonymous.redirect);
  return { redirect, path: redirect.startsWith("/") ? requestPath(redirect) : undefined };
}

/**
 * Compile `gate` and `expose` into an {@link AccessGate}, or `undefined` when
 * neither is set — the server then runs exactly as it did without one.
 * Throws on a malformed configuration, so a bad gate fails the boot rather
 * than a request.
 *
 * @internal
 */
export function createAccessGate(options: AccessGateOptions): AccessGate | undefined {
  const { gate, expose, logger, phoneVerified = false } = options;
  if (gate === undefined && expose === undefined) return;
  if (gate !== undefined && typeof gate.identify !== "function") {
    throw new Error("gate.identify must be a function");
  }
  const exposure = expose ?? (gate ? GATED_DEFAULT_EXPOSURE : "all");
  if (exposure !== "all") {
    for (const family of exposure) {
      if (!SERVER_ROUTE_FAMILIES.includes(family)) {
        throw new Error(`expose: unknown route family ${JSON.stringify(family)}`);
      }
    }
  }
  const exposed = (family: ServerRouteFamily | "health"): boolean =>
    family === "health" || exposure === "all" || exposure.includes(family);
  const isPublic = compilePublic(gate?.public ?? []);
  const selfAuth = selfAuthenticating(phoneVerified);
  const publicPath = (path: string, family: ServerRouteFamily | "health"): boolean =>
    family === "health" ||
    (family !== "page" && selfAuth.has(family)) ||
    isPublic.some((matches) => matches(path));
  if (gate && !phoneVerified && exposed("phone")) warnUnverifiedPhone(isPublic, logger);
  const anonymous = compileAnonymous(gate);

  /**
   * The identity for `req`, checked: `undefined` for anonymous, a throw for an
   * `identify` that answered something that is not an identity — an empty
   * client would put every such user in ONE tenant.
   */
  async function identify(g: ServerGate, req: http.IncomingMessage): Promise<string | undefined> {
    const identity = await g.identify(req);
    if (identity === undefined) return;
    const client = (identity as { client?: unknown } | null)?.client;
    if (typeof client !== "string" || client.length === 0) {
      throw new Error("gate.identify returned an identity without a non-empty `client`");
    }
    return client;
  }

  /**
   * Hand `req` on with the gate's say over `?client=`. The query is rewritten
   * only when the gate must change it — a client to remove or to set —
   * otherwise the caller's own query passes through unchanged as `target`
   * ({@link rawTargetOf}).
   */
  function forward(
    req: http.IncomingMessage,
    url: URL,
    target: string,
    client: string | undefined,
  ): void {
    if (gate && (client !== undefined || url.searchParams.has(CLIENT_PARAM))) {
      url.searchParams.delete(CLIENT_PARAM);
      if (client !== undefined) url.searchParams.set(CLIENT_PARAM, client);
      req.url = targetOf(url);
      return;
    }
    req.url = target;
  }

  /**
   * What both events share once the URL is canonical: exposure, then public,
   * then identity. Rewrites `req.url` and answers `"forward"`, or answers the
   * status to refuse with — each event refuses in its own wire format.
   */
  async function admit(
    req: http.IncomingMessage,
    url: URL,
    target: string,
    transport: "http" | "ws",
  ): Promise<"forward" | 401 | 404> {
    const family = routeFamily(url.pathname, transport);
    if (!exposed(family)) return 404;
    if (!gate || publicPath(url.pathname, family)) {
      forward(req, url, target, undefined);
      return "forward";
    }
    const client = await identify(gate, req);
    if (client === undefined) return 401;
    forward(req, url, target, client);
    return "forward";
  }

  async function decideRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    next: () => void,
  ): Promise<void> {
    const raw = req.url;
    const url = canonicalRequestUrl(raw);
    if (raw === undefined || !url) {
      answer(res, 400, "Bad request");
      return;
    }
    const target = rawTargetOf(url, raw);
    req.url = target;
    // App routes first, so a sign-in page answers whatever `expose` says —
    // and on a COPY, so nothing the handler does to it can steer the gate.
    if (gate?.handle && (await gate.handle(req, res, new URL(url.href)))) return;
    // Re-asserted: `handle` was handed the request and may have touched it.
    req.url = target;
    const verdict = await admit(req, url, target, "http");
    if (verdict === "forward") {
      next();
    } else if (verdict === 404) {
      answer(res, 404, "Not found");
    } else if (anonymous && wantsPage(req) && url.pathname !== anonymous.path) {
      const location = redirectWithNext(anonymous.redirect, targetOf(url));
      res.writeHead(302, { Location: location, "Cache-Control": "no-store" });
      res.end();
    } else {
      answer(res, 401, "Sign in required");
    }
  }

  async function decideUpgrade(
    req: http.IncomingMessage,
    socket: Duplex,
    next: () => void,
  ): Promise<void> {
    const raw = req.url;
    const url = canonicalRequestUrl(raw);
    if (raw === undefined || !url) {
      refuseUpgrade(socket, 400);
      return;
    }
    const target = rawTargetOf(url, raw);
    req.url = target;
    const verdict = await admit(req, url, target, "ws");
    if (verdict !== "forward") {
      refuseUpgrade(socket, verdict);
      return;
    }
    // The socket may have gone while `identify` ran; nothing to hand on then.
    if (!socket.destroyed) next();
  }

  return {
    request(req, res, next) {
      decideRequest(req, res, next).catch((err: unknown) => {
        logger.error("Access gate: request failed", {
          error: errorMessage(err),
          path: requestPath(req.url),
        });
        answer(res, 500, "Server error");
      });
    },
    upgrade(req, socket, next) {
      decideUpgrade(req, socket, next).catch((err: unknown) => {
        logger.error("Access gate: upgrade failed", {
          error: errorMessage(err),
          path: requestPath(req.url),
        });
        if (!socket.destroyed) refuseUpgrade(socket, 500);
      });
    },
  };
}

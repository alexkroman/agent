// Copyright 2026 the AAI authors. MIT license.
/**
 * A cookie sign-in kit for a self-hosted server: the routes and cookies every
 * app that puts an agent behind an OAuth login otherwise writes by hand.
 *
 * {@link cookieSignIn} serves `/login`, `/auth/start`, `/auth/callback`,
 * `/logout` (and, only when asked for, a loopback `/auth/dev`), and reads the
 * signed session cookie back as a user id. The OAuth provider itself stays the
 * caller's: a {@link SignInProvider} is two calls, `start` (build the consent
 * URL) and `finish` (exchange the code for a user).
 *
 * ## What it promises
 *
 * - **Both cookies are tickets** ({@link createSessionToken}), signed under keys
 *   DERIVED from `secret` per purpose — so a 30-day session cookie is never a
 *   valid session ticket for `WS /websocket` (or a flow cookie), even when the
 *   app uses one secret for both.
 * - **HttpOnly, SameSite=Lax, Path-scoped**, and `Secure` when the public URL is
 *   `https:`, the socket is TLS, or — only with `trustProxy` — the proxy says
 *   `X-Forwarded-Proto: https`.
 * - **PKCE S256 and a state** minted per sign-in, held in a 10-minute signed
 *   flow cookie scoped to the auth routes; the callback is refused without it,
 *   and (unless the provider declares it does not echo one) with a `state` that
 *   does not match it, compared in constant time.
 * - **No open redirect**: `?next=` is kept only when it is a same-origin path.
 * - **No reflected text**: the login page is told one of a few fixed messages,
 *   never what an IdP or a URL said.
 * - **`devLogin` is off unless configured**, and even then answers only a
 *   same-origin POST from a loopback peer that came through no proxy — so a page
 *   on another site cannot sign the developer's browser in.
 * - **Signing out takes a same-origin request**: a cross-site link or form to
 *   `/logout` gets a page with a button, and clears nothing until it is pressed.
 * - **The flow cookie fits a browser**: `next` past 512 characters is not kept,
 *   and a provider `carry` past 1024 (or a cookie that would still exceed 4 KB)
 *   refuses the sign-in with a 500 reported to `onError`, rather than sending a
 *   cookie the browser drops and failing every callback as "expired".
 *
 * @module cookie-sign-in
 */

import { createHash, createHmac, randomBytes } from "node:crypto";
import type http from "node:http";
import { constantTimeEquals, isBlankSecret } from "@alexkroman1/aai/host-internal";
import { isRecord, omitUndefined } from "@alexkroman1/aai/utils";
import escapeHtml from "escape-html";
import { forwardedProto } from "../_forwarded-proto.ts";
import { createSessionToken, verifySessionToken } from "./session-ticket.ts";

/** Shortest `secret` accepted — 32 characters, e.g. `openssl rand -hex 32`. */
const MIN_SECRET_LENGTH = 32;
/** How long a started sign-in may take before its flow cookie expires. */
const FLOW_TTL_SECONDS = 600;
/** Longest user id a session cookie carries. */
const MAX_USER_LENGTH = 256;
/** Longest `?next=` kept — short enough that the flow cookie stays under a browser's 4 KB. */
const MAX_NEXT_LENGTH = 512;
/** Longest provider `carry` the flow cookie holds. */
const MAX_CARRY_LENGTH = 1024;
/** A browser stores a cookie of at most this many bytes (name, value and attributes). */
const MAX_COOKIE_BYTES = 4096;
const DEFAULT_COOKIE_NAME = "aai_session";
const DEFAULT_TTL_DAYS = 30;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * What a provider's `start` is handed besides the redirect URI.
 *
 * @sealed
 * @public
 */
export type SignInStartContext = {
  /** Send this as the authorization request's `state`. */
  state: string;
  /** Send this as `code_challenge`, with `code_challenge_method=S256`. */
  codeChallenge: string;
  /** Always `"S256"`. */
  codeChallengeMethod: "S256";
};

/** What a provider's `start` returns: the consent URL, and optionally state of its own. @public */
export type SignInStartResult =
  | string
  | {
      /** The provider's authorization URL to send the browser to. */
      url: string;
      /**
       * Opaque state the provider needs back at `finish` (e.g. a library's own
       * PKCE verifier). Carried in the signed flow cookie, so keep it small: past
       * 1024 characters the sign-in is refused (500, reported to `onError`).
       */
      carry?: string | undefined;
    };

/**
 * What a provider's `finish` is handed besides the code.
 *
 * @sealed
 * @public
 */
export type SignInFinishContext = {
  /** The PKCE verifier whose challenge `start` was given. */
  codeVerifier: string;
  /** The same redirect URI `start` was given — token endpoints require it. */
  redirectTo: string;
  /** Whatever `start` returned as `carry`, if anything. */
  carry: string | undefined;
};

/**
 * Who `finish` signed in. Built by the provider and read by the kit.
 *
 * @input
 * @public
 */
export type SignInResult = {
  /** The id the session cookie names — what {@link CookieSignIn.user} returns. */
  user: string;
  /** Anything else the provider learned (an email), handed to `onSignIn` only. */
  profile?: Record<string, unknown> | undefined;
};

/**
 * Your OAuth / OIDC provider, as two calls. Implemented by the caller.
 *
 * @input
 * @public
 */
export type SignInProvider = {
  /** Build the URL that starts the provider's flow. */
  start(
    redirectTo: string,
    context: SignInStartContext,
  ): SignInStartResult | Promise<SignInStartResult>;
  /** Exchange the callback's `code` for the signed-in user. Throw to refuse. */
  finish(code: string, context: SignInFinishContext): Promise<SignInResult>;
  /**
   * `false` when the provider does not return the `state` it was given on the
   * callback URL (a hosted auth service that runs its own state). The flow
   * cookie and PKCE still bind the callback to the browser that started it.
   * Defaults to `true`: a callback without the matching `state` is refused.
   */
  echoesState?: boolean | undefined;
};

/**
 * What a custom login page is told besides the error.
 *
 * @sealed
 * @public
 */
export type LoginPageContext = {
  /** Link or redirect here to begin the provider's sign-in (carries `next`). */
  startUrl: string;
  /** POST here for the dev sign-in; absent unless `devLogin` is configured. */
  devLoginUrl?: string | undefined;
};

/**
 * What {@link cookieSignIn} takes.
 *
 * @input
 * @public
 */
export type CookieSignInOptions = {
  /** Signs every cookie; at least 32 characters. Rotating it signs everyone out. */
  secret: string;
  /** The OAuth provider. Optional only when `devLogin` is the sole way in. */
  provider?: SignInProvider | undefined;
  /** Session lifetime in days. Default 30. */
  ttlDays?: number | undefined;
  /** The session cookie's name (the flow cookie is `<name>_flow`). Default `aai_session`. */
  cookieName?: string | undefined;
  /**
   * Runs after the provider signs a user in, before the cookie is set. A throw
   * REFUSES the sign-in (an allowlist fails closed); wrap a best-effort side
   * effect in your own `try`.
   */
  onSignIn?:
    | ((
        user: string,
        profile: Readonly<Record<string, unknown>> | undefined,
      ) => void | Promise<void>)
    | undefined;
  /**
   * Runs when `/logout` signs a user out — only a sign-out this server honours
   * (same-origin), never the confirm page a cross-site request gets. Not
   * awaited: the cookie is cleared regardless, and a throw or rejection goes
   * to `onError`. Where an app ends what the sign-in started (revoking a
   * grant its `onSignIn` minted).
   */
  onSignOut?: ((user: string) => void | Promise<void>) | undefined;
  /**
   * A fixed local user signed in without the provider, by a POST to
   * `/auth/dev` from a loopback peer. Off unless set.
   */
  devLogin?: { user: string } | false | undefined;
  /** The login page's HTML. `error` is one of a few fixed messages. */
  loginPage?: ((error: string | undefined, context: LoginPageContext) => string) | undefined;
  /** Prefix for every route and the cookies' `Path`, e.g. `"/app"`. Default `""`. */
  basePath?: string | undefined;
  /**
   * The URL browsers reach this server at, e.g. `"https://agent.example.com"`.
   * Builds the redirect URI and decides `Secure`. Without it the request's
   * `Host` is used.
   */
  publicUrl?: string | undefined;
  /** Honour `X-Forwarded-Proto` from a TLS-terminating proxy. Default `false`. */
  trustProxy?: boolean | undefined;
  /** Where a signed-in browser lands when no `next` was given. Default `<basePath>/`. */
  afterSignIn?: string | undefined;
  /** Told why a sign-in failed (the browser only sees a fixed message). */
  onError?: ((error: unknown) => void) | undefined;
};

/**
 * The sign-in kit for one server. Both members are plain functions (no
 * `this`), so they plug into a request gate as `identify` / `handle`.
 *
 * @sealed
 * @public
 */
export type CookieSignIn = {
  /** The signed-in user of a request, from a valid unexpired session cookie. */
  user(req: http.IncomingMessage): string | undefined;
  /**
   * Answer the sign-in routes. Resolves `true` when it wrote the response,
   * `false` for any other path.
   */
  handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean>;
  /** The login page's path, for redirecting a signed-out request. */
  readonly loginPath: string;
};

/** The fixed messages the login page may show. */
const ERRORS = {
  expired: "Sign-in expired, try again.",
  denied: "Sign-in was cancelled or refused.",
  failed: "Sign-in failed, try again.",
  unconfigured: "Sign-in is not configured.",
} as const;
type ErrorCode = keyof typeof ERRORS;

function deriveKey(secret: string, purpose: string): string {
  return createHmac("sha256", secret).update(`aai.cookie-sign-in.${purpose}.v1`).digest("hex");
}

function base64url(bytes: Buffer): string {
  return bytes.toString("base64url");
}

/** `S256` of a PKCE verifier. */
export function pkceChallenge(verifier: string): string {
  return base64url(createHash("sha256").update(verifier).digest());
}

/**
 * Every value of cookie `name`, in header order. A malformed escape is skipped,
 * never thrown. A browser sends one name several times when a sibling domain or
 * a narrower `Path` set its own, so a reader that verifies must try them all.
 */
export function readCookies(header: string | undefined, name: string): string[] {
  const values: string[] = [];
  for (const part of (header ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0 || part.slice(0, eq).trim() !== name) continue;
    try {
      values.push(decodeURIComponent(part.slice(eq + 1).trim()));
    } catch {
      // Not a cookie this kit set; a later one of the same name may be.
    }
  }
  return values;
}

/** The first value of cookie `name`, or `undefined` — see {@link readCookies}. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  return readCookies(header, name)[0];
}

/**
 * Is this request from a page on this server's own origin? `Sec-Fetch-Site`
 * when the browser sends it, else an `Origin` whose host is the request's
 * `Host`. A request with neither (an old browser, `curl`) is not.
 */
function isSameOrigin(req: http.IncomingMessage): boolean {
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined) return site === "same-origin";
  const origin = req.headers.origin;
  if (origin === undefined || origin === "null") return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** A backslash (browsers read `/\` as `//`) or a C0/DEL control character. */
function hasBackslashOrControl(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0x5c || code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * `next` as a same-origin path, or `undefined` — the open-redirect check.
 * Refuses absolute and protocol-relative URLs, backslashes (browsers read `/\`
 * as `//`) and control characters.
 */
export function safeReturnPath(next: string | null | undefined): string | undefined {
  if (!next || next.length > MAX_NEXT_LENGTH) return undefined;
  if (!next.startsWith("/") || next.startsWith("//")) return undefined;
  if (hasBackslashOrControl(next)) return undefined;
  try {
    const base = "http://same-origin.invalid";
    const url = new URL(next, base);
    if (url.origin !== base) return undefined;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return undefined;
  }
}

function normalizeBasePath(basePath: string | undefined): string {
  const trimmed = (basePath ?? "").replace(/\/+$/, "");
  if (trimmed !== "" && (!trimmed.startsWith("/") || safeReturnPath(trimmed) !== trimmed)) {
    throw new TypeError(`cookieSignIn: basePath must be a path like "/app", got ${basePath}`);
  }
  return trimmed;
}

/** Sent on top-level navigations (the OAuth return), withheld on cross-site subrequests. */
const SAME_SITE = "Lax";

type CookieAttrs = { maxAge: number; secure: boolean; path: string };

function serializeCookie(name: string, value: string, attrs: CookieAttrs): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${attrs.path}`,
    "HttpOnly",
    `SameSite=${SAME_SITE}`,
    `Max-Age=${attrs.maxAge}`,
    ...(attrs.secure ? ["Secure"] : []),
  ].join("; ");
}

function defaultLoginPage(error: string | undefined, page: LoginPageContext): string {
  const dev =
    page.devLoginUrl === undefined
      ? ""
      : `<form method="post" action="${escapeHtml(page.devLoginUrl)}"><button type="submit">Local dev sign-in</button></form>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in</title></head>
<body><main>
<h1>Sign in</h1>
${error === undefined ? "" : `<p role="alert">${escapeHtml(error)}</p>`}
<p><a href="${escapeHtml(page.startUrl)}">Sign in</a></p>
${dev}
</main></body></html>`;
}

/** The page a cross-site `GET /logout` gets: a button that signs out, and nothing cleared yet. */
function confirmLogoutPage(logoutPath: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign out</title></head>
<body><main><form method="post" action="${escapeHtml(logoutPath)}"><button type="submit">Sign out</button></form></main></body></html>`;
}

/** The page `/logout` answers with: clear what the browser stored for the user leaving. */
function logoutPage(loginPath: string): string {
  const clearStorage = ["sessionStorage", "localStorage"].map((store) => `${store}.clear()`);
  return (
    `<!doctype html><script>try{${clearStorage.join(";")}}catch(e){}` +
    `location.replace(${JSON.stringify(loginPath)})</script>`
  );
}

type FlowClaims = { state: string; verifier: string; next?: string; carry?: string };

function readFlowClaims(claims: Record<string, unknown> | undefined): FlowClaims | undefined {
  if (!isRecord(claims)) return undefined;
  const { state, verifier, next, carry } = claims;
  if (typeof state !== "string" || typeof verifier !== "string") return undefined;
  if (next !== undefined && typeof next !== "string") return undefined;
  if (carry !== undefined && typeof carry !== "string") return undefined;
  return { state, verifier, ...omitUndefined({ next, carry }) };
}

function validUser(user: unknown): user is string {
  return typeof user === "string" && user !== "" && user.length <= MAX_USER_LENGTH;
}

/** The construction-time checks: throw on anything that would sign in wrongly. */
function checkOptions(options: CookieSignInOptions): {
  devUser: string | undefined;
  ttlDays: number;
  cookieName: string;
} {
  if (isBlankSecret(options.secret) || options.secret.length < MIN_SECRET_LENGTH) {
    throw new TypeError(
      `cookieSignIn: secret must be at least ${MIN_SECRET_LENGTH} characters (openssl rand -hex 32)`,
    );
  }
  const devUser = options.devLogin ? options.devLogin.user : undefined;
  if (devUser !== undefined && !validUser(devUser)) {
    throw new TypeError("cookieSignIn: devLogin.user must be a non-empty id");
  }
  if (options.provider === undefined && devUser === undefined) {
    throw new TypeError("cookieSignIn: pass a `provider` (or `devLogin` for local use only)");
  }
  const ttlDays = options.ttlDays ?? DEFAULT_TTL_DAYS;
  if (!(Number.isFinite(ttlDays) && ttlDays > 0)) {
    throw new TypeError("cookieSignIn: ttlDays must be a positive number");
  }
  const cookieName = options.cookieName ?? DEFAULT_COOKIE_NAME;
  if (!/^[A-Za-z0-9_-]+$/.test(cookieName)) {
    throw new TypeError("cookieSignIn: cookieName may hold only letters, digits, _ and -");
  }
  return { devUser, ttlDays, cookieName };
}

/**
 * Build the cookie sign-in kit: `/login`, `/auth/start`, `/auth/callback`,
 * `/logout` under `basePath`, and `user(req)` for every other request.
 *
 * ```ts
 * import http from "node:http";
 * import { cookieSignIn } from "@alexkroman1/aai-runtime/auth";
 *
 * const auth = cookieSignIn({
 *   secret: process.env.SESSION_SECRET ?? "",
 *   publicUrl: process.env.PUBLIC_URL,
 *   provider: {
 *     start: (redirectTo, { state, codeChallenge }) =>
 *       `https://idp.example.com/authorize?${new URLSearchParams({
 *         client_id: "my-app", response_type: "code", redirect_uri: redirectTo,
 *         state, code_challenge: codeChallenge, code_challenge_method: "S256",
 *       })}`,
 *     finish: async (code, { codeVerifier, redirectTo }) => {
 *       // POST the code, verifier and redirect URI to the token endpoint.
 *       return { user: "user-id-from-the-id-token" };
 *     },
 *   },
 * });
 *
 * http.createServer(async (req, res) => {
 *   const url = new URL(req.url ?? "/", "http://localhost");
 *   if (await auth.handle(req, res, url)) return;
 *   if (auth.user(req) === undefined) {
 *     res.writeHead(302, { location: auth.loginPath }).end();
 *     return;
 *   }
 *   // …serve the signed-in user.
 * });
 * ```
 *
 * Throws at construction on a short `secret`, a bad `basePath`, a blank
 * `devLogin.user`, or neither `provider` nor `devLogin`.
 *
 * @public
 */
export function cookieSignIn(options: CookieSignInOptions): CookieSignIn {
  const { devUser, ttlDays, cookieName } = checkOptions(options);
  const provider = options.provider;
  const flowCookie = `${cookieName}_flow`;
  const base = normalizeBasePath(options.basePath);
  const sessionTtl = Math.round(ttlDays * 86_400);
  const sessionKey = deriveKey(options.secret, "session");
  const flowKey = deriveKey(options.secret, "flow");
  const publicUrl = options.publicUrl?.replace(/\/+$/, "");
  const paths = {
    login: `${base}/login`,
    start: `${base}/auth/start`,
    callback: `${base}/auth/callback`,
    dev: `${base}/auth/dev`,
    logout: `${base}/logout`,
  };
  const cookiePath = base === "" ? "/" : base;
  const flowPath = `${base}/auth`;
  const home = safeReturnPath(options.afterSignIn) ?? `${base}/`;
  const renderLogin = options.loginPage ?? defaultLoginPage;

  function isSecure(req: http.IncomingMessage): boolean {
    if (publicUrl !== undefined) return publicUrl.startsWith("https:");
    if ((req.socket as { encrypted?: boolean } | undefined)?.encrypted === true) return true;
    return options.trustProxy === true && forwardedProto(req) === "https";
  }

  function origin(req: http.IncomingMessage): string {
    return publicUrl ?? `${isSecure(req) ? "https" : "http"}://${req.headers.host ?? "localhost"}`;
  }

  function send(
    res: http.ServerResponse,
    status: number,
    headers: Record<string, string | string[]>,
    body?: string,
  ): true {
    res.writeHead(status, { "cache-control": "no-store", ...headers });
    res.end(body);
    return true;
  }

  /** Back to the login page with an error code, keeping `next` so a retry returns there. */
  function toLogin(
    res: http.ServerResponse,
    error: ErrorCode,
    cookies: string[] = [],
    next?: string,
  ): true {
    const query = new URLSearchParams({ error, ...omitUndefined({ next }) });
    return send(res, 302, { location: `${paths.login}?${query}`, "set-cookie": cookies });
  }

  const clearFlow = (secure: boolean) =>
    serializeCookie(flowCookie, "", { maxAge: 0, secure, path: flowPath });

  function sessionCookie(user: string, secure: boolean): string {
    const token = createSessionToken({ secret: sessionKey, sub: user, ttlSeconds: sessionTtl });
    return serializeCookie(cookieName, token, { maxAge: sessionTtl, secure, path: cookiePath });
  }

  function reportError(err: unknown): void {
    try {
      options.onError?.(err);
    } catch {
      // A reporter's own failure must not change the response.
    }
  }

  function serveLogin(res: http.ServerResponse, url: URL): true {
    const code = url.searchParams.get("error");
    const error = code !== null && code in ERRORS ? ERRORS[code as ErrorCode] : undefined;
    const next = safeReturnPath(url.searchParams.get("next"));
    const startUrl =
      next === undefined ? paths.start : `${paths.start}?${new URLSearchParams({ next })}`;
    const html = renderLogin(error, {
      startUrl,
      ...omitUndefined({ devLoginUrl: devUser === undefined ? undefined : paths.dev }),
    });
    return send(
      res,
      200,
      {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": "frame-ancestors 'none'",
      },
      html,
    );
  }

  async function serveStart(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    if (provider === undefined) return toLogin(res, "unconfigured");
    const secure = isSecure(req);
    const state = base64url(randomBytes(16));
    const verifier = base64url(randomBytes(32));
    const redirectTo = `${origin(req)}${paths.callback}`;
    let started: SignInStartResult;
    try {
      started = await provider.start(redirectTo, {
        state,
        codeChallenge: pkceChallenge(verifier),
        codeChallengeMethod: "S256",
      });
    } catch (err) {
      reportError(err);
      return toLogin(res, "failed");
    }
    const { url: to, carry } = typeof started === "string" ? { url: started } : started;
    if (carry !== undefined && carry.length > MAX_CARRY_LENGTH) {
      return refuseOversized(res, `provider carry is ${carry.length} characters`);
    }
    const next = safeReturnPath(url.searchParams.get("next"));
    // `next` and `carry` are capped so the cookie fits; the check is the backstop.
    const cookie = flowCookieFor({ state, verifier, ...omitUndefined({ next, carry }) }, secure);
    if (cookie === undefined) return refuseOversized(res, "flow cookie exceeds 4 KB");
    return send(res, 302, { location: to, "set-cookie": [cookie] });
  }

  /** The serialized flow cookie, or `undefined` when a browser would not store it. */
  function flowCookieFor(claims: FlowClaims, secure: boolean): string | undefined {
    const flow = createSessionToken({
      secret: flowKey,
      sub: "sign-in",
      ttlSeconds: FLOW_TTL_SECONDS,
      claims,
    });
    const cookie = serializeCookie(flowCookie, flow, {
      maxAge: FLOW_TTL_SECONDS,
      secure,
      path: flowPath,
    });
    // Under 4 KB whole, the ticket is also under its own 4096-character cap.
    return Buffer.byteLength(cookie) <= MAX_COOKIE_BYTES ? cookie : undefined;
  }

  function refuseOversized(res: http.ServerResponse, why: string): true {
    reportError(new RangeError(`cookieSignIn: sign-in refused, ${why}`));
    return send(res, 500, { "content-type": "text/plain" }, "sign-in state too large");
  }

  /** The first flow cookie that verifies, or `undefined`. */
  function readFlow(req: http.IncomingMessage): FlowClaims | undefined {
    for (const raw of readCookies(req.headers.cookie, flowCookie)) {
      const flow = readFlowClaims(verifySessionToken(raw, { secret: flowKey })?.claims);
      if (flow !== undefined) return flow;
    }
    return undefined;
  }

  /** The flow a callback completes and its code, or why it is refused. */
  function admitCallback(
    flow: FlowClaims | undefined,
    url: URL,
  ): { flow: FlowClaims; code: string; provider: SignInProvider } | ErrorCode {
    if (provider === undefined) return "unconfigured";
    if (flow === undefined) return "expired";
    if (url.searchParams.has("error")) return "denied";
    const code = url.searchParams.get("code");
    if (!code) return "expired";
    const stateOk =
      provider.echoesState === false ||
      constantTimeEquals(url.searchParams.get("state") ?? "", flow.state);
    return stateOk ? { flow, code, provider } : "expired";
  }

  async function finishSignIn(
    req: http.IncomingMessage,
    admitted: { flow: FlowClaims; code: string; provider: SignInProvider },
  ): Promise<SignInResult | undefined> {
    const { flow, code } = admitted;
    try {
      const result = await admitted.provider.finish(code, {
        codeVerifier: flow.verifier,
        redirectTo: `${origin(req)}${paths.callback}`,
        carry: flow.carry,
      });
      if (!validUser(result?.user)) throw new TypeError("provider.finish returned no user id");
      await options.onSignIn?.(result.user, result.profile);
      return result;
    } catch (err) {
      reportError(err);
      return undefined;
    }
  }

  async function serveCallback(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    const secure = isSecure(req);
    const cleared = [clearFlow(secure)];
    const flow = readFlow(req);
    // A failed sign-in keeps the page the user was headed for, so a retry lands there.
    const next = flow?.next;
    const admitted = admitCallback(flow, url);
    if (typeof admitted === "string") return toLogin(res, admitted, cleared, next);
    const result = await finishSignIn(req, admitted);
    if (result === undefined) return toLogin(res, "failed", cleared, next);
    return send(res, 302, {
      location: admitted.flow.next ?? home,
      "set-cookie": [...cleared, sessionCookie(result.user, secure)],
    });
  }

  function serveDev(req: http.IncomingMessage, res: http.ServerResponse, user: string): true {
    const peer = req.socket?.remoteAddress;
    const proxied =
      req.headers["x-forwarded-for"] !== undefined || req.headers.forwarded !== undefined;
    if (peer === undefined || !LOOPBACK.has(peer) || proxied) {
      return send(res, 403, { "content-type": "text/plain" }, "dev sign-in is loopback-only");
    }
    // Loopback is not enough: any site the developer visits can post here.
    if (!isSameOrigin(req)) {
      return send(res, 403, { "content-type": "text/plain" }, "dev sign-in is same-origin only");
    }
    return send(res, 303, {
      location: home,
      "set-cookie": [sessionCookie(user, isSecure(req))],
    });
  }

  function serveLogout(req: http.IncomingMessage, res: http.ServerResponse): true {
    // A sign-out another site can trigger is logout CSRF. A POST must come from
    // this origin; a GET is honoured from this origin or a typed URL
    // (`Sec-Fetch-Site: none`), and any other gets a button to press instead.
    const site = req.headers["sec-fetch-site"];
    const allowed =
      req.method === "POST" ? isSameOrigin(req) : site === "same-origin" || site === "none";
    if (!allowed) {
      return send(
        res,
        200,
        {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": "frame-ancestors 'none'",
        },
        confirmLogoutPage(paths.logout),
      );
    }
    const secure = isSecure(req);
    // Only a sign-out this server honours reaches the hook — never the confirm
    // page above, so another site cannot end a user's connections by linking
    // here. Not awaited: leaving must not wait on the app's network calls.
    const leaving = kit.user(req);
    if (leaving !== undefined && options.onSignOut) {
      const onSignOut = options.onSignOut;
      void Promise.resolve()
        .then(() => onSignOut(leaving))
        .catch((err: unknown) => options.onError?.(err));
    }
    return send(
      res,
      200,
      {
        "content-type": "text/html; charset=utf-8",
        // Belt and braces with the page's script; honoured on secure origins only.
        "clear-site-data": '"storage"',
        "set-cookie": [
          serializeCookie(cookieName, "", { maxAge: 0, secure, path: cookiePath }),
          clearFlow(secure),
        ],
      },
      logoutPage(paths.login),
    );
  }

  function methodNotAllowed(res: http.ServerResponse, allow: string): true {
    return send(res, 405, { allow, "content-type": "text/plain" }, "method not allowed");
  }

  type Route = {
    methods: readonly string[];
    serve(
      req: http.IncomingMessage,
      res: http.ServerResponse,
      url: URL,
    ): boolean | Promise<boolean>;
  };
  const READ = ["GET", "HEAD"] as const;
  const routes = new Map<string, Route>([
    [paths.login, { methods: READ, serve: (_req, res, url) => serveLogin(res, url) }],
    [paths.start, { methods: READ, serve: serveStart }],
    [paths.callback, { methods: READ, serve: serveCallback }],
    [paths.logout, { methods: [...READ, "POST"], serve: (req, res) => serveLogout(req, res) }],
  ]);
  // Not a route at all unless configured: `/auth/dev` falls through to the app.
  if (devUser !== undefined) {
    const user = devUser;
    routes.set(paths.dev, { methods: ["POST"], serve: (req, res) => serveDev(req, res, user) });
  }

  const kit = {
    loginPath: paths.login,
    user(req: http.IncomingMessage): string | undefined {
      // Every same-named cookie, not the first: a forged one ahead of the real
      // one (a sibling domain's, a narrower Path's) must not sign the user out.
      for (const raw of readCookies(req.headers.cookie, cookieName)) {
        const sub = verifySessionToken(raw, { secret: sessionKey })?.sub;
        if (sub !== undefined) return sub;
      }
      return undefined;
    },
    async handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<boolean> {
      const route = routes.get(url.pathname);
      if (route === undefined) return false;
      const method = req.method ?? "GET";
      if (!route.methods.includes(method)) return methodNotAllowed(res, route.methods.join(", "));
      return route.serve(req, res, url);
    },
  } satisfies CookieSignIn;
  return Object.freeze(kit);
}

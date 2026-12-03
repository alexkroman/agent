// Copyright 2026 the AAI authors. MIT license.
import type http from "node:http";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  type CookieSignInOptions,
  cookieSignIn,
  pkceChallenge,
  readCookie,
  readCookies,
  type SignInProvider,
  safeReturnPath,
} from "./cookie-sign-in.ts";
import { createSessionToken, verifySessionToken } from "./session-ticket.ts";

const SECRET = "0123456789abcdef0123456789abcdef-cookie-test";
/** What a browser sends on a request from this server's own page. */
const SAME_ORIGIN = { "sec-fetch-site": "same-origin" };

type Recorded = { status: number; headers: Record<string, string | string[]>; body: string };

/** A real `IncomingMessage` with the members the kit reads. */
function request(
  path: string,
  opts: {
    method?: string;
    cookie?: string;
    headers?: Record<string, string>;
    remoteAddress?: string;
  } = {},
) {
  const socket = new Socket();
  Object.defineProperty(socket, "remoteAddress", { value: opts.remoteAddress ?? "203.0.113.9" });
  const req = new IncomingMessage(socket);
  req.method = opts.method ?? "GET";
  req.url = path;
  req.headers = { host: "agent.test", ...opts.headers };
  if (opts.cookie !== undefined) req.headers.cookie = opts.cookie;
  return req;
}

/** The two `ServerResponse` members the kit writes, recorded. */
function response() {
  const out: Recorded = { status: 0, headers: {}, body: "" };
  // `Object.create(null)` is an `any`, so the two members below stand in for a
  // whole `ServerResponse` without a double cast.
  const res: http.ServerResponse = Object.assign(Object.create(null), {
    writeHead(status: number, headers: Record<string, string | string[]>) {
      out.status = status;
      out.headers = headers;
      return res;
    },
    end(body?: string) {
      out.body = body ?? "";
      return res;
    },
  });
  return { res, out };
}

async function call(
  kit: ReturnType<typeof cookieSignIn>,
  path: string,
  opts: Parameters<typeof request>[1] = {},
) {
  const { res, out } = response();
  const handled = await kit.handle(request(path, opts), res, new URL(path, "http://agent.test"));
  return { handled, ...out };
}

function setCookies(r: Recorded): string[] {
  const v = r.headers["set-cookie"];
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

/** `name=value` pairs a browser would send back from a response's `set-cookie`. */
function jar(r: Recorded): string {
  return setCookies(r)
    .map((c) => c.split(";")[0] ?? "")
    .filter((pair) => !pair.endsWith("="))
    .join("; ");
}

/** A provider that plays the IdP: records what `start` sent, checks PKCE at `finish`. */
function fakeProvider(overrides: Partial<SignInProvider> = {}) {
  const seen: { state?: string; challenge?: string; method?: string; redirectTo?: string } = {};
  const provider: SignInProvider = {
    start(redirectTo, { state, codeChallenge, codeChallengeMethod }) {
      Object.assign(seen, {
        state,
        challenge: codeChallenge,
        method: codeChallengeMethod,
        redirectTo,
      });
      return `https://idp.test/authorize?state=${state}`;
    },
    async finish(code, { codeVerifier, redirectTo }) {
      if (pkceChallenge(codeVerifier) !== seen.challenge) throw new Error("PKCE mismatch");
      if (redirectTo !== seen.redirectTo) throw new Error("redirect_uri mismatch");
      return { user: `user-for-${code}`, profile: { email: "a@b.test" } };
    },
    ...overrides,
  };
  return { provider, seen };
}

function kitWith(overrides: Partial<CookieSignInOptions> = {}) {
  const { provider, seen } = fakeProvider();
  return { kit: cookieSignIn({ secret: SECRET, provider, ...overrides }), seen };
}

/** Run /auth/start, returning the flow cookie and the state the IdP saw. */
async function start(
  kit: ReturnType<typeof cookieSignIn>,
  seen: { state?: string },
  q = "",
  base = "",
) {
  const r = await call(kit, `${base}/auth/start${q}`);
  if (r.status !== 302) throw new Error(`/auth/start answered ${r.status}`);
  return { cookie: jar(r), state: seen.state ?? "", response: r };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("construction", () => {
  test("a short secret, or no way to sign in, is refused", () => {
    expect(() => cookieSignIn({ secret: "short", provider: fakeProvider().provider })).toThrow(
      /32 characters/,
    );
    expect(() => cookieSignIn({ secret: SECRET })).toThrow(/provider/);
    expect(() => kitWith({ basePath: "//evil.test" })).toThrow(/basePath/);
  });
});

describe("the session cookie", () => {
  test("round-trips: a completed sign-in's cookie names the user", async () => {
    const { kit, seen } = kitWith();
    const flow = await start(kit, seen);
    const done = await call(kit, `/auth/callback?code=abc&state=${flow.state}`, {
      cookie: flow.cookie,
    });
    expect(done.status).toBe(302);
    expect(done.headers.location).toBe("/");
    expect(kit.user(request("/", { cookie: jar(done) }))).toBe("user-for-abc");
    expect(seen.method).toBe("S256");
  });

  test("expires after ttlDays", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 0, 1));
    const { kit, seen } = kitWith({ ttlDays: 1 });
    const flow = await start(kit, seen);
    const done = await call(kit, `/auth/callback?code=x&state=${flow.state}`, {
      cookie: flow.cookie,
    });
    const cookie = jar(done);
    expect(setCookies(done).some((c) => c.includes("Max-Age=86400"))).toBe(true);
    vi.setSystemTime(Date.UTC(2026, 0, 1, 23));
    expect(kit.user(request("/", { cookie }))).toBe("user-for-x");
    vi.setSystemTime(Date.UTC(2026, 0, 2, 0, 0, 1));
    expect(kit.user(request("/", { cookie }))).toBeUndefined();
  });

  test("a tampered or foreign cookie is no one", async () => {
    const { kit } = kitWith({ devLogin: { user: "dev" } });
    const done = await call(kit, "/auth/dev", {
      method: "POST",
      remoteAddress: "127.0.0.1",
      headers: SAME_ORIGIN,
    });
    const value = readCookie(jar(done), "aai_session") ?? "";
    expect(kit.user(request("/", { cookie: `aai_session=${value}` }))).toBe("dev");
    const flipped = `${value.slice(0, -1)}${value.endsWith("A") ? "B" : "A"}`;
    expect(kit.user(request("/", { cookie: `aai_session=${flipped}` }))).toBeUndefined();
    // Signed with the raw secret (a WS session ticket) is not a session cookie…
    const ticket = createSessionToken({ secret: SECRET, sub: "dev", ttlSeconds: 3600 });
    expect(kit.user(request("/", { cookie: `aai_session=${ticket}` }))).toBeUndefined();
    // …and the cookie is not a WS session ticket under the raw secret.
    expect(verifySessionToken(value, { secret: SECRET })).toBeUndefined();
    expect(kit.user(request("/", { cookie: "aai_session=%E0%A4%A" }))).toBeUndefined();
  });

  test("is HttpOnly, SameSite=Lax, scoped to basePath", async () => {
    const { kit, seen } = kitWith({ basePath: "/app" });
    const flow = await start(kit, seen, "", "/app");
    expect(flow.response.headers["set-cookie"]?.[0]).toMatch(
      /^aai_session_flow=.+; Path=\/app\/auth; HttpOnly; SameSite=Lax; Max-Age=600$/,
    );
    const done = await call(kit, `/app/auth/callback?code=c&state=${flow.state}`, {
      cookie: flow.cookie,
    });
    expect(setCookies(done)[1]).toMatch(/^aai_session=.+; Path=\/app; HttpOnly; SameSite=Lax;/);
    expect(seen.redirectTo).toBe("http://agent.test/app/auth/callback");
  });
});

describe("the PKCE state flow", () => {
  test("the callback needs the flow cookie and its state", async () => {
    const { kit, seen } = kitWith();
    const flow = await start(kit, seen);
    const noCookie = await call(kit, `/auth/callback?code=c&state=${flow.state}`);
    expect(noCookie.headers.location).toBe("/login?error=expired");
    const wrongState = await call(kit, "/auth/callback?code=c&state=forged", {
      cookie: flow.cookie,
    });
    expect(wrongState.headers.location).toBe("/login?error=expired");
    const noState = await call(kit, "/auth/callback?code=c", { cookie: flow.cookie });
    expect(noState.headers.location).toBe("/login?error=expired");
    // Each refusal clears the flow cookie.
    expect(setCookies(wrongState)[0]).toMatch(/^aai_session_flow=; .*Max-Age=0/);
  });

  test("a flow cookie older than ten minutes is expired", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 0, 1));
    const { kit, seen } = kitWith();
    const flow = await start(kit, seen);
    vi.setSystemTime(Date.UTC(2026, 0, 1, 0, 10, 1));
    const late = await call(kit, `/auth/callback?code=c&state=${flow.state}`, {
      cookie: flow.cookie,
    });
    expect(late.headers.location).toBe("/login?error=expired");
  });

  test("a provider that does not echo state is bound by the cookie and carries its own", async () => {
    const carried: (string | undefined)[] = [];
    const kit = cookieSignIn({
      secret: SECRET,
      provider: {
        echoesState: false,
        start: () => ({ url: "https://hosted.test/authorize", carry: "lib-verifier" }),
        finish: async (code, { carry }) => {
          carried.push(carry);
          return { user: code };
        },
      },
    });
    const r = await call(kit, "/auth/start");
    const done = await call(kit, "/auth/callback?code=u1", { cookie: jar(r) });
    expect(carried).toEqual(["lib-verifier"]);
    expect(kit.user(request("/", { cookie: jar(done) }))).toBe("u1");
    expect((await call(kit, "/auth/callback?code=u1")).headers.location).toBe(
      "/login?error=expired",
    );
  });

  test("an IdP error, a failed exchange and a refusing onSignIn show fixed messages", async () => {
    const onError = vi.fn();
    const onSignIn = vi.fn(async (user: string) => {
      if (user === "user-for-blocked") throw new Error("not on the list");
    });
    const { kit, seen } = kitWith({ onSignIn, onError });
    let flow = await start(kit, seen);
    const denied = await call(
      kit,
      `/auth/callback?error=access_denied&error_description=<script>&state=${flow.state}`,
      { cookie: flow.cookie },
    );
    expect(denied.headers.location).toBe("/login?error=denied");
    flow = await start(kit, seen);
    const blocked = await call(kit, `/auth/callback?code=blocked&state=${flow.state}`, {
      cookie: flow.cookie,
    });
    expect(blocked.headers.location).toBe("/login?error=failed");
    expect(setCookies(blocked).some((c) => c.startsWith("aai_session="))).toBe(false);
    expect(onError).toHaveBeenCalledOnce();
    flow = await start(kit, seen);
    await call(kit, `/auth/callback?code=ok&state=${flow.state}`, { cookie: flow.cookie });
    expect(onSignIn).toHaveBeenLastCalledWith("user-for-ok", { email: "a@b.test" });
    // The page shows only the fixed message, never text from the URL.
    const page = await call(kit, "/login?error=<b>pwned</b>");
    expect(page.body).not.toContain("pwned");
    expect((await call(kit, "/login?error=failed")).body).toContain("Sign-in failed");
  });
});

describe("open redirects", () => {
  test("safeReturnPath keeps only same-origin paths", () => {
    expect(safeReturnPath("/inbox?x=1#y")).toBe("/inbox?x=1#y");
    for (const bad of [
      "https://evil.test/",
      "//evil.test/",
      "/\\evil.test",
      "\\\\evil.test",
      "javascript:alert(1)",
      "/ok\r\nLocation: x",
      "evil",
      "",
      null,
    ]) {
      expect(safeReturnPath(bad)).toBeUndefined();
    }
  });

  test("next survives the round trip only when it is a local path", async () => {
    const { kit, seen } = kitWith();
    let flow = await start(kit, seen, "?next=%2Fsettings%3Ftab%3D2");
    let done = await call(kit, `/auth/callback?code=c&state=${flow.state}`, {
      cookie: flow.cookie,
    });
    expect(done.headers.location).toBe("/settings?tab=2");
    flow = await start(kit, seen, "?next=%2F%2Fevil.test");
    done = await call(kit, `/auth/callback?code=c&state=${flow.state}`, { cookie: flow.cookie });
    expect(done.headers.location).toBe("/");
    const page = await call(kit, "/login?next=https://evil.test");
    expect(page.body).toContain('href="/auth/start"');
  });

  test("a failed callback goes back to the login page still carrying next", async () => {
    const { kit, seen } = kitWith();
    let flow = await start(kit, seen, "?next=%2Fsettings");
    let done = await call(kit, "/auth/callback?error=access_denied", { cookie: flow.cookie });
    expect(done.headers.location).toBe("/login?error=denied&next=%2Fsettings");
    const page = await call(kit, "/login?error=denied&next=%2Fsettings");
    expect(page.body).toContain('href="/auth/start?next=%2Fsettings"');
    flow = await start(kit, seen, "?next=%2Fsettings");
    done = await call(kit, "/auth/callback?code=c&state=wrong", { cookie: flow.cookie });
    expect(done.headers.location).toBe("/login?error=expired&next=%2Fsettings");
    // No flow, nothing to carry.
    done = await call(kit, "/auth/callback?code=c&state=x");
    expect(done.headers.location).toBe("/login?error=expired");
  });

  test("a forged flow cookie ahead of the real one does not break the callback", async () => {
    const { kit, seen } = kitWith();
    const flow = await start(kit, seen);
    const done = await call(kit, `/auth/callback?code=c&state=${flow.state}`, {
      cookie: `aai_session_flow=forged; ${flow.cookie}`,
    });
    expect(done.status).toBe(302);
    expect(done.headers.location).toBe("/");
  });
});

describe("the flow cookie fits a browser", () => {
  const bytes = (r: Recorded) => Buffer.byteLength(setCookies(r)[0] ?? "");

  test("a long next is not kept, and the cookie stays under 4 KB", async () => {
    const { kit, seen } = kitWith();
    const long = `/reports?q=${"x".repeat(600)}`;
    const flow = await start(kit, seen, `?${new URLSearchParams({ next: long })}`);
    expect(bytes(flow.response)).toBeLessThanOrEqual(4096);
    const done = await call(kit, `/auth/callback?code=c&state=${flow.state}`, {
      cookie: flow.cookie,
    });
    expect(done.headers.location).toBe("/");
  });

  test("the longest next beside the largest carry still fits", async () => {
    const onError = vi.fn();
    const { provider, seen } = fakeProvider({
      start: (_to, { state }) => {
        seen.state = state;
        return { url: "https://idp.test/authorize", carry: "c".repeat(1024) };
      },
    });
    const kit = cookieSignIn({ secret: SECRET, provider, onError });
    const r = await call(kit, `/auth/start?next=${encodeURIComponent(`/${"n".repeat(511)}`)}`);
    expect(r.status).toBe(302);
    expect(bytes(r)).toBeLessThanOrEqual(4096);
    expect(onError).not.toHaveBeenCalled();
  });

  test("an oversized carry refuses the sign-in loudly", async () => {
    const onError = vi.fn();
    const { provider } = fakeProvider({
      start: () => ({ url: "https://idp.test/authorize", carry: "c".repeat(1025) }),
    });
    const kit = cookieSignIn({ secret: SECRET, provider, onError });
    const r = await call(kit, "/auth/start");
    expect(r.status).toBe(500);
    expect(setCookies(r)).toEqual([]);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ name: "RangeError" }));
  });
});

describe("same-named cookies", () => {
  test("a forged cookie ahead of a valid one does not hide it", async () => {
    const { kit } = kitWith({ devLogin: { user: "dev" } });
    const done = await call(kit, "/auth/dev", {
      method: "POST",
      remoteAddress: "127.0.0.1",
      headers: SAME_ORIGIN,
    });
    const valid = readCookie(jar(done), "aai_session") ?? "";
    expect(kit.user(request("/", { cookie: `aai_session=garbage; aai_session=${valid}` }))).toBe(
      "dev",
    );
    expect(readCookies("a=1; b=2; a=%E0%A4%A; a=3", "a")).toEqual(["1", "3"]);
  });
});

describe("Secure", () => {
  const secureFlag = async (opts: Partial<CookieSignInOptions>, headers = {}) => {
    const { kit } = kitWith(opts);
    const { res, out } = response();
    await kit.handle(
      request("/logout", { headers: { ...SAME_ORIGIN, ...headers } }),
      res,
      new URL("http://agent.test/logout"),
    );
    return setCookies(out).every((c) => c.endsWith("; Secure"));
  };

  test("follows publicUrl when it is set", async () => {
    expect(await secureFlag({ publicUrl: "https://agent.example.com" })).toBe(true);
    expect(await secureFlag({ publicUrl: "http://localhost:3000" })).toBe(false);
  });

  test("trusts X-Forwarded-Proto only with trustProxy", async () => {
    const forwarded = { "x-forwarded-proto": "https" };
    expect(await secureFlag({}, forwarded)).toBe(false);
    expect(await secureFlag({ trustProxy: true }, forwarded)).toBe(true);
    expect(await secureFlag({ trustProxy: true }, { "x-forwarded-proto": "http" })).toBe(false);
  });

  test("an https publicUrl is the redirect URI's origin", async () => {
    const { kit, seen } = kitWith({ publicUrl: "https://agent.example.com/" });
    await start(kit, seen);
    expect(seen.redirectTo).toBe("https://agent.example.com/auth/callback");
  });
});

describe("logout", () => {
  test("clears both cookies and the browser's storage", async () => {
    const { kit } = kitWith();
    const r = await call(kit, "/logout", {
      method: "POST",
      headers: { origin: "http://agent.test" },
    });
    expect(r.status).toBe(200);
    const cookies = setCookies(r);
    expect(cookies[0]).toMatch(/^aai_session=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0/);
    expect(cookies[1]).toMatch(/^aai_session_flow=; Path=\/auth; .*Max-Age=0/);
    expect(r.headers["clear-site-data"]).toBe('"storage"');
    expect(r.body).toContain("localStorage.clear()");
    expect(r.body).toContain('location.replace("/login")');
  });

  test("another site cannot sign the user out: it gets a button, and nothing is cleared", async () => {
    const { kit } = kitWith();
    const crossSite = [
      await call(kit, "/logout", { headers: { "sec-fetch-site": "cross-site" } }),
      await call(kit, "/logout"),
      await call(kit, "/logout", { method: "POST", headers: { origin: "https://evil.test" } }),
      await call(kit, "/logout", { method: "POST", headers: { "sec-fetch-site": "same-site" } }),
      await call(kit, "/logout", { method: "POST" }),
    ];
    for (const r of crossSite) {
      expect(r.status).toBe(200);
      expect(setCookies(r)).toEqual([]);
      expect(r.headers["clear-site-data"]).toBeUndefined();
      expect(r.body).toContain('<form method="post" action="/logout">');
    }
    // A typed URL (no initiator) and this origin's own link both sign out.
    for (const site of ["none", "same-origin"]) {
      const r = await call(kit, "/logout", { headers: { "sec-fetch-site": site } });
      expect(setCookies(r)[0]).toMatch(/^aai_session=; /);
    }
  });

  test("onSignOut is told who left — only for a sign-out it honours, never another site's", async () => {
    const left: string[] = [];
    const { kit, seen } = kitWith({ onSignOut: (user) => void left.push(user) });
    const flow = await start(kit, seen);
    const done = await call(kit, `/auth/callback?code=abc&state=${flow.state}`, {
      cookie: flow.cookie,
    });
    const cookie = jar(done);
    await call(kit, "/logout", {
      method: "POST",
      cookie,
      headers: { origin: "https://evil.test" },
    });
    await call(kit, "/logout", { cookie, headers: { "sec-fetch-site": "cross-site" } });
    await vi.waitFor(() => Promise.resolve());
    expect(left).toEqual([]);
    await call(kit, "/logout", {
      method: "POST",
      cookie,
      headers: { origin: "http://agent.test" },
    });
    await vi.waitFor(() => expect(left).toEqual(["user-for-abc"]));
    // Nobody signed in: nothing to tell.
    await call(kit, "/logout", { method: "POST", headers: { origin: "http://agent.test" } });
    expect(left).toEqual(["user-for-abc"]);
  });

  test("a failing onSignOut still signs the user out, and is reported", async () => {
    const errors: unknown[] = [];
    const { kit, seen } = kitWith({
      onSignOut: () => Promise.reject(new Error("revoke failed")),
      onError: (err) => void errors.push(err),
    });
    const flow = await start(kit, seen);
    const done = await call(kit, `/auth/callback?code=abc&state=${flow.state}`, {
      cookie: flow.cookie,
    });
    const r = await call(kit, "/logout", {
      method: "POST",
      cookie: jar(done),
      headers: { origin: "http://agent.test" },
    });
    expect(setCookies(r)[0]).toMatch(/^aai_session=; .*Max-Age=0/);
    await vi.waitFor(() => expect(errors).toHaveLength(1));
  });
});

describe("devLogin", () => {
  test("is off by default: /auth/dev is not a route", async () => {
    const { kit } = kitWith();
    const r = await call(kit, "/auth/dev", { method: "POST", remoteAddress: "127.0.0.1" });
    expect(r.handled).toBe(false);
    expect((await call(kit, "/login")).body).not.toContain("/auth/dev");
  });

  test("when enabled, signs in only a loopback POST that came through no proxy", async () => {
    const { kit } = kitWith({ devLogin: { user: "u_dev" } });
    const remote = await call(kit, "/auth/dev", { method: "POST", headers: SAME_ORIGIN });
    expect(remote.status).toBe(403);
    const proxied = await call(kit, "/auth/dev", {
      method: "POST",
      remoteAddress: "127.0.0.1",
      headers: { ...SAME_ORIGIN, "x-forwarded-for": "198.51.100.1" },
    });
    expect(proxied.status).toBe(403);
    expect((await call(kit, "/auth/dev", { remoteAddress: "127.0.0.1" })).status).toBe(405);
    const ok = await call(kit, "/auth/dev", {
      method: "POST",
      remoteAddress: "::1",
      headers: { origin: "http://agent.test" },
    });
    expect(ok.status).toBe(303);
    expect(kit.user(request("/", { cookie: jar(ok) }))).toBe("u_dev");
    expect((await call(kit, "/login")).body).toContain('action="/auth/dev"');
  });

  test("a loopback POST from another site's page is refused (login CSRF)", async () => {
    const { kit } = kitWith({ devLogin: { user: "u_dev" } });
    const refused = [
      { "sec-fetch-site": "cross-site" },
      { origin: "https://evil.test" },
      { origin: "null" },
      {},
    ];
    for (const headers of refused) {
      const r = await call(kit, "/auth/dev", {
        method: "POST",
        remoteAddress: "127.0.0.1",
        headers,
      });
      expect(r.status).toBe(403);
      expect(setCookies(r)).toEqual([]);
    }
  });
});

describe("routing", () => {
  test("other paths fall through; the members work detached", async () => {
    const { kit } = kitWith();
    const { handle, user } = kit;
    const { res } = response();
    expect(await handle(request("/"), res, new URL("http://agent.test/"))).toBe(false);
    expect(user(request("/"))).toBeUndefined();
    expect(kit.loginPath).toBe("/login");
  });

  test("a custom login page gets the start URL", async () => {
    const loginPage = vi.fn((error: string | undefined) => `page:${error ?? ""}`);
    const { kit } = kitWith({ loginPage });
    const r = await call(kit, "/login?error=expired&next=%2Fx");
    expect(r.body).toBe("page:Sign-in expired, try again.");
    expect(loginPage).toHaveBeenCalledWith("Sign-in expired, try again.", {
      startUrl: "/auth/start?next=%2Fx",
    });
  });

  test("a provider whose start throws lands on the login page", async () => {
    const kit = cookieSignIn({
      secret: SECRET,
      provider: {
        start: () => {
          throw new Error("idp down");
        },
        finish: async () => ({ user: "x" }),
      },
    });
    expect((await call(kit, "/auth/start")).headers.location).toBe("/login?error=failed");
  });
});

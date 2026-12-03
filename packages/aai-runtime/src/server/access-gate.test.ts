// Copyright 2026 the AAI authors. MIT license.
/**
 * The access gate (`access-gate.ts`): canonical URLs, route families, and every
 * decision it makes — then once more through `createServerForRuntime`,
 * `createAgentServer` and `createHostServer`, driven by `node.emit` so no
 * socket is bound. The real-port half is `access-gate.scenario.test.ts`.
 *
 * Most of what is asserted here is a REFUSAL: a gate that lets one request
 * through that it should not is a tenancy breach, so each refusal path has its
 * own spec rather than riding on a happy path.
 */

import type http from "node:http";
import { Duplex } from "node:stream";
import { requestQuery, sleep } from "@alexkroman1/aai/internal";
import { describe, expect, test, vi } from "vitest";
import { makeAgent } from "../_agent-test-utils.ts";
import { makeLogger, silentLogger } from "../_logger-test-utils.ts";
import {
  type AccessGate,
  canonicalRequestUrl,
  createAccessGate,
  GATED_DEFAULT_EXPOSURE,
  routeFamily,
  SERVER_ROUTE_FAMILIES,
  type ServerGate,
} from "./access-gate.ts";
import { createAgentServer } from "./agent-server.ts";
import { createHostServer } from "./host-server.ts";
import { SERVER_ROUTES, WORKFLOW_CALLBACK_ROUTES } from "./routes.ts";
import { type AgentServer, createServerForRuntime, type SessionRuntime } from "./server.ts";

// ─── fakes ──────────────────────────────────────────────────────────────────

type Answered = {
  /** The `req.url` the next layer was handed, when the gate forwarded. */
  forwarded?: string | undefined;
  status?: number;
  headers: Record<string, string>;
  body: string;
};

type FakeRes = http.ServerResponse & { answered: Answered; settled: Promise<void> };

function fakeReq(
  url: string,
  init: { method?: string; headers?: Record<string, string> } = {},
): http.IncomingMessage {
  return { url, method: init.method ?? "GET", headers: init.headers ?? {} } as http.IncomingMessage;
}

/** Just enough `ServerResponse` for the gate and the server's own dispatch. */
function fakeRes(): FakeRes {
  const answered: Answered = { headers: {}, body: "" };
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  // `Object.create(null)` is an `any`, so the plain object below stands in for
  // a `ServerResponse` without a double cast.
  const res: FakeRes = Object.create(null);
  let sent = false;
  Object.defineProperty(res, "headersSent", { get: () => sent });
  Object.assign(res, {
    answered,
    settled,
    setHeader(name: string, value: string) {
      answered.headers[name.toLowerCase()] = String(value);
    },
    writeHead(status: number, headers: Record<string, string> = {}) {
      answered.status = status;
      for (const [k, v] of Object.entries(headers)) answered.headers[k.toLowerCase()] = String(v);
      sent = true;
      return res;
    },
    end(body?: string) {
      answered.body += body ?? "";
      settle();
      return res;
    },
    destroy() {
      answered.status ??= -1;
      settle();
    },
  });
  return res;
}

/** A socket that records what is written to it. */
class FakeSocket extends Duplex {
  written = "";
  override _read(): void {
    /* nothing to read */
  }
  override _write(chunk: Buffer, _enc: BufferEncoding, cb: () => void): void {
    this.written += chunk.toString();
    cb();
  }
}

/** Run one HTTP request through a compiled gate and report what happened. */
async function viaGate(gate: AccessGate, req: http.IncomingMessage): Promise<Answered> {
  const res = fakeRes();
  await new Promise<void>((resolve) => {
    void res.settled.then(resolve);
    gate.request(req, res, () => {
      res.answered.forwarded = req.url;
      resolve();
    });
  });
  return res.answered;
}

type Upgraded = { forwarded?: string | undefined; written: string };

/** Run one upgrade through a compiled gate. */
async function upgradeVia(
  gate: AccessGate,
  req: http.IncomingMessage,
  socket = new FakeSocket(),
): Promise<Upgraded> {
  const out: Upgraded = { written: "" };
  await new Promise<void>((resolve) => {
    socket.once("finish", resolve);
    socket.once("close", resolve);
    gate.upgrade(req, socket, () => {
      out.forwarded = req.url;
      resolve();
    });
  });
  out.written = socket.written;
  return out;
}

function compile(options: Partial<Parameters<typeof createAccessGate>[0]>): AccessGate {
  const gate = createAccessGate({ logger: silentLogger, ...options });
  if (!gate) throw new Error("expected a gate");
  return gate;
}

const alice: ServerGate["identify"] = () => ({ client: "alice" });
const nobody: ServerGate["identify"] = () => undefined;

// ─── canonical URLs ─────────────────────────────────────────────────────────

describe("canonicalRequestUrl", () => {
  test.each([
    ["/", "/"],
    ["/api/memories?client=a&path=memory%2Fx", "/api/memories"],
    ["/.well-known/workflow/v1/webhook/tok", "/.well-known/workflow/v1/webhook/tok"],
    ["/assets/app-1.js", "/assets/app-1.js"],
  ])("accepts %s", (raw, path) => {
    expect(canonicalRequestUrl(raw)?.pathname).toBe(path);
  });

  test("an encoded slash in the QUERY is data, not a separator", () => {
    expect(canonicalRequestUrl("/api/x?p=a%2Fb%5Cc")?.searchParams.get("p")).toBe("a/b\\c");
  });

  test.each([
    ["encoded slash", "/workflows%2fruns"],
    ["encoded slash, upper case", "/api%2Fx"],
    ["encoded backslash", "/api%5cx"],
    ["raw backslash", "/api\\..\\workflows"],
    ["encoded dot segment", "/api/%2e%2e/workflows"],
    ["half-encoded dot segment", "/api/.%2E/workflows"],
    ["encoded NUL", "/api/x%00"],
    ["dot segment", "/api/../workflows/runs"],
    ["single-dot segment", "/./api/x"],
    ["empty segment", "/api//x"],
    ["fragment in the query", "/api/x?client=a#client=b"],
    ["fragment in the path", "/api/x#y"],
    ["protocol-relative", "//evil.example/x"],
    ["absolute-form", "http://evil.example/api/x"],
    ["asterisk-form", "*"],
    ["empty", ""],
    ["fragment", "/api/x#y"],
    ["a character the parser re-encodes", "/api/x y"],
  ])("refuses a %s (%s)", (_name, raw) => {
    expect(canonicalRequestUrl(raw)).toBeUndefined();
  });

  test("refuses an absent target", () => {
    expect(canonicalRequestUrl(undefined)).toBeUndefined();
  });
});

// ─── route families ─────────────────────────────────────────────────────────

describe("routeFamily", () => {
  test.each([
    ["/health", "http", "health"],
    ["/", "http", "page"],
    ["/client-config", "http", "page"],
    ["/assets/app.js", "http", "page"],
    ["/login", "http", "page"],
    ["/api", "http", "api"],
    ["/api/memories", "http", "api"],
    ["/phone", "http", "phone"],
    ["/workflows", "http", "workflows"],
    ["/workflows/runs", "http", "workflows"],
    ["/workflow-queue", "http", "workflows"],
    ["/session-events/s1", "http", "sessionEvents"],
    ["/.well-known/workflow/v1/webhook/tok", "http", "webhook"],
    ["/websocket", "ws", "session"],
    ["/phone", "ws", "phone"],
    ["/inbox", "ws", "inbox"],
    ["/host-control", "ws", "upgrades"],
  ] as const)("%s over %s is %s", (path, transport, family) => {
    expect(routeFamily(path, transport)).toBe(family);
  });

  test("every route the server declares has a family of its own (only / and /client-config are page)", () => {
    const routes = { ...SERVER_ROUTES, ...WORKFLOW_CALLBACK_ROUTES };
    expect(Object.keys(routes).length).toBeGreaterThan(8);
    for (const [name, route] of Object.entries(routes)) {
      const family = routeFamily(route.path, route.transport);
      if (name === "root" || name === "clientConfig") expect(family, name).toBe("page");
      else expect(family, name).not.toMatch(/^(page|upgrades)$/);
    }
  });

  test("the gated default is every family but the two that read records by id", () => {
    expect(SERVER_ROUTE_FAMILIES.filter((f) => !GATED_DEFAULT_EXPOSURE.includes(f))).toEqual([
      "workflows",
      "sessionEvents",
    ]);
  });
});

// ─── configuration ──────────────────────────────────────────────────────────

describe("createAccessGate configuration", () => {
  test("neither gate nor expose: no gate at all", () => {
    expect(createAccessGate({ logger: silentLogger })).toBeUndefined();
  });

  test.each([["/*"], ["//*"], ["relative"], ["/a?b=1"], ["/a/../b"], ["/a%2fb"], [""]])(
    "refuses public entry %j at construction",
    (entry) => {
      expect(() => compile({ gate: { identify: alice, public: [entry] } })).toThrow(/gate.public/);
    },
  );

  test.each([["//evil.example"], ["javascript:alert(1)"], ["login"], ["/\\evil.example"]])(
    "refuses anonymous redirect %j at construction",
    (redirect) => {
      expect(() => compile({ gate: { identify: alice, anonymous: { redirect } } })).toThrow(
        /redirect/,
      );
    },
  );

  test("accepts a local path and an absolute https redirect", () => {
    expect(() =>
      compile({ gate: { identify: alice, anonymous: { redirect: "/login" } } }),
    ).not.toThrow();
    expect(() =>
      compile({ gate: { identify: alice, anonymous: { redirect: "https://id.example/sign-in" } } }),
    ).not.toThrow();
  });

  test("refuses an unknown route family", () => {
    expect(() => compile({ expose: JSON.parse(`["phone", "everything"]`) })).toThrow(/everything/);
  });

  test("refuses a gate with no identify", () => {
    expect(() => compile({ gate: {} as ServerGate })).toThrow(/identify/);
  });
});

// ─── HTTP decisions ─────────────────────────────────────────────────────────

describe("the gate over HTTP", () => {
  test("an identified request's ?client= is OVERWRITTEN, every copy of it", async () => {
    const gate = compile({ gate: { identify: alice } });
    const out = await viaGate(gate, fakeReq("/api/memories?client=bob&x=1&client=carol"));
    expect(out.forwarded).toBe("/api/memories?x=1&client=alice");
  });

  test("an identified request without ?client= gets one", async () => {
    const gate = compile({ gate: { identify: alice } });
    expect((await viaGate(gate, fakeReq("/client-config"))).forwarded).toBe(
      "/client-config?client=alice",
    );
  });

  test("identify may be async, and is handed the request", async () => {
    const identify = vi.fn(async (req: http.IncomingMessage) => {
      await sleep(1);
      return req.headers.cookie === "sid=1" ? { client: "u-1" } : undefined;
    });
    const gate = compile({ gate: { identify } });
    const signed = await viaGate(
      gate,
      fakeReq("/api/x?client=evil", { headers: { cookie: "sid=1" } }),
    );
    expect(signed.forwarded).toBe("/api/x?client=u-1");
    const anon = await viaGate(gate, fakeReq("/api/x?client=u-1"));
    expect(anon.forwarded).toBeUndefined();
    expect(anon.status).toBe(401);
  });

  test("anonymous defaults to 401 with a JSON body, never forwarding", async () => {
    const gate = compile({ gate: { identify: nobody } });
    const out = await viaGate(gate, fakeReq("/", { headers: { accept: "text/html" } }));
    expect(out.forwarded).toBeUndefined();
    expect(out.status).toBe(401);
    expect(out.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(out.body)).toEqual({ error: "Sign in required" });
  });

  test("anonymous { redirect } sends a PAGE load to sign-in and 401s everything else", async () => {
    const gate = compile({ gate: { identify: nobody, anonymous: { redirect: "/login" } } });
    const page = await viaGate(gate, fakeReq("/", { headers: { accept: "text/html,*/*" } }));
    expect(page.status).toBe(302);
    expect(page.headers.location).toBe("/login?next=%2F");
    expect(page.headers["cache-control"]).toBe("no-store");

    const head = await viaGate(
      gate,
      fakeReq("/", { method: "HEAD", headers: { accept: "text/html" } }),
    );
    expect(head.status).toBe(302);

    const post = await viaGate(
      gate,
      fakeReq("/api/x", { method: "POST", headers: { accept: "text/html" } }),
    );
    expect(post.status).toBe(401);
    const json = await viaGate(
      gate,
      fakeReq("/api/x", { headers: { accept: "application/json" } }),
    );
    expect(json.status).toBe(401);
    const none = await viaGate(gate, fakeReq("/"));
    expect(none.status).toBe(401);
  });

  test("a local redirect carries the requested path and query as next", async () => {
    const page = { headers: { accept: "text/html" } };
    const local = compile({
      gate: { identify: nobody, anonymous: { redirect: "/login?from=gate" } },
    });
    const out = await viaGate(local, fakeReq("/reports?id=7", page));
    expect(out.headers.location).toBe("/login?from=gate&next=%2Freports%3Fid%3D7");
    const absolute = compile({
      gate: { identify: nobody, anonymous: { redirect: "https://id.example/sign-in" } },
    });
    expect((await viaGate(absolute, fakeReq("/reports", page))).headers.location).toBe(
      "https://id.example/sign-in",
    );
  });

  test("a page load of the redirect target itself is a 401, not a redirect loop", async () => {
    const gate = compile({ gate: { identify: nobody, anonymous: { redirect: "/signin" } } });
    const out = await viaGate(gate, fakeReq("/signin?x=1", { headers: { accept: "text/html" } }));
    expect(out.status).toBe(401);
  });

  test("a workflow webhook delivery is public behind a gate: its token is its credential", async () => {
    const identify = vi.fn(nobody);
    const gate = compile({ gate: { identify } });
    const out = await viaGate(
      gate,
      fakeReq("/.well-known/workflow/v1/webhook/tok-1?client=x", { method: "POST" }),
    );
    expect(out.forwarded).toBe("/.well-known/workflow/v1/webhook/tok-1");
    expect(identify).not.toHaveBeenCalled();
  });

  test("/phone is public behind a gate only when the server verifies the carrier", async () => {
    const verified = compile({ gate: { identify: nobody }, phoneVerified: true });
    expect((await viaGate(verified, fakeReq("/phone", { method: "POST" }))).forwarded).toBe(
      "/phone",
    );
    expect((await upgradeVia(verified, fakeReq("/phone"))).forwarded).toBe("/phone");

    const logger = makeLogger();
    const unverified = compile({ gate: { identify: nobody }, logger });
    expect((await viaGate(unverified, fakeReq("/phone", { method: "POST" }))).status).toBe(401);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("/phone is exposed"));

    // Listing it, or not exposing it, says the operator decided: no warning.
    for (const options of [
      { gate: { identify: nobody, public: ["/phone"] } },
      { gate: { identify: nobody }, expose: ["page"] as const },
    ]) {
      const quiet = makeLogger();
      compile({ ...options, logger: quiet });
      expect(quiet.warn).not.toHaveBeenCalled();
    }
  });

  test("a public path is forwarded WITHOUT identify, with ?client= stripped", async () => {
    const identify = vi.fn(alice);
    const gate = compile({ gate: { identify, public: ["/api/webhooks/composio"] } });
    const out = await viaGate(gate, fakeReq("/api/webhooks/composio?client=alice&n=1"));
    expect(out.forwarded).toBe("/api/webhooks/composio?n=1");
    expect(identify).not.toHaveBeenCalled();
  });

  test("a query the gate does not change reaches the route byte for byte", async () => {
    // A webhook that signs its full URL (Twilio) fails once URLSearchParams
    // re-serializes the query (`%20` → `+`, `~` → `%7E`).
    const query = "?To=%2B15551234567&Body=hi%20there&x=a~b&y=%27q%27";
    const gate = compile({ gate: { identify: alice, public: ["/phone"] } });
    expect((await viaGate(gate, fakeReq(`/phone${query}`))).forwarded).toBe(`/phone${query}`);
    const open = compile({ expose: ["page", "phone"] });
    expect((await viaGate(open, fakeReq(`/phone${query}`))).forwarded).toBe(`/phone${query}`);
  });

  test("an identified request still has its ?client= replaced", async () => {
    const gate = compile({ gate: { identify: alice } });
    const out = await viaGate(gate, fakeReq("/api/x?client=mallory&client=eve&n=1"));
    expect(requestQuery(out.forwarded).getAll("client")).toEqual(["alice"]);
  });

  test("a public entry is exact unless written /x/*, which covers /x and below — not /xy", async () => {
    const gate = compile({ gate: { identify: nobody, public: ["/hooks/*", "/api/ping"] } });
    expect((await viaGate(gate, fakeReq("/hooks"))).forwarded).toBe("/hooks");
    expect((await viaGate(gate, fakeReq("/hooks/a/b?client=x"))).forwarded).toBe("/hooks/a/b");
    expect((await viaGate(gate, fakeReq("/hooksx"))).status).toBe(401);
    expect((await viaGate(gate, fakeReq("/api/ping/more"))).status).toBe(401);
    expect((await viaGate(gate, fakeReq("/API/ping"))).status).toBe(401);
  });

  test("/health is always public, and still stripped of ?client=", async () => {
    const identify = vi.fn(nobody);
    const gate = compile({ gate: { identify } });
    expect((await viaGate(gate, fakeReq("/health?client=alice"))).forwarded).toBe("/health");
    expect(identify).not.toHaveBeenCalled();
  });

  test("a non-canonical URL is a 400 before handle or identify sees it", async () => {
    const identify = vi.fn(alice);
    const handle = vi.fn(() => true);
    const gate = compile({ gate: { identify, handle } });
    for (const raw of ["/workflows%2fruns", "/api/..%2fworkflows", "/api/../workflows", "/a\\b"]) {
      const out = await viaGate(gate, fakeReq(raw));
      expect(out.status, raw).toBe(400);
      expect(out.forwarded, raw).toBeUndefined();
    }
    expect(identify).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
  });

  test("handle claims its routes before identify, expose or anonymous", async () => {
    const identify = vi.fn(nobody);
    const handle = vi.fn(async (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => {
      if (url.pathname !== "/login") return false;
      expect(req.url).toBe("/login?next=%2F");
      res.writeHead(200, { "content-type": "text/html" });
      res.end("sign in");
      return true;
    });
    const gate = compile({
      gate: { identify, handle, anonymous: { redirect: "/login" } },
      expose: ["api"],
    });
    const login = await viaGate(gate, fakeReq("/login?next=%2F"));
    expect(login).toMatchObject({ status: 200, body: "sign in" });
    expect(login.forwarded).toBeUndefined();
    expect(identify).not.toHaveBeenCalled();

    // Not claimed: on through the rest of the gate.
    const api = await viaGate(gate, fakeReq("/api/x"));
    expect(api.status).toBe(401);
    expect(handle).toHaveBeenCalledTimes(2);
  });

  test("whatever handle does to req.url or its URL, the gate forwards ITS parse", async () => {
    const gate = compile({
      gate: {
        identify: alice,
        handle: (req, _res, url) => {
          req.url = "/workflows/runs?client=bob";
          url.pathname = "/workflows/runs";
          return false;
        },
      },
    });
    expect((await viaGate(gate, fakeReq("/api/x"))).forwarded).toBe("/api/x?client=alice");
  });

  test.each([
    [
      "identify throws",
      {
        identify: () => {
          throw new Error("db down");
        },
      },
    ],
    ["identify rejects", { identify: () => Promise.reject(new Error("db down")) }],
    ["identify answers an empty client", { identify: () => ({ client: "" }) }],
    ["identify answers a non-string client", { identify: () => JSON.parse(`{ "client": 7 }`) }],
    ["identify answers null", { identify: () => JSON.parse("null") }],
    [
      "handle throws",
      {
        identify: alice,
        handle: () => {
          throw new Error("oauth down");
        },
      },
    ],
    ["handle rejects", { identify: alice, handle: () => Promise.reject(new Error("oauth down")) }],
  ] as const)("%s: that request is a 500, logged, and nothing is forwarded", async (_n, g) => {
    const logger = makeLogger();
    const gate = compile({ gate: g as ServerGate, logger });
    const out = await viaGate(gate, fakeReq("/api/x?client=alice"));
    expect(out.status).toBe(500);
    expect(out.forwarded).toBeUndefined();
    expect(JSON.parse(out.body)).toEqual({ error: "Server error" });
    expect(logger.error).toHaveBeenCalledWith(
      "Access gate: request failed",
      expect.objectContaining({ path: expect.any(String) }),
    );
  });

  test("a throw AFTER the answer began drops the connection rather than writing twice", async () => {
    const gate = compile({
      gate: {
        identify: alice,
        handle: (_req, res) => {
          res.writeHead(200);
          throw new Error("mid-response");
        },
      },
    });
    expect((await viaGate(gate, fakeReq("/login"))).status).toBe(200);
  });

  test("a throw from the layer BEHIND the gate is that request's 500", async () => {
    const gate = compile({ gate: { identify: alice } });
    const res = fakeRes();
    gate.request(fakeReq("/api/x"), res, () => {
      throw new Error("handler bug");
    });
    await res.settled;
    expect(res.answered.status).toBe(500);
  });
});

// ─── expose ─────────────────────────────────────────────────────────────────

describe("expose", () => {
  test("a phone-only server: /phone both ways and /health, nothing else", async () => {
    const gate = compile({ expose: ["phone"] });
    expect(
      (await viaGate(gate, fakeReq("/phone?carrier=twilio", { method: "POST" }))).forwarded,
    ).toBe("/phone?carrier=twilio");
    expect((await viaGate(gate, fakeReq("/health"))).forwarded).toBe("/health");
    for (const path of ["/", "/client-config", "/api/x", "/workflows/runs", "/assets/a.js"]) {
      expect((await viaGate(gate, fakeReq(path))).status, path).toBe(404);
    }
    expect((await upgradeVia(gate, fakeReq("/phone?carrier=twilio"))).forwarded).toBe(
      "/phone?carrier=twilio",
    );
    for (const path of ["/websocket", "/inbox?client=a", "/other"]) {
      const out = await upgradeVia(gate, fakeReq(path));
      expect(out.forwarded, path).toBeUndefined();
      expect(out.written, path).toMatch(/^HTTP\/1\.1 404 /);
    }
  });

  test("with no gate, expose leaves ?client= alone but still canonicalizes", async () => {
    const gate = compile({ expose: "all" });
    expect((await viaGate(gate, fakeReq("/api/x?client=kitchen"))).forwarded).toBe(
      "/api/x?client=kitchen",
    );
    expect((await viaGate(gate, fakeReq("/api%2fx"))).status).toBe(400);
  });

  test("behind a gate, workflows and session events are off unless named", async () => {
    const gated = compile({ gate: { identify: alice } });
    for (const path of ["/workflows/runs", "/workflows", "/workflow-queue", "/session-events/s1"]) {
      expect((await viaGate(gated, fakeReq(path, { method: "POST" }))).status, path).toBe(404);
    }
    const all = compile({ gate: { identify: alice }, expose: "all" });
    expect((await viaGate(all, fakeReq("/workflows/runs"))).forwarded).toBe(
      "/workflows/runs?client=alice",
    );
    const named = compile({ gate: { identify: alice }, expose: ["workflows"] });
    expect((await viaGate(named, fakeReq("/workflows/runs"))).forwarded).toBe(
      "/workflows/runs?client=alice",
    );
  });

  test("an unexposed route is a 404 even when it is public, and identify is never asked", async () => {
    const identify = vi.fn(alice);
    const gate = compile({ gate: { identify, public: ["/api/*"] }, expose: ["page"] });
    expect((await viaGate(gate, fakeReq("/api/x"))).status).toBe(404);
    expect(identify).not.toHaveBeenCalled();
  });
});

// ─── upgrades ───────────────────────────────────────────────────────────────

describe("the gate over WebSocket upgrades", () => {
  test("an identified upgrade's ?client= is overwritten", async () => {
    const gate = compile({ gate: { identify: alice } });
    expect((await upgradeVia(gate, fakeReq("/inbox?client=bob&holder=tab"))).forwarded).toBe(
      "/inbox?holder=tab&client=alice",
    );
    expect((await upgradeVia(gate, fakeReq("/websocket?sessionId=s1"))).forwarded).toBe(
      "/websocket?sessionId=s1&client=alice",
    );
  });

  test("an anonymous upgrade is a 401, even when page loads would be redirected", async () => {
    const gate = compile({ gate: { identify: nobody, anonymous: { redirect: "/login" } } });
    const out = await upgradeVia(gate, fakeReq("/websocket?client=alice"));
    expect(out.forwarded).toBeUndefined();
    expect(out.written).toMatch(/^HTTP\/1\.1 401 Unauthorized\r\n/);
  });

  test("a non-canonical upgrade is a 400 before identify", async () => {
    const identify = vi.fn(alice);
    const gate = compile({ gate: { identify } });
    for (const raw of ["/inbox%2f..", "/x/../inbox", "//inbox", "/inbox\\x"]) {
      const out = await upgradeVia(gate, fakeReq(raw));
      expect(out.written, raw).toMatch(/^HTTP\/1\.1 400 /);
      expect(out.forwarded, raw).toBeUndefined();
    }
    expect(identify).not.toHaveBeenCalled();
  });

  test("a public upgrade path skips identify and loses ?client=", async () => {
    const identify = vi.fn(nobody);
    const gate = compile({ gate: { identify, public: ["/phone"] } });
    expect((await upgradeVia(gate, fakeReq("/phone?carrier=twilio&client=x"))).forwarded).toBe(
      "/phone?carrier=twilio",
    );
    expect(identify).not.toHaveBeenCalled();
  });

  test("handle is never offered an upgrade", async () => {
    const handle = vi.fn(() => true);
    const gate = compile({ gate: { identify: alice, handle } });
    expect((await upgradeVia(gate, fakeReq("/websocket"))).forwarded).toBe(
      "/websocket?client=alice",
    );
    expect(handle).not.toHaveBeenCalled();
  });

  test("identify throwing: that socket gets a 500 and the error is logged", async () => {
    const logger = makeLogger();
    const gate = compile({
      gate: { identify: () => Promise.reject(new Error("db down")) },
      logger,
    });
    const out = await upgradeVia(gate, fakeReq("/inbox"));
    expect(out.forwarded).toBeUndefined();
    expect(out.written).toMatch(/^HTTP\/1\.1 500 /);
    expect(logger.error).toHaveBeenCalledWith("Access gate: upgrade failed", expect.anything());
  });

  test("a socket that closed while identify ran is not handed on", async () => {
    let release!: () => void;
    const pending = new Promise<void>((r) => {
      release = r;
    });
    const gate = compile({
      gate: {
        identify: async () => {
          await pending;
          return { client: "alice" };
        },
      },
    });
    const socket = new FakeSocket();
    const next = vi.fn();
    gate.upgrade(fakeReq("/inbox"), socket, next);
    socket.destroy();
    release();
    await sleep(5);
    expect(next).not.toHaveBeenCalled();
  });
});

// ─── through the servers ────────────────────────────────────────────────────

const runtime = (): SessionRuntime => ({
  startSession: vi.fn(),
  shutdown: () => Promise.resolve(),
});

async function emitRequest(server: AgentServer, req: http.IncomingMessage): Promise<Answered> {
  const res = fakeRes();
  server.node.emit("request", req, res);
  await res.settled;
  return res.answered;
}

async function emitUpgrade(server: AgentServer, req: http.IncomingMessage): Promise<string> {
  const socket = new FakeSocket();
  const done = new Promise<void>((r) => {
    socket.once("finish", r);
    socket.once("close", r);
  });
  server.node.emit("upgrade", req, socket, Buffer.alloc(0));
  await done;
  return socket.written;
}

describe("createServerForRuntime with a gate", () => {
  test("the gate runs before the embedder's hooks, which see the FORCED client", async () => {
    const seen: string[] = [];
    const server = createServerForRuntime({
      runtime: runtime(),
      logger: silentLogger,
      gate: { identify: alice },
      request: (req, res, url) => {
        seen.push(`http ${req.url} ${url}`);
        res.writeHead(204);
        res.end();
        return true;
      },
      upgrade: (req, socket) => {
        seen.push(`ws ${req.url}`);
        socket.destroy();
        return true;
      },
    });
    try {
      expect((await emitRequest(server, fakeReq("/api/x?client=bob"))).status).toBe(204);
      await emitUpgrade(server, fakeReq("/inbox?client=bob"));
      expect(seen).toEqual(["http /api/x?client=alice /api/x", "ws /inbox?client=alice"]);
    } finally {
      await server.close();
    }
  });

  test("/health answers an anonymous probe; everything else is refused before the hooks", async () => {
    const request = vi.fn(() => false);
    const server = createServerForRuntime({
      runtime: runtime(),
      name: "gated",
      logger: silentLogger,
      gate: { identify: nobody },
      request,
    });
    try {
      const health = await emitRequest(server, fakeReq("/health"));
      expect(health.status).toBe(200);
      expect(JSON.parse(health.body)).toEqual({ status: "ok", name: "gated" });
      expect((await emitRequest(server, fakeReq("/client-config"))).status).toBe(401);
      expect(await emitUpgrade(server, fakeReq("/websocket"))).toMatch(/^HTTP\/1\.1 401 /);
      expect(request).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });

  test("a hook that THROWS behind the gate is one request's 500, not the process's", async () => {
    const server = createServerForRuntime({
      runtime: runtime(),
      logger: silentLogger,
      gate: { identify: alice },
      request: () => {
        throw new Error("hook bug");
      },
    });
    try {
      expect((await emitRequest(server, fakeReq("/anything"))).status).toBe(500);
    } finally {
      await server.close();
    }
  });

  test("a malformed gate fails construction", () => {
    expect(() =>
      createServerForRuntime({
        runtime: runtime(),
        logger: silentLogger,
        gate: { identify: alice, public: ["/*"] },
      }),
    ).toThrow(/gate.public/);
  });

  test("without gate or expose, a non-canonical URL reaches the server unchanged", async () => {
    const seen: string[] = [];
    const server = createServerForRuntime({
      runtime: runtime(),
      logger: silentLogger,
      request: (req, res) => {
        seen.push(String(req.url));
        res.writeHead(204);
        res.end();
        return true;
      },
    });
    try {
      await emitRequest(server, fakeReq("/a%2fb?client=x"));
      expect(seen).toEqual(["/a%2fb?client=x"]);
    } finally {
      await server.close();
    }
  });
});

describe("the front doors forward gate and expose", () => {
  test("createAgentServer: an anonymous /client-config is refused, /health is not", async () => {
    const server = createAgentServer({
      agent: makeAgent(),
      env: { ASSEMBLYAI_API_KEY: "sk-test" },
      logger: silentLogger,
      gate: { identify: nobody, anonymous: { redirect: "/login" } },
    });
    try {
      const page = await emitRequest(server, fakeReq("/", { headers: { accept: "text/html" } }));
      expect(page).toMatchObject({ status: 302, headers: { location: "/login?next=%2F" } });
      expect((await emitRequest(server, fakeReq("/client-config"))).status).toBe(401);
      expect((await emitRequest(server, fakeReq("/health"))).status).toBe(200);
    } finally {
      await server.close();
    }
  });

  test("createAgentServer: expose ['phone'] 404s the page and the session socket", async () => {
    const server = createAgentServer({
      agent: makeAgent(),
      env: { ASSEMBLYAI_API_KEY: "sk-test" },
      logger: silentLogger,
      expose: ["phone"],
    });
    try {
      expect((await emitRequest(server, fakeReq("/client-config"))).status).toBe(404);
      expect(await emitUpgrade(server, fakeReq("/websocket"))).toMatch(/^HTTP\/1\.1 404 /);
    } finally {
      await server.close();
    }
  });

  test("createHostServer: the gate applies to its sessions too", async () => {
    const server = createHostServer({ logger: silentLogger, gate: { identify: nobody } });
    try {
      expect(await emitUpgrade(server, fakeReq("/websocket?host=1"))).toMatch(/^HTTP\/1\.1 401 /);
    } finally {
      await server.close();
    }
  });
});

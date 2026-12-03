// Copyright 2026 the AAI authors. MIT license.
/**
 * The access gate on a REAL port: what a browser, a device and a raw socket
 * actually get. Scenario tier because it binds one. The decision table itself
 * is `access-gate.test.ts`; this is the proof that the server's real parser,
 * `ws` handshake and `/api`, `/inbox` and `/websocket` handlers see the
 * client the gate FORCED, never the one the caller wrote.
 */

import http from "node:http";
import type { RouteHandler } from "@alexkroman1/aai";
import { stepNotifyClient } from "@alexkroman1/aai/step";
import { createStubWorkflows } from "@alexkroman1/aai/testing";
import { omitUndefined } from "@alexkroman1/aai/utils";
import { afterEach, describe, expect, test, vi } from "vitest";
import WebSocket from "ws";
import { makeAgent } from "../_agent-test-utils.ts";
import { silentLogger } from "../_logger-test-utils.ts";
import { compileAgentRoutes, createRuntime, registerClientCredentials } from "../runtime/index.ts";
import { createSessionEventStream } from "../session/index.ts";
import { createMemoryStateBackend } from "../session-state/store.ts";
import type { ServerGate } from "./access-gate.ts";
import {
  type AgentServer,
  type ClientCredentials,
  createServerForRuntime,
  type ServerCredentials,
  type SessionRuntime,
} from "./server.ts";

let server: AgentServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

/** Signed in as `alice` when the request carries `cookie: sid=alice`. */
const cookieGate: ServerGate = {
  identify: async (req) => (req.headers.cookie === "sid=alice" ? { client: "alice" } : undefined),
  public: ["/api/webhook"],
  anonymous: { redirect: "/login" },
};

async function start(gate: ServerGate = cookieGate, credentials?: ServerCredentials) {
  const starts: (string | undefined)[] = [];
  const keys: ClientCredentials[] = [];
  const echo: RouteHandler = (req) => ({ client: req.clientId ?? null });
  const backend = createMemoryStateBackend();
  const runtime: SessionRuntime = {
    startSession: (ws, opts) => {
      starts.push(opts?.clientId);
      keys.push(opts?.credentials);
      ws.close?.();
    },
    shutdown: async () => undefined,
    serveRoute: compileAgentRoutes({
      routes: { "GET /whoami": echo, "POST /webhook": echo },
      env: {},
      workflows: createStubWorkflows(),
      history: { backend, stream: createSessionEventStream({ backend }) },
      speech: { live: () => undefined },
      logger: silentLogger,
    }),
  };
  // As `createRuntime({ credentials })` registers its own.
  if (credentials) registerClientCredentials(runtime, credentials);
  server = createServerForRuntime({ runtime, logger: silentLogger, gate });
  await server.listen(0);
  return { port: server.port as number, starts, keys };
}

/** A request with the path sent BYTE FOR BYTE — `fetch` would normalize it. */
function raw(
  port: number,
  path: string,
  headers: Record<string, string> = {},
  method = "GET",
): Promise<{ status: number; location?: string; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        body += chunk;
      });
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          ...omitUndefined({ location: res.headers.location }),
          body,
        }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

/** How an upgrade ended: opened, or the status of the refusal. */
function dial(url: string, headers: Record<string, string> = {}): Promise<number | "open"> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => {
      resolve("open");
      ws.terminate();
    });
    ws.once("unexpected-response", (_req, res) => {
      resolve(res.statusCode ?? 0);
      ws.terminate();
    });
    // A socket destroyed before the handshake answers no status at all.
    ws.once("error", () => resolve(0));
  });
}

describe("a gated server on a real port", () => {
  test("/api sees the identity's client, not the one in the URL", async () => {
    const { port } = await start();
    const res = await raw(port, "/api/whoami?client=bob", { cookie: "sid=alice" });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ client: "alice" });
  });

  test("anonymous: a page load is redirected, an API call is 401", async () => {
    const { port } = await start();
    expect(await raw(port, "/", { accept: "text/html" })).toMatchObject({
      status: 302,
      location: "/login?next=%2F",
    });
    expect((await raw(port, "/api/whoami?client=alice")).status).toBe(401);
  });

  test("a public route answers with NO client, whatever the caller claimed", async () => {
    const { port } = await start();
    const res = await raw(port, "/api/webhook?client=alice", {}, "POST");
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ client: null });
  });

  test("encoded separators and dot segments are 400 on the wire", async () => {
    const { port } = await start();
    for (const path of [
      "/api%2fwhoami",
      "/api/..%2fworkflows",
      "/api/../workflows/runs",
      "/api%5Cx",
    ]) {
      expect((await raw(port, path, { cookie: "sid=alice" })).status, path).toBe(400);
    }
  });

  test("WS /inbox: anonymous is 401; signed in, a notice for the IDENTITY reaches it", async () => {
    const { port } = await start();
    expect(await dial(`ws://127.0.0.1:${port}/inbox?client=alice`)).toBe(401);

    const device = new WebSocket(`ws://127.0.0.1:${port}/inbox?client=bob`, {
      headers: { cookie: "sid=alice" },
    });
    const received: unknown[] = [];
    device.on("message", (data, isBinary) => {
      if (isBinary) return;
      const notice = JSON.parse(String(data));
      received.push(notice);
      device.send(JSON.stringify({ type: "ack", id: notice.id }));
    });
    await new Promise((resolve) => device.once("open", resolve));
    await vi.waitFor(() => stepNotifyClient("alice", { id: "n-1", event: "reminder" }));
    expect(received).toEqual([expect.objectContaining({ type: "notice", id: "n-1" })]);
    // Under the client it ASKED for, nothing is there.
    await expect(stepNotifyClient("bob", { id: "n-0", event: "x" })).rejects.toThrow(
      /no inbox socket open/,
    );
    device.terminate();
  });

  test("WS /websocket starts its session as the identity", async () => {
    const { port, starts } = await start();
    expect(await dial(`ws://127.0.0.1:${port}/websocket?client=bob`, { cookie: "sid=alice" })).toBe(
      "open",
    );
    expect(starts).toEqual(["alice"]);
  });

  test("credentials: the session runs on the IDENTITY's keys, looked up by the gate's client", async () => {
    const asked: string[] = [];
    const { port, starts, keys } = await start(cookieGate, async (client) => {
      asked.push(client);
      return { keys: { ASSEMBLYAI_API_KEY: `key-of-${client}` } };
    });
    expect(await dial(`ws://127.0.0.1:${port}/websocket?client=bob`, { cookie: "sid=alice" })).toBe(
      "open",
    );
    expect(asked).toEqual(["alice"]);
    expect(starts).toEqual(["alice"]);
    expect(keys).toEqual([{ keys: { ASSEMBLYAI_API_KEY: "key-of-alice" } }]);
  });

  test("credentials: none answered runs the session on the server's own keys", async () => {
    const { port, keys } = await start(cookieGate, () => undefined);
    expect(await dial(`ws://127.0.0.1:${port}/websocket`, { cookie: "sid=alice" })).toBe("open");
    expect(keys).toEqual([undefined]);
  });

  test("credentials: a refusal reaches the session start, which refuses it with the reason", async () => {
    const { port, keys } = await start(cookieGate, () => ({ refuse: "sign in again" }));
    expect(await dial(`ws://127.0.0.1:${port}/websocket`, { cookie: "sid=alice" })).toBe("open");
    expect(keys).toEqual([{ refuse: "sign in again" }]);
  });

  test("credentials: a non-provider name, a bad shape or a throw refuses before the handshake", async () => {
    for (const lookup of [
      () => ({ keys: { DATABASE_URL: "postgres://elsewhere" } }),
      // A bare record — the shape before `{ keys }` — is not an answer.
      () => JSON.parse(`{"ASSEMBLYAI_API_KEY":"k"}`),
      () => Promise.reject(new Error("store down")),
    ] satisfies ServerCredentials[]) {
      const { port, starts } = await start(cookieGate, lookup);
      // Destroyed, never answered: no handshake, and no status to read.
      expect(await dial(`ws://127.0.0.1:${port}/websocket`, { cookie: "sid=alice" })).toBe(0);
      expect(starts).toEqual([]);
      await server?.close();
      server = undefined;
    }
  });

  test("a runtime with per-client credentials is refused without a gate", () => {
    // `?client=` is caller-chosen without a gate, and both a session's keys and
    // its runs' client come from it.
    const runtime = createRuntime({
      agent: makeAgent(),
      env: {},
      credentials: () => undefined,
    });
    expect(() => createServerForRuntime({ runtime, logger: silentLogger })).toThrow(
      /requires a `gate`/,
    );
    expect(() =>
      createServerForRuntime({ runtime, logger: silentLogger, gate: cookieGate }),
    ).not.toThrow();
  });

  test("a non-canonical upgrade is refused 400 on the wire", async () => {
    const { port } = await start();
    expect(await dial(`ws://127.0.0.1:${port}/inbox%2f..?client=x`, { cookie: "sid=alice" })).toBe(
      400,
    );
  });

  test("expose ['phone']: the voice socket and the page are 404 on the wire", async () => {
    const runtime: SessionRuntime = { startSession: vi.fn(), shutdown: async () => undefined };
    server = createServerForRuntime({ runtime, logger: silentLogger, expose: ["phone"] });
    await server.listen(0);
    const port = server.port as number;
    expect((await raw(port, "/")).status).toBe(404);
    expect((await raw(port, "/health")).status).toBe(200);
    expect(await dial(`ws://127.0.0.1:${port}/websocket`)).toBe(404);
    expect(runtime.startSession).not.toHaveBeenCalled();
  });
});

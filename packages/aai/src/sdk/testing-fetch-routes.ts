// Copyright 2026 the AAI authors. MIT license.
/**
 * `stubFetchRoutes` — one URL/method router standing in for BOTH fetches a
 * tool or a step can reach, with one log a spec asserts on.
 *
 * A custom tool calls the global `fetch`; a step calls `stepFetch`, which reads
 * a published slot and falls back to the global. A spec of an agent whose tools
 * talk to three services therefore wrote a `vi.stubGlobal("fetch", async (url,
 * init) => { … })` per file — parsing the URL, parsing the body, pushing onto a
 * `calls` array, and branching on host and method — and one downstream agent
 * had nine of them, no two agreeing on what an unexpected request meant. Most
 * answered it `200 {}`, which a tool reads as success.
 *
 * This is that function, written once: routes keyed by where they answer (the
 * key vocabulary `evalNetwork` uses, METHOD prefix included — one matcher,
 * `_route-keys.ts`, serves both), an unmatched
 * request that THROWS by default, and every request recorded with its URL and
 * body already parsed.
 *
 * It is also the one way to COMPOSE several fakes of a step's outside world.
 * Publishing a `stepFetch` replaces, so a flow that calls a model AND fetches a
 * page AND polls a provider installs one fake and routes inside it: a list of
 * handlers (the model's `stubGatewayRoute().route` first, then each leg) is
 * that composition. Template sites that wrote it by hand disagreed on the
 * unmatched case — some threw, some answered 404, some fell through to a second
 * fake — which is why the default here is a throw: a 404 for a request nobody
 * set up reads to the run as a provider that refused, the flow takes its own
 * error path, and the spec passes having tested the wrong branch.
 *
 * @module testing-fetch-routes
 */

import { publishBuiltinFetch, publishedBuiltinFetch } from "./_builtin-fetch-slot.ts";
import {
  parseJsonText,
  parseRouteKey,
  recordFetchRequest,
  routeKeyMatches,
  routeTable,
} from "./_route-keys.ts";
import {
  publishAnsweringStepFetch,
  type StubStepAnswer,
  type StubStepRequest,
  toStepResponse,
} from "./_testing-step-fetch.ts";

/**
 * One request as a route sees it: the recorded request (`url`, `method`,
 * `headers`, `body` — the same fields `stubStepFetch` records) plus the parts a
 * route branches on, already parsed.
 *
 * @sealed
 * @public
 */
export type FetchRouteRequest = StubStepRequest & {
  /** `new URL(url).hostname`. */
  readonly host: string;
  /** `new URL(url).pathname`. */
  readonly pathname: string;
  /** `new URL(url).searchParams` — PostgREST filters, query strings. */
  readonly searchParams: URLSearchParams;
  /** The body parsed as JSON when it parses; `undefined` otherwise (and for none). */
  readonly json: unknown;
};

/**
 * A route: answers a request with a `Response` or the `{ status, body, headers }`
 * shorthand `stubStepFetch` takes — or `undefined` to DECLINE, leaving it to
 * the next route (in a list) or to {@link FetchRoutesOptions.unmatched}.
 *
 * `stubGatewayRoute().route` is one, so a model leg sits in a list beside a
 * spec's own.
 *
 * @public
 */
export type FetchRouteHandler = (
  request: FetchRouteRequest,
) => StubStepAnswer | undefined | Promise<StubStepAnswer | undefined>;

/**
 * Routes by where they answer. A key is an optional METHOD, then one of:
 *
 * - a HOST — `"api.mem0.ai"` — matching that hostname exactly;
 * - a WILDCARD host — `"*.example"` — matching any subdomain of it;
 * - a URL PREFIX — `"https://api.mem0.ai/v3/memories/"` — matching any URL that
 *   starts with it.
 *
 * So `"POST textbelt.com"` answers only a POST. The most specific key answers:
 * a URL prefix (longest first), then an exact host, then a wildcard (longest
 * first); a METHOD-qualified key beats the same key without one. A value is a
 * {@link FetchRouteHandler}, or a fixed answer given to every request it
 * matches.
 *
 * @public
 */
export type FetchRouteTable = Readonly<Record<string, FetchRouteHandler | StubStepAnswer>>;

/**
 * What {@link stubFetchRoutes} may be told.
 *
 * @input
 * @public
 */
export type FetchRoutesOptions = {
  /**
   * What a request no route answers means.
   *
   * - `"throw"` (the default) — a finding: the fetch rejects naming the method
   *   and URL, the way an unreachable host does, and the request is logged
   *   with `outcome: "unmatched"`. An invented `200 {}` reads to a tool as
   *   success, so the spec would pass having tested the wrong branch.
   * - `"notFound"` — a real 404, for a spec whose subject is one.
   * - `"passthrough"` — the REAL network. Rarely right in a unit test.
   */
  unmatched?: "throw" | "notFound" | "passthrough" | undefined;
  /**
   * URLs that reach the REAL network before any route is consulted, tested
   * against the full URL — e.g. `/^https:\/\/[^/]*assemblyai\.com\//` for a
   * live model's own traffic.
   */
  passThrough?: RegExp | undefined;
  /**
   * Publish the router as the step fetch too (the default), so a step's
   * `stepFetch` lands in the same routes and the same log as a tool's
   * `fetch`. Pass `false` for a spec that installs its own step fetch.
   */
  stepFetch?: boolean | undefined;
  /**
   * Install the router as the global `fetch` too (the default) — and as the
   * fetch `@alexkroman1/aai/tools` (`fetchJson`, `visitWebpage`, `webSearch`)
   * and the network builtins use, which never read the global, so a tool
   * calling `fetchJson` lands in the same routes as one calling `fetch`. Pass
   * `false` to route ONLY the step fetch and leave both untouched — for an
   * eval whose live mode sends the voice model's own traffic over the global
   * while its steps stay scripted.
   */
  globalFetch?: boolean | undefined;
};

/**
 * One request the router saw, whatever became of it.
 *
 * @sealed
 * @public
 */
export type FetchRouteHit = FetchRouteRequest & {
  /** Answered by a route, sent to the real network, or answered by nothing. */
  readonly outcome: "routed" | "passthrough" | "unmatched" | (string & {});
  /** The table key that answered it (a list's routes have none). */
  readonly route?: string | undefined;
  /** Which fetch it arrived through. */
  readonly via: "fetch" | "stepFetch" | (string & {});
  /** The response's status, for a request that got one. */
  readonly status?: number | undefined;
};

/**
 * What {@link stubFetchRoutes} returns.
 *
 * @sealed
 * @public
 */
export type StubFetchRoutes = {
  /** Every request, in order, including passed-through and unmatched ones. */
  readonly hits: FetchRouteHit[];
  /**
   * The hits a filter selects: a string matched the way a route KEY is
   * (`"POST supabase.test"`, `"*.example"`), a `RegExp` tested against the URL.
   */
  to(filter: string | RegExp): FetchRouteHit[];
  /** The router as a `fetch`, for code handed one explicitly. */
  readonly fetch: typeof globalThis.fetch;
  /** Put the global `fetch` back and unpublish the step fetch. */
  restore(): void;
};

/**
 * A recorded step request as a route sees it — the URL's parts and the JSON
 * body decoded. Shared with `installStubWorld`, which hands a `pages` handler
 * the request a transcription fake's `otherwise` was given.
 *
 * @internal
 */
export function toRouteRequest(recorded: StubStepRequest): FetchRouteRequest {
  const url = new URL(recorded.url);
  const { body } = recorded;
  const text =
    body === undefined || typeof body === "string" ? body : new TextDecoder().decode(body);
  return {
    ...recorded,
    host: url.hostname,
    pathname: url.pathname,
    searchParams: url.searchParams,
    // A form body or plain text: `json` stays undefined, `body` has it.
    json: parseJsonText(text)?.json,
  };
}

/** Record a GLOBAL fetch call the way `recordRequest` records a step's. */
async function recordGlobal(request: Request): Promise<StubStepRequest> {
  const { url, method, headers, text } = await recordFetchRequest(request);
  return { url, method, headers, body: text };
}

/**
 * A table's value as a handler: a handler is itself; a fixed answer is given
 * to every request it is asked, a `Response` CLONED per request — a body is
 * read once, and the second request would otherwise find it consumed.
 *
 * @public
 */
export function routeHandlerOf(value: FetchRouteHandler | StubStepAnswer): FetchRouteHandler {
  if (typeof value === "function") return value;
  return () => (value instanceof Response ? value.clone() : value);
}

/** The ordered candidate handlers for a request, most specific first. */
type Resolver = (request: FetchRouteRequest) => { route?: string; handler: FetchRouteHandler }[];

function resolverFor(routes: FetchRouteTable | readonly FetchRouteHandler[]): Resolver {
  if (Array.isArray(routes)) {
    const list = routes as readonly FetchRouteHandler[];
    return () => list.map((handler) => ({ handler }));
  }
  const table = routeTable(routes as FetchRouteTable);
  return (request) =>
    table.match(request.method, new URL(request.url)).map(({ key, value }) => ({
      route: key,
      handler: routeHandlerOf(value),
    }));
}

/**
 * `routes` as ONE handler — a table matched by specificity, a list tried in
 * order — that DECLINES (`undefined`) a request no route answers, so it can be
 * one leg of a list or the `otherwise` of another fake. The same matching
 * {@link stubFetchRoutes} does, without installing anything.
 *
 * @public
 */
export function routeOf(routes: FetchRouteTable | readonly FetchRouteHandler[]): FetchRouteHandler {
  const resolve = resolverFor(routes);
  return async (request) => {
    for (const { handler } of resolve(request)) {
      const answered = await handler(request);
      if (answered !== undefined) return answered;
    }
  };
}

/**
 * Install one router as the global `fetch` (and, by default, the published
 * step fetch), and return its log. Call `restore` when the test ends — in a
 * vitest spec, `onTestFinished(net.restore)` right after the call.
 *
 * @example
 * ```ts
 * import { stubFetchRoutes } from "@alexkroman1/aai/testing";
 *
 * const net = stubFetchRoutes({
 *   "GET supabase.test": (req) => ({ body: req.searchParams.get("id") ? [{ id: 1 }] : [] }),
 *   "POST supabase.test": { status: 201 },
 *   "https://api.mem0.ai/v3/memories/": { body: { results: [] } },
 * });
 * await fetch("https://supabase.test/rest/v1/calls", { method: "POST", body: "{}" });
 * console.log(net.to("POST supabase.test").length); // 1
 * net.restore();
 * ```
 *
 * @param routes - A {@link FetchRouteTable}, or a list of handlers tried in
 *   order (the first that answers wins, and later ones are not consulted; a
 *   handler that throws is left alone). A catch-all leg goes LAST in a list.
 * @public
 */
export function stubFetchRoutes(
  routes: FetchRouteTable | readonly FetchRouteHandler[],
  options: FetchRoutesOptions = {},
): StubFetchRoutes {
  const hits: FetchRouteHit[] = [];
  const resolve = resolverFor(routes);
  const unmatched = options.unmatched ?? "throw";
  const { fetch: original } = globalThis;

  async function dispatch(
    recorded: StubStepRequest,
    via: FetchRouteHit["via"],
    real: () => Promise<Response>,
  ): Promise<Response> {
    const request = toRouteRequest(recorded);
    const passedThrough = async (): Promise<Response> => {
      const response = await real();
      hits.push({ ...request, via, outcome: "passthrough", status: response.status });
      return response;
    };
    if (options.passThrough?.test(request.url)) return passedThrough();
    for (const { route, handler } of resolve(request)) {
      const answered = await handler(request);
      if (answered === undefined) continue;
      const response = toStepResponse(answered);
      hits.push({ ...request, via, outcome: "routed", route, status: response.status });
      return response;
    }
    if (unmatched === "passthrough") return passedThrough();
    if (unmatched === "notFound") {
      hits.push({ ...request, via, outcome: "unmatched", status: 404 });
      return toStepResponse({ status: 404, body: { error: `no fetch route for ${request.url}` } });
    }
    hits.push({ ...request, via, outcome: "unmatched" });
    // A TypeError, as an unreachable host's fetch rejects; naming the method
    // and URL answers the question this always raises: which route is missing.
    throw new TypeError(`no fetch route for ${request.method} ${request.url}`);
  }

  const routed = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    return dispatch(await recordGlobal(request), "fetch", () => original(request));
  }) as typeof globalThis.fetch;

  const ownsGlobal = options.globalFetch ?? true;
  // The builtins' fetch beside the global: `fetchJson` dials undici directly
  // and would otherwise skip every route here (`_builtin-fetch-slot.ts`).
  const priorBuiltin = publishedBuiltinFetch();
  if (ownsGlobal) {
    globalThis.fetch = routed;
    publishBuiltinFetch(routed);
  }
  const unpublishStep =
    (options.stepFetch ?? true)
      ? publishAnsweringStepFetch((recorded) =>
          dispatch(recorded, "stepFetch", () =>
            original(recorded.url, {
              method: recorded.method,
              headers: recorded.headers,
              ...(recorded.body === undefined
                ? {}
                : { body: recorded.body as string | Uint8Array<ArrayBuffer> }),
            }),
          ),
        )
      : undefined;

  return {
    hits,
    to(filter) {
      if (typeof filter !== "string") return hits.filter((hit) => filter.test(hit.url));
      const key = parseRouteKey(filter);
      return hits.filter((hit) => routeKeyMatches(key, hit.method, new URL(hit.url)));
    },
    fetch: routed,
    restore() {
      // Only if it is still ours: a later stub replaced it and owns putting
      // the global back.
      if (ownsGlobal && globalThis.fetch === routed) globalThis.fetch = original;
      if (ownsGlobal && publishedBuiltinFetch() === routed) publishBuiltinFetch(priorBuiltin);
      unpublishStep?.();
    },
  };
}

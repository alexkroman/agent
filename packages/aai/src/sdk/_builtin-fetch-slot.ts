// Copyright 2026 the AAI authors. MIT license.
/**
 * The fetch a TEST harness hands the builtins and `@alexkroman1/aai/tools`.
 *
 * `fetchJson`, `visitWebpage`, `webSearch` and every network builtin dial
 * undici's own `fetch` through the SSRF screen (`host/ssrf.ts`'s
 * `builtinFetch`), never `globalThis.fetch` — deliberately, so a swapped global
 * cannot become an SSRF opt-out in production. The cost was that a test could
 * not see those requests at all: `stubFetchRoutes` and an eval's `evalNetwork`
 * both replace the GLOBAL, so a custom tool calling `fetchJson` resolved the
 * real host's DNS and reached the real network from inside a unit spec or a
 * scripted eval, and no fake could answer it.
 *
 * So a harness PUBLISHES its router here, and `builtinFetch()` answers it while
 * it is published. Nothing in production publishes it. It is not a security
 * seam: an agent's own code already has the global `fetch` with open egress
 * (the container is the boundary, `packages/aai-server/CLAUDE.md`), and the
 * screen exists to keep a MODEL-chosen URL off the developer's network, which a
 * test fake does by never reaching a network at all.
 *
 * A registered slot rather than a module-level `let`, because the publisher
 * (`aai-runtime`'s eval harness) and the reader (the agent bundle's inlined SDK)
 * can be two copies of this package — `_boundary.ts`.
 *
 * @module
 * @internal
 */

import { globalSlot } from "./_boundary.ts";

const BUILTIN_FETCH_SLOT = globalSlot<typeof globalThis.fetch>("builtinFetch");

/**
 * Publish a test fetch for the builtins and `/tools`; `undefined` unpublishes.
 *
 * @internal
 */
export function publishBuiltinFetch(fetchFn: typeof globalThis.fetch | undefined): void {
  BUILTIN_FETCH_SLOT.set(fetchFn);
}

/**
 * The published test fetch, or `undefined` — which is every production process.
 *
 * @internal
 */
export function publishedBuiltinFetch(): typeof globalThis.fetch | undefined {
  return BUILTIN_FETCH_SLOT.get();
}

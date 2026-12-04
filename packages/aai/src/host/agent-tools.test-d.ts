// Copyright 2026 the AAI authors. MIT license.
/**
 * `webSearch` and `visitWebpage` answer shapes the SDK's own builtins write, so
 * they are typed with them — `WebSearchHit[]` and `WebPage` — and take no type
 * parameter. Pinned because both were once `T = UntypedJsonBody`
 * (`Record<string, any>`), which let `(await webSearch(q)).results` compile on
 * what is really a top-level ARRAY: `research-planner-agent` read `.results`,
 * got `undefined`, and answered "No results." for every successful search.
 *
 * `fetchJson` stays generic — it alone answers someone else's JSON.
 */

import { expectTypeOf, test } from "vitest";
import type { ToolFailure } from "../sdk/utils.ts";
import {
  type FetchJsonOptions,
  fetchJson,
  type UntypedJsonBody,
  visitWebpage,
  type WebPage,
  type WebSearchHit,
  webSearch,
} from "./tools-barrel.ts";

test("webSearch answers an array of hits, or a failure", () => {
  expectTypeOf(webSearch("x")).resolves.toEqualTypeOf<WebSearchHit[] | ToolFailure>();
  expectTypeOf<WebSearchHit>().toEqualTypeOf<{
    title: string;
    url: string;
    description: string;
  }>();
});

test("visitWebpage answers one page, or a failure", () => {
  expectTypeOf(visitWebpage("https://example.com")).resolves.toEqualTypeOf<WebPage | ToolFailure>();
  expectTypeOf<WebPage["url"]>().toEqualTypeOf<string>();
  expectTypeOf<WebPage["content"]>().toEqualTypeOf<string>();
});

test("reading `.results` off a search is a compile error, narrowed or not", () => {
  // The answer is an array (or a ToolFailure), never `{ results }`.
  expectTypeOf<WebSearchHit[] | ToolFailure>().not.toHaveProperty("results");
  expectTypeOf<WebSearchHit[]>().not.toHaveProperty("results");
});

test("a guessed page field is a compile error once narrowed", () => {
  expectTypeOf<WebPage>().toHaveProperty("content").toEqualTypeOf<string>();
  // The page is `{ url, content }`; there is no `text`.
  expectTypeOf<WebPage>().not.toHaveProperty("text");
});

test("neither takes a type parameter; fetchJson still does", () => {
  // A generic signature is not equal to these non-generic ones, so a type
  // parameter coming back (the result shape is the SDK's, not the caller's)
  // fails here.
  expectTypeOf(webSearch).toEqualTypeOf<
    (...args: Parameters<typeof webSearch>) => Promise<WebSearchHit[] | ToolFailure>
  >();
  expectTypeOf(visitWebpage).toEqualTypeOf<
    (...args: Parameters<typeof visitWebpage>) => Promise<WebPage | ToolFailure>
  >();
  expectTypeOf(fetchJson<{ price: number }>("https://x")).resolves.toEqualTypeOf<
    { price: number } | ToolFailure
  >();
  expectTypeOf(fetchJson("https://x")).resolves.toEqualTypeOf<UntypedJsonBody | ToolFailure>();
  expectTypeOf<FetchJsonOptions>().toHaveProperty("method");
});

test("a seam can be typed `typeof webSearch` instead of restating the shape", () => {
  type Seam = { webSearch: typeof webSearch; visitWebpage: typeof visitWebpage };
  expectTypeOf<Awaited<ReturnType<Seam["webSearch"]>>>().toEqualTypeOf<
    WebSearchHit[] | ToolFailure
  >();
});

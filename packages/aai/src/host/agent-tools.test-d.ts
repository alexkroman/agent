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
import { isToolFailure } from "../sdk/utils.ts";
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

test("reading `.results` off a search is a compile error, narrowed or not", async () => {
  const hits = await webSearch("x");
  // @ts-expect-error — the answer is an array (or a ToolFailure), not `{ results }`.
  void hits.results;
  if (isToolFailure(hits)) return;
  // @ts-expect-error — still an array after the narrowing.
  void hits.results;
  expectTypeOf(hits).toEqualTypeOf<WebSearchHit[]>();
});

test("a guessed page field is a compile error once narrowed", async () => {
  const page = await visitWebpage("https://example.com");
  if (isToolFailure(page)) return;
  expectTypeOf(page.content).toEqualTypeOf<string>();
  // @ts-expect-error — the page is `{ url, content }`; there is no `text`.
  void page.text;
});

test("neither takes a type parameter; fetchJson still does", () => {
  // @ts-expect-error — the result shape is the SDK's, not the caller's.
  void webSearch<{ results: string[] }>("x");
  // @ts-expect-error — likewise.
  void visitWebpage<string>("https://example.com");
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

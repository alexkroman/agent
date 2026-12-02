// Copyright 2026 the AAI authors. MIT license.
/**
 * Type-level contract for the four `aai-ui` hooks a custom client is written
 * against. All four are generic, all four are typed BY THE CALLER, and every
 * one of them was unpinned — the root guide claimed `aai-ui` (`.`) had
 * type-level coverage and no `.test-d.ts` existed in this package at all.
 *
 * The reason these need a type test rather than a runtime one: nothing here
 * has runtime behaviour to observe. `useAgentState` is one `useSessionSelector`
 * call over a per-slot selector, and `useToolResult`'s two overloads erase to the same
 * `(...args: unknown[])` implementation. What a consumer actually depends on
 * is the SIGNATURE, and a signature is exactly what a runtime suite cannot
 * assert.
 */

import { type DefaultToolResult, sessionSlot } from "@alexkroman1/aai";
import type { AnyWorkflowDef, WorkflowSummary } from "@alexkroman1/aai/workflow-api";
import { expectTypeOf, test } from "vitest";
import { z } from "zod";
import type { TestWorkflow } from "./_workflow-test-defs.ts";
import type { FormValues } from "./components/form-types.ts";
import type { WorkflowFieldsProps } from "./components/workflow-fields.tsx";
import { WorkflowFields } from "./components/workflow-fields.tsx";
import { useSessionSelector } from "./context.ts";
import {
  selectAgentState,
  type UndeclaredEvent,
  useAgentState,
  useEvent,
  useToolCallStart,
  useToolResult,
} from "./hooks.ts";
import type { AgentStateFrame, BrowserSession, browserSessionBrand } from "./session/index.ts";
import type { ChatMessage, ToolCallInfo } from "./types.ts";
import { type ConversationItem, useConversation } from "./use-conversation.ts";
import { useDownloadUrl } from "./use-download-url.ts";
import { useWorkflowSubmit } from "./use-workflow-form.ts";
import { type UseWorkflowRunsResult, useWorkflowRuns } from "./use-workflow-runs.ts";
import { useWorkflowStream, type WorkflowStreamSubmission } from "./use-workflow-stream.ts";
import type { WorkflowDefOf, WorkflowNameOf } from "./workflow-def-types.ts";
import type { WorkflowSubmissionOf } from "./workflow-submission.ts";

type Quote = { symbol: string; price: number };

test("useToolResult passes the caller's type through both overloads", () => {
  // Filtered by tool name: the callback sees the result and the call.
  useToolResult<Quote>("get_quote", (result, toolCall) => {
    expectTypeOf(result).toEqualTypeOf<Quote>();
    expectTypeOf(toolCall).toEqualTypeOf<ToolCallInfo>();
  });

  // Unfiltered: the tool name leads, so a client can switch on it.
  useToolResult<Quote>((name, result, toolCall) => {
    expectTypeOf(name).toEqualTypeOf<string>();
    expectTypeOf(result).toEqualTypeOf<Quote>();
    expectTypeOf(toolCall).toEqualTypeOf<ToolCallInfo>();
  });
});

/**
 * This pin USED to read "an un-parameterized tool result stays `any`,
 * deliberately", and it is deliberately inverted rather than deleted.
 *
 * The `DefaultToolResult` half is unchanged and still pinned below: a tool
 * result at REST is the author's own return value round-tripped through JSON,
 * the framework cannot know its shape, and a strict type there made reading
 * one field a compile error in a client that runs correctly — which
 * `aai build`'s typecheck then refused to publish. That argument is about the
 * SDK's type and it still holds.
 *
 * What it never covered is this hook's DEFAULT. The return type is inferred
 * exactly once, at `tool()`, and `useToolResult` is the single place a client
 * reads it — so defaulting to `any` threw the inference away at the one call
 * site that wanted it, and `useToolResult("get_order", (r) => r.a.b.c.d.e)`
 * reported nothing at all. The default is `unknown` now. An untyped read is a
 * compile error, which is the point; the two ways to fix it are a hand-written
 * shape (`useToolResult<Quote>`) or the tool's own, reached through a
 * TYPE-ONLY import so the browser bundle is untouched
 * (`useToolResult<InferToolOutput<typeof getOrder>>`).
 *
 * Cost, measured before landing: zero template clients call this hook, and the
 * two doc examples in `hooks.ts` both survive (`JSON.stringify` takes
 * `unknown`).
 */
test("an un-parameterized tool result is `unknown`, not `any`", () => {
  // The SDK's type is untouched — this is the half of the old pin that still
  // says what it said.
  expectTypeOf<DefaultToolResult>().toBeAny();

  useToolResult("get_quote", (result) => {
    expectTypeOf(result).toEqualTypeOf<unknown>();
    expectTypeOf(result).not.toBeAny();
  });
  useToolResult((name, result) => {
    expectTypeOf(name).toEqualTypeOf<string>();
    expectTypeOf(result).toEqualTypeOf<unknown>();
    expectTypeOf(result).not.toBeAny();
  });
});

test("useAgentState() is the whole keyed frame, or null", () => {
  // Nullable on purpose: nothing has been pushed before the first tool call,
  // and a UI has to render that moment.
  expectTypeOf(useAgentState()).toEqualTypeOf<AgentStateFrame | null>();
});

test("useAgentState(slot) is that slot's value, typed by the caller, or null", () => {
  expectTypeOf(useAgentState<{ cart: string[] }>("cart")).toEqualTypeOf<{
    cart: string[];
  } | null>();
  // The deliberate `any` default, as for `useToolResult`.
  expectTypeOf(useAgentState("cart")).toBeAny();
});

test("useAgentState(slot, fallback) drops the null", () => {
  // A client that supplies the empty view needs no branch for the
  // pre-first-tool-call frame, so the `null` must be gone from the type.
  expectTypeOf(useAgentState("cart", { cart: [] as string[] })).toEqualTypeOf<{
    cart: string[];
  }>();
});

test("selectAgentState is a useSessionSelector selector for one slot", () => {
  const select = selectAgentState<{ count: number }>("cart");
  expectTypeOf(useSessionSelector(select)).toEqualTypeOf<{ count: number } | undefined>();
});

test("useAgentState infers its type from a slot projection", () => {
  // The overload's whole reason to exist: the projection's return type IS the
  // state's type, so a caller passing one restates nothing. A type argument
  // here would mean the round-trip is still hand-wired.
  const cartProjection = sessionSlot("cart", () => ({ items: [] as string[] }), {
    view: (cart) => ({ count: cart.items.length }),
  }).projected;

  expectTypeOf(useAgentState(cartProjection)).toEqualTypeOf<{ count: number }>();
  // And the `null` is gone, for the same reason the `fallback` overload drops
  // it: a projection always yields a frame.
  expectTypeOf(useAgentState(cartProjection)).not.toEqualTypeOf<{ count: number } | null>();
});

test("useEvent types the event payload, defaulting to unknown", () => {
  // An undeclared event's assertion is the callback's own annotation.
  useEvent("quote", (data: Quote) => {
    expectTypeOf(data).toEqualTypeOf<Quote>();
  });
  // No type argument means `unknown` — NOT `any`. The asymmetry with
  // `useToolResult` above is intentional: an event payload is whatever the
  // tool passed to `ctx.send(event, data)`, which is declared `unknown` on the
  // sending side too, so there is no author-known shape being hidden.
  useEvent("quote", (data) => {
    expectTypeOf(data).toEqualTypeOf<unknown>();
  });
});

test("useToolCallStart carries the call through both overloads", () => {
  // The parameter is no longer spelled `ToolCallInfo` — it is that type with
  // `args` swapped for the hook's own type parameter — so the pin is on the
  // fields rather than on the whole type. Everything a caller reads off a
  // pending call is still there and still says what it said.
  useToolCallStart("get_quote", (toolCall) => {
    expectTypeOf(toolCall).toExtend<ToolCallInfo>();
    expectTypeOf(toolCall.callId).toEqualTypeOf<string>();
    expectTypeOf(toolCall.status).toEqualTypeOf<"pending" | "done" | (string & {})>();
    expectTypeOf(toolCall.seq).toEqualTypeOf<number>();
    expectTypeOf(toolCall.afterMessageId).toEqualTypeOf<number>();
  });
  useToolCallStart((toolCall) => {
    expectTypeOf(toolCall).toExtend<ToolCallInfo>();
    expectTypeOf(toolCall.name).toEqualTypeOf<string>();
  });
});

/**
 * The DEFAULT is still `any`, and that half of the old pin is unchanged — it
 * is `ToolCallInfo["args"]`, i.e. `Record<string, any>`, which is a property
 * of that type rather than a choice this hook makes. Tightening it belongs in
 * `types.ts` and is breaking for every untyped client (`entertainment-picks-agent`'s
 * `String(tc.args.mood)` is the in-repo instance).
 *
 * What changed is that there is now a way to opt IN. `useToolCallStart` had no
 * type parameter at all, so `c.args.totally_made_up_field.nested.deeper`
 * type-checked and nothing a client could write would have caught it. The
 * escape hatch `ToolCallInfo.args` recommends in its own doc — `args as
 * { url: string }` — is what this replaces.
 */
test("a tool call's args are `any` by default and typed on request", () => {
  useToolCallStart("fetch_json", (toolCall) => {
    expectTypeOf(toolCall.args.url).toBeAny();
  });

  useToolCallStart<{ url: string; retries?: number }>("fetch_json", (toolCall) => {
    expectTypeOf(toolCall.args.url).toEqualTypeOf<string>();
    expectTypeOf(toolCall.args.retries).toEqualTypeOf<number | undefined>();
    // The rest of the call is untouched by the type argument.
    expectTypeOf(toolCall.callId).toEqualTypeOf<string>();
    expectTypeOf(toolCall.name).toEqualTypeOf<string>();
  });

  // Unfiltered too, for a page that switches on `name` and narrows itself.
  useToolCallStart<{ query: string }>((toolCall) => {
    expectTypeOf(toolCall.args.query).toEqualTypeOf<string>();
  });
});

/**
 * `useConversation`'s item type is a DISCRIMINATED union, and that is the whole
 * ergonomic promise: a custom renderer writes one `kind` check and the other
 * member's field is gone. Widening it to `{ kind: string; message?: … }` — the
 * shape it would take if the two arms were merged for convenience — compiles at
 * every call site and silently makes both fields optional, which is exactly the
 * regression a runtime test cannot see.
 */
test("a conversation item narrows on `kind`, with no optional fields to guard", () => {
  const { items, streaming, transcript, thinking } = useConversation();
  expectTypeOf(items).toEqualTypeOf<readonly ConversationItem[]>();
  // `null` between turns rather than `""`, which is the transcript's convention
  // and deliberately NOT this one — an agent that has said nothing is silent.
  expectTypeOf(streaming).toEqualTypeOf<string | null>();
  expectTypeOf(thinking).toEqualTypeOf<boolean>();
  expectTypeOf(transcript.speaking).toEqualTypeOf<boolean>();
  expectTypeOf(transcript.partial).toEqualTypeOf<string | null>();

  // Extracted rather than narrowed by an `if`: a conditional `expect` is
  // exactly as strong here (both arms are types, not runtime paths) and it is
  // what `noConditionalExpect` asks for.
  type MessageItem = Extract<ConversationItem, { kind: "message" }>;
  type ToolItem = Extract<ConversationItem, { kind: "tool" }>;
  expectTypeOf<MessageItem["message"]>().toEqualTypeOf<ChatMessage>();
  expectTypeOf<ToolItem["toolCall"]>().toEqualTypeOf<ToolCallInfo>();
  // Each arm carries ONE payload field, so a renderer that checked `kind` never
  // has an optional to guard. Widening the union into a single member with two
  // optional fields — the shape a convenience merge produces — fails here.
  expectTypeOf<MessageItem>().not.toHaveProperty("toolCall");
  expectTypeOf<ToolItem>().not.toHaveProperty("message");
});

/**
 * `pending` is REQUIRED and the other two are not, which is the distinction the
 * hook exists to restore: both templates faked it as "neither url nor error",
 * which reads a download in flight and no id at all as the same state.
 */
test("useDownloadUrl reports pending unconditionally and the rest optionally", () => {
  const result = useDownloadUrl(undefined);
  expectTypeOf(result.pending).toEqualTypeOf<boolean>();
  expectTypeOf(result.url).toEqualTypeOf<string | undefined>();
  expectTypeOf(result.error).toEqualTypeOf<string | undefined>();
});

/**
 * The workflow hooks are typed by the DEF, which types BOTH halves.
 *
 * They used to take the output type alone, and the asymmetry was the bug: a
 * page already wrote `WorkflowOutputOf<typeof digest>` for the output while
 * `submit` took `unknown`, so `submit({ ur1: 42 })` compiled and arrived as a
 * 400 in the browser.
 *
 * The DEF-typed half is proved by the six workflow templates, which typecheck
 * against a real `workflow({ input: z.object(…) })` — building one here would
 * need `zod` (not a dependency of this package) or `StandardSchemaV1` (on
 * `/host-internal`, which a browser package may not import). A/B'd on
 * `link-digest-workflow`: reintroducing `submit({ ur1: 42 })` fails with `TS2353: 'ur1'
 * does not exist in type '{ url: string; }'`.
 *
 * There is no untyped fallback: the def is REQUIRED, so an un-parameterized
 * call does not compile. That is deliberate — the fallback was the last way to
 * get an untyped `submit` back, and an escape hatch nobody needs is one
 * somebody uses. A workflow that declares no input schema gets `submit(): void`
 * rather than an unusable `never` parameter, which `SubmitInputOf` is what
 * makes true.
 */
test("submitForm is the door for DOM-scraped values, and stays loose on purpose", () => {
  // `FormValues` is `Record<string, unknown>` read off the elements at submit
  // time, so the shape is not knowable here and the SERVER validates it against
  // the workflow's schema. Tightening this would be a lie.
  const submission = useWorkflowSubmit("digest");
  expectTypeOf(submission.submitForm).parameter(0).toEqualTypeOf<FormValues>();
});

test("BrowserSession is sealed: every member but the brand is not one", () => {
  // `browserSessionBrand` is type-only, so a hand-written session double cannot
  // satisfy the type — only `createBrowserSession` mints one.
  expectTypeOf<Omit<BrowserSession, typeof browserSessionBrand>>().not.toExtend<BrowserSession>();
  expectTypeOf<BrowserSession>().toExtend<Omit<BrowserSession, typeof browserSessionBrand>>();
});

/**
 * The AGENT form of the workflow hooks: `useWorkflowSubmit<typeof agentDef>(
 * "digest")` reads the def off the agent's `workflows` map, so the NAME is a
 * checked literal and the input/output come from the def under it. The def
 * form is untouched — an explicit def type param still works, and a type with
 * no `workflows` map is declined by the agent overload rather than matched.
 */
type Digest = TestWorkflow<{ url: string }, { title: string }>;
type Recap = TestWorkflow<{ sessionId: string }, { summary: string }>;
type OneApp = { name: string; workflows: { digest: Digest } };
type TwoApp = { name: string; workflows: { digest: Digest; recap: Recap } };
/** What `agent({ name })` / `workflowApp({ name })` answer: the EMPTY map, optional. */
type NoneApp = { name: string; workflows?: Record<never, never> };

test("the readings over an agent: its names, and the def under one", () => {
  expectTypeOf<WorkflowNameOf<TwoApp>>().toEqualTypeOf<"digest" | "recap">();
  expectTypeOf<WorkflowDefOf<TwoApp, "recap">>().toEqualTypeOf<Recap>();
  // A def, an unrelated object: no names, so the agent overloads decline them.
  expectTypeOf<WorkflowNameOf<Digest>>().toEqualTypeOf<never>();
  expectTypeOf<WorkflowNameOf<Quote>>().toEqualTypeOf<never>();
});

/** The completed run's `output` — the narrowing a page makes with `run.status === "completed"`. */
type OutputOf<Run> = Run extends { status: "completed"; output: infer O } ? O : never;

test("the agent form of the submit hook checks the name and types both halves", () => {
  const one = useWorkflowSubmit<OneApp>("digest");
  expectTypeOf(one.submit).parameter(0).toEqualTypeOf<{ url: string }>();
  expectTypeOf<OutputOf<typeof one.run>>().toEqualTypeOf<{ title: string }>();
  // @ts-expect-error — not a name the agent declares.
  useWorkflowSubmit<OneApp>("digets");
  // Several workflows: the second type argument picks one; without it the
  // halves are the union over all of them.
  const picked = useWorkflowSubmit<TwoApp, "recap">("recap");
  expectTypeOf(picked.submit).parameter(0).toEqualTypeOf<{ sessionId: string }>();
  const either = useWorkflowSubmit<TwoApp>("digest");
  expectTypeOf(either.submit).parameter(0).toEqualTypeOf<{ url: string } | { sessionId: string }>();
  // The def form, unchanged.
  const def = useWorkflowSubmit<Digest>("anything");
  expectTypeOf(def.submit).parameter(0).toEqualTypeOf<{ url: string }>();
  expectTypeOf(def).toEqualTypeOf<WorkflowSubmissionOf<Digest>>();
  expectTypeOf(def.scope).toEqualTypeOf<"tab" | "browser" | "none">();
  expectTypeOf(def.timing.submittedAt).toEqualTypeOf<number | undefined>();
});

/**
 * The ONE mechanism the overload pairs are told apart by, pinned per hook:
 * the agent overload declares `App = never`, so an un-parameterized call has
 * no names to match and lands on the def/output overload; that overload
 * refuses an app by its constraint (`D extends AnyWorkflowDef`) or, where its
 * type argument is an open output (`useWorkflowRuns<R>`), by `WorkflowNameOf<R>`
 * being `never`. Each form has to land on ITS overload and no other — an
 * agent resolving through the def form would type `submit` as `undefined`,
 * and a def resolving through the agent form would 404 on any name.
 */
test("a def and an app each resolve to their own overload, and nothing else", () => {
  // The submit hook: the same submission from either door.
  expectTypeOf(useWorkflowSubmit<Digest>("digest")).toEqualTypeOf<WorkflowSubmissionOf<Digest>>();
  expectTypeOf(useWorkflowSubmit<OneApp>("digest")).toEqualTypeOf<WorkflowSubmissionOf<Digest>>();
  // Un-parameterized: the def form with its constraint, so `submit` is unusable
  // on purpose (`SubmitInputOf<AnyWorkflowDef>` is `undefined`) and `submitForm`
  // is the door — pinned above.
  expectTypeOf(useWorkflowSubmit("digest").submit).parameter(0).toEqualTypeOf<undefined>();

  // The stream hook.
  expectTypeOf(useWorkflowStream<Digest>("digest")).toEqualTypeOf<
    WorkflowStreamSubmission<{ title: string }, { url: string }>
  >();
  expectTypeOf(useWorkflowStream<OneApp>("digest")).toEqualTypeOf<
    WorkflowStreamSubmission<{ title: string }, { url: string }>
  >();

  // The runs hook is typed by the OUTPUT, not the def, so its open type
  // argument is what the name guard reads.
  expectTypeOf(useWorkflowRuns<{ title: string }>("digest")).toEqualTypeOf<
    UseWorkflowRunsResult<{ title: string }>
  >();
  expectTypeOf(useWorkflowRuns<OneApp>("digest")).toEqualTypeOf<
    UseWorkflowRunsResult<{ title: string }>
  >();
  // Un-parameterized: `unknown`, and through the output form — the agent
  // overload's `never` default is what keeps it from taking the call.
  expectTypeOf(useWorkflowRuns("digest")).toEqualTypeOf<UseWorkflowRunsResult<unknown>>();
  expectTypeOf(useWorkflowRuns(undefined)).toEqualTypeOf<UseWorkflowRunsResult<unknown>>();

  // The component: one signature, so the app's names or any string.
  expectTypeOf<WorkflowFieldsProps<OneApp>["workflow"]>().toEqualTypeOf<
    WorkflowSummary | "digest" | undefined
  >();
  expectTypeOf<WorkflowFieldsProps["workflow"]>().toEqualTypeOf<
    WorkflowSummary | string | undefined
  >();
});

/**
 * An app that declares NO workflows (its workflows are `workflows/<name>.ts`
 * files the build discovers, which its type cannot see) declares no NAMES, so
 * the typed form refuses every name on it — it does not fall through to the
 * def/output overload and compile against a string. The failure this pins:
 * `useWorkflowSubmit<typeof agentDef>("typo")` compiled with `run.output`
 * `unknown`. Discovered workflows are reached by the untyped string form.
 */
test("the agent form refuses every name on a def that declares no workflows", () => {
  expectTypeOf<WorkflowNameOf<NoneApp>>().toEqualTypeOf<never>();
  // The submit and stream hooks: the def form's constraint refuses an app.
  expectTypeOf<NoneApp>().not.toExtend<AnyWorkflowDef>();
  // The runs hook: its output form reads the MAP, so an empty map is refused
  // where an output type (no map at all) is not. `Parameters` reads the LAST
  // applicable overload, which for an app is that output form.
  expectTypeOf<Parameters<typeof useWorkflowRuns<NoneApp>>[0]>().toEqualTypeOf<never>();
  // (`useWorkflowRuns<Quote>("quotes")`, the output form over a type with no
  // map, is pinned in the next test.)
  // The component: one signature, so its `workflow` prop takes no name.
  expectTypeOf<WorkflowFieldsProps<NoneApp>["workflow"]>().toEqualTypeOf<
    WorkflowSummary | undefined
  >();
  // Untyped, the discovered workflow is reached by its string name.
  expectTypeOf(useWorkflowSubmit("digest").run).not.toBeNever();
  expectTypeOf(useWorkflowRuns("digest")).toEqualTypeOf<UseWorkflowRunsResult<unknown>>();
});

test("useWorkflowStream, useWorkflowRuns and <WorkflowFields> take the agent form too", () => {
  const stream = useWorkflowStream<OneApp>("digest");
  expectTypeOf(stream.submit).parameter(0).toEqualTypeOf<{ url: string }>();
  // @ts-expect-error — not a name the agent declares.
  useWorkflowStream<OneApp>("recap");
  const runs = useWorkflowRuns<TwoApp, "digest">("digest");
  expectTypeOf<OutputOf<(typeof runs.runs)[number]>>().toEqualTypeOf<{ title: string }>();
  // @ts-expect-error — not a name the agent declares.
  useWorkflowRuns<OneApp>("recap");
  // The output-typed form, unchanged.
  const byOutput = useWorkflowRuns<Quote>("quotes");
  expectTypeOf<OutputOf<(typeof byOutput.runs)[number]>>().toEqualTypeOf<Quote>();
  WorkflowFields<OneApp>({ workflow: "digest" });
  // @ts-expect-error — not a name the agent declares.
  WorkflowFields<OneApp>({ workflow: "recap" });
  // Untyped: any string, as before.
  WorkflowFields({ workflow: "whatever", render: { mustCover: "lines" } });
});

/**
 * `useEvent`'s schema overload against a REAL zod schema (a devDependency
 * only: the parameter is a Standard Schema, so no schema library ships with this
 * package): `data` is the schema's output, and the unchecked form is still
 * there, typed by its assertion.
 */
test("useEvent infers data from a zod schema, and keeps the asserted form", () => {
  const Item = z.object({ sku: z.string(), qty: z.number() });
  useEvent("item_added", Item, (item) => {
    expectTypeOf(item).toEqualTypeOf<{ sku: string; qty: number }>();
  });
  useEvent("item_added", (item: { sku: string }) => {
    expectTypeOf(item).toEqualTypeOf<{ sku: string }>();
  });
  useEvent("item_added", (data) => {
    expectTypeOf(data).toBeUnknown();
  });
});

// A name declared the way an agent declares one for `ctx.send`. Augmenting the
// map here applies to this package's whole type-check, so the name is one no
// other spec uses.
declare module "@alexkroman1/aai" {
  interface ClientEventMap {
    "hooks-test-d.order": { done: number; total: number };
  }
}

/**
 * `useEvent` reads `ClientEventMap`, the declaration that types `ctx.send`: a
 * declared name's `data` is its payload with nothing restated, and a callback
 * annotated with another payload fails rather than landing on the unchecked
 * overload (which refuses declared names).
 */
test("useEvent types a declared event from ClientEventMap, and refuses a wrong payload for it", () => {
  useEvent("hooks-test-d.order", (data) => {
    expectTypeOf(data).toEqualTypeOf<{ done: number; total: number }>();
  });
  const setOrder = (_order: { done: number; total: number } | null) => undefined;
  useEvent("hooks-test-d.order", setOrder);
  expectTypeOf<UndeclaredEvent<"hooks-test-d.order">>().toBeNever();
  // The unchecked overload with BOTH type arguments explicit still refuses the
  // declared name — the name is its first type parameter, so it can never fall
  // back to `string` the way a `T`-first signature did for `useEvent<Wrong>(…)`.
  expectTypeOf<
    Parameters<typeof useEvent<"hooks-test-d.order", { count: string }>>[0]
  >().toBeNever();
  expectTypeOf<UndeclaredEvent<"anything-else">>().toEqualTypeOf<"anything-else">();
});

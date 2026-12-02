// Copyright 2025 the AAI authors. MIT license.

import type { ClientEventMap, StandardSchemaResult, StandardSchemaV1 } from "@alexkroman1/aai";
import { formatSchemaIssues, isThenable } from "@alexkroman1/aai/internal";
import { errorMessage } from "@alexkroman1/aai/utils";
import { useEffect, useRef } from "react";
import { tryParseJSON } from "./_utils.ts";
import { useSessionSelector } from "./context.ts";
import type { ToolCallInfo } from "./types.ts";

export { selectAgentState, useAgentState } from "./agent-state.ts";

type ToolCallCallback = (...args: unknown[]) => void;

/**
 * Per-hook-instance dedup state for tool-call processing.
 *
 * `seq` is a watermark: every tool call with `seq <= watermark` has been fully
 * processed and is never rescanned. `fired` holds the (small, transient) set
 * of call IDs that were processed *ahead* of the watermark — e.g. a later tool
 * call that completed while an earlier one is still pending — and is pruned as
 * the watermark advances past them. This keeps both scan cost and memory
 * bounded by the unprocessed tail instead of the whole capped array.
 */
type ToolCallCursor = { seq: number; fired: Set<string> };

/** Index of the first item whose sequence number is above the watermark (tail scan from the end). */
function tailStart<T>(items: readonly T[], seqOf: (item: T) => number, watermark: number): number {
  let start = items.length;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item || seqOf(item) <= watermark) break;
    start = i;
  }
  return start;
}

/**
 * Process the unprocessed tail of `toolCalls`: fire `onNew` once per item that
 * has settled (per `isSettled`), then advance the watermark past the leading
 * run of settled items. Resets the cursor when the list is empty (session
 * reset), matching the previous seen-set behavior.
 */
function processToolCallTail(
  toolCalls: readonly ToolCallInfo[],
  cursor: ToolCallCursor,
  isSettled: (tc: ToolCallInfo) => boolean,
  onNew: (tc: ToolCallInfo) => void,
): void {
  if (toolCalls.length === 0) {
    cursor.seq = 0;
    cursor.fired.clear();
    return;
  }
  const start = tailStart(toolCalls, (tc) => tc.seq, cursor.seq);
  for (let i = start; i < toolCalls.length; i++) {
    const tc = toolCalls[i];
    if (!(tc && isSettled(tc)) || cursor.fired.has(tc.callId)) continue;
    cursor.fired.add(tc.callId);
    onNew(tc);
  }
  for (let i = start; i < toolCalls.length; i++) {
    const tc = toolCalls[i];
    if (!(tc && isSettled(tc))) break;
    cursor.fired.delete(tc.callId);
    cursor.seq = tc.seq;
  }
}

/**
 * The two `fire` implementations, at module scope so they are stable across
 * renders — which is what lets `useToolCallEffect` name `fire` as a plain
 * dependency instead of holding it in a ref.
 */
const fireResult = (callback: ToolCallCallback, tc: ToolCallInfo, filtered: boolean): void => {
  const parsed = tryParseJSON(tc.result);
  if (filtered) {
    (callback as (r: unknown, tc: ToolCallInfo) => void)(parsed, tc);
  } else {
    (callback as (n: string, r: unknown, tc: ToolCallInfo) => void)(tc.name, parsed, tc);
  }
};

const fireStart = (callback: ToolCallCallback, tc: ToolCallInfo): void => {
  (callback as (tc: ToolCallInfo) => void)(tc);
};

/**
 * Shared scaffold for the tool-call lifecycle hooks: parses the optional
 * `(toolName, callback)` / `(callback)` overload args, dedups by call ID,
 * and invokes `fire` once per tool call reaching `status`.
 */
function useToolCallEffect(
  status: ToolCallInfo["status"],
  args: unknown[],
  fire: (callback: ToolCallCallback, toolCall: ToolCallInfo, filtered: boolean) => void,
): void {
  // The overload is `(toolName, callback)` or `(callback)`, so the first
  // argument decides both — read once rather than type-tested twice.
  const first = args[0];
  const filterName = typeof first === "string" ? first : null;
  const callback = (filterName === null ? first : args[1]) as ToolCallCallback;

  const toolCalls = useSessionSelector((s) => s.toolCalls);
  const cursorRef = useRef<ToolCallCursor>({ seq: 0, fired: new Set<string>() });
  const mountedRef = useRef(false);
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  useEffect(() => {
    const firstRun = !mountedRef.current;
    mountedRef.current = true;
    processToolCallTail(
      toolCalls,
      cursorRef.current,
      // Every tool call is born "pending", so for the start hook insertion
      // itself settles the item; the done hook must wait for completion.
      (tc) => status === "pending" || tc.status === status,
      (tc) => {
        // A new call first observed past `status` still *reached* it — e.g.
        // `tool_call` and `tool_call_done` frames coalescing into one commit
        // must not lose the start event. The exception is the mount pass,
        // where pre-existing settled calls are history, not new events.
        //
        // **It is `useToolCallStart`'s guard alone, and the asymmetry is
        // deliberate.** This line can only fire for a hook whose `isSettled`
        // admits an item whose status is not the one it watches, and only the
        // start hook's does (`status === "pending"` is true for every item, by
        // construction — a tool call is BORN pending, so insertion is what
        // settles it there). `useToolResult` reaches `onNew` only for calls
        // that already read `"done"`, so the condition is false for it every
        // time. A late-mounting component therefore learns nothing about tool
        // calls that STARTED before it, and does receive the results of ones
        // that already completed — which is the right split: a start event is
        // about the moment, a result is a value the UI is being driven from.
        if (tc.status !== status && firstRun) return;
        if (filterName && tc.name !== filterName) return;
        fire(callbackRef.current, tc, filterName !== null);
      },
    );
    // `fire` is a module-level constant at both call sites, so naming it as a
    // dependency is free — which is what makes the ref this used to hold
    // unnecessary.
  }, [toolCalls, filterName, status, fire]);
}

/**
 * Fire a callback when ONE named tool settles, with its parsed JSON result.
 *
 * For new code prefer explicit events — `ctx.send(event, data)` in the tool
 * paired with {@link useEvent} here — over listening to tool results.
 *
 * A component that mounts late still receives the results of calls that
 * already completed, because a result is a value the UI is driven from rather
 * than a moment. Each call fires exactly once per hook instance.
 *
 * @example
 * ```tsx
 * import { useState } from "react";
 * import { useToolResult } from "@alexkroman1/aai-ui";
 *
 * type Quote = { symbol: string; price: number };
 *
 * function QuoteCard() {
 *   const [quote, setQuote] = useState<Quote>();
 *   useToolResult<Quote>("get_quote", (result) => setQuote(result));
 *   return quote ? <p>{quote.symbol}: {quote.price}</p> : null;
 * }
 * ```
 *
 * @typeParam R - The result shape. Defaults to `unknown`, NOT to
 *   `DefaultToolResult` (`any`): the return type is inferred perfectly
 *   at `tool()` and this hook is the one place a client reads it, so an `any`
 *   default threw the whole inference away exactly where it was wanted —
 *   `useToolResult("get_order", (r) => r.a.b.c.d.e)` reported nothing. It is
 *   the tool's own shape that belongs here, and the spelling that costs a
 *   browser bundle nothing is a TYPE-ONLY import of the tool module:
 *   `import type getOrder from "./tools/get_order.ts"` is erased, so
 *   `useToolResult<InferToolOutput<typeof getOrder>>(…)` pulls no host code
 *   into the client graph. `useToolResult<Quote>(…)` against a hand-written
 *   shape is the other spelling. `DefaultToolResult` itself stays `any`
 *   — see `ToolCallInfo.args` for why a value the framework cannot see is
 *   typed that way at REST; the argument does not extend to a call site whose
 *   whole job is to name the shape.
 * @param toolName - Only calls of this tool fire the callback.
 * @param callback - Called with the parsed result and the call itself.
 *
 * @public
 */
export function useToolResult<R = unknown>(
  toolName: string,
  callback: (result: R, toolCall: ToolCallInfo) => void,
): void;
/**
 * Fire a callback when ANY tool call settles — the tool's name is the
 * callback's first argument.
 *
 * The unfiltered form, for a chrome rendering a log of everything the agent
 * did rather than reacting to one tool.
 *
 * @example
 * ```tsx
 * import { useState } from "react";
 * import { useToolResult } from "@alexkroman1/aai-ui";
 *
 * function ToolLog() {
 *   const [lines, setLines] = useState<string[]>([]);
 *   useToolResult((name, result) => {
 *     setLines((prev) => [...prev, `${name}: ${JSON.stringify(result)}`]);
 *   });
 *   return <pre>{lines.join("\n")}</pre>;
 * }
 * ```
 *
 * @typeParam R - The result shape. Defaults to `unknown`, for the reason the
 *   filtered overload's `@typeParam` gives. A log renderer is the one caller
 *   that legitimately wants no shape, and `unknown` is what it should say:
 *   `JSON.stringify(result)` takes it unchanged.
 * @param callback - Called with the tool's name, the parsed result, and the
 * call itself.
 *
 * @public
 */
export function useToolResult<R = unknown>(
  callback: (name: string, result: R, toolCall: ToolCallInfo) => void,
): void;
export function useToolResult(...args: unknown[]): void {
  useToolCallEffect("done", args, fireResult);
}

/**
 * `E` unless `ClientEventMap` declares it: the event names {@link useEvent}'s
 * unchecked overload takes.
 *
 * @public
 */
export type UndeclaredEvent<E extends string> = E extends keyof ClientEventMap ? never : E;

/**
 * Subscribe to custom events emitted by agent tools via
 * `ctx.send(event, data)`; the callback receives each event's `data`.
 *
 * This is the preferred way to drive UI from tools — an explicit event beats
 * inferring state from tool results with {@link useToolResult}.
 *
 * **A name declared in `ClientEventMap` is typed from it** — the same
 * declaration that type-checks `ctx.send` on the server, so the page and the
 * tool read one payload type and neither restates it. A callback annotated
 * with any other payload is a compile error, not a silent fallback.
 *
 * **Pass a schema to have `data` CHECKED at runtime.** With one, `data` is
 * typed as the schema's output and an event whose `data` fails it — or whose
 * validator throws or rejects — never reaches the callback (it is warned about
 * once per event name). An async validator's events still arrive in order, and
 * none arrives after the component unmounts or switches `event`. The map is a
 * compile-time promise between two sides you build together; a schema is for
 * when that promise is not enough.
 *
 * Otherwise `data` is `unknown`, and annotating the callback's parameter
 * (`(item: Item) => …`) is an unchecked ASSERTION: nothing ties it to the
 * `ctx.send` on the server. There is no `useEvent<Item>(…)` form — a type
 * argument would skip the check that refuses a DECLARED name here.
 *
 * @example A declared event, typed on both sides
 * ```tsx
 * // shared.ts — imported by the tool and by client.tsx
 * declare module "@alexkroman1/aai" {
 *   interface ClientEventMap {
 *     "order.progress": { done: number; total: number };
 *   }
 * }
 *
 * // client.tsx
 * import { useEvent } from "@alexkroman1/aai-ui";
 * import { useState } from "react";
 *
 * function Progress() {
 *   const [text, setText] = useState("");
 *   useEvent("order.progress", ({ done, total }) => setText(`${done} of ${total}`));
 *   return <p>{text}</p>;
 * }
 * ```
 *
 * @example A schema, checked as each event arrives
 * ```tsx
 * import { useEvent } from "@alexkroman1/aai-ui";
 * import { useState } from "react";
 * import { z } from "zod";
 *
 * const Item = z.object({ sku: z.string(), qty: z.number() });
 *
 * function Cart() {
 *   const [cart, setCart] = useState<z.infer<typeof Item>[]>([]);
 *   // Tool: ctx.send("item_added", { sku, qty })
 *   useEvent("item_added", Item, (item) => {
 *     setCart((cart) => [...cart, item]);
 *   });
 *   return <div>{cart.length} items</div>;
 * }
 * ```
 *
 * @public
 */
export function useEvent<K extends keyof ClientEventMap>(
  event: K,
  callback: (data: ClientEventMap[K]) => void,
): void;
/**
 * Subscribe to custom events by name, with `data` validated by `schema` and
 * typed as its output. See the first overload.
 *
 * @public
 */
export function useEvent<Output>(
  event: string,
  schema: StandardSchemaV1<unknown, Output>,
  callback: (data: Output) => void,
): void;
/**
 * Subscribe to an event no `ClientEventMap` entry declares, with `data`
 * unchecked: annotate the callback's parameter to assert its type. A DECLARED
 * name is refused here (`UndeclaredEvent` is `never` for one), so a wrong
 * payload for it cannot land on this overload. The name is the FIRST type
 * parameter so it is always inferred: were `T` first, `useEvent<Wrong>(…)`
 * would default the name to `string` and skip the check. See the first
 * overload.
 *
 * @public
 */
export function useEvent<E extends string, T = unknown>(
  event: UndeclaredEvent<E>,
  callback: (data: T) => void,
): void;
export function useEvent(
  event: string,
  schemaOrCallback: StandardSchemaV1 | ((data: unknown) => void),
  maybeCallback?: (data: unknown) => void,
): void {
  const schema = typeof schemaOrCallback === "function" ? undefined : schemaOrCallback;
  const callback = typeof schemaOrCallback === "function" ? schemaOrCallback : maybeCallback;
  const customEvents = useSessionSelector((s) => s.customEvents);
  // Watermark over the monotonic event `id`: only the tail with id above it
  // is scanned, and no per-event memory accumulates in long sessions.
  const watermarkRef = useRef(0);
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  const schemaRef = useRef(schema);
  schemaRef.current = schema;
  // Per hook, not per module: delivery order, liveness and the one warning.
  const deliveryRef = useRef<EventDelivery | null>(null);
  deliveryRef.current ??= createEventDelivery(callbackRef);
  const delivery = deliveryRef.current;

  // Mounted, and listening for `event`: a validation still in flight when
  // either changes delivers nothing.
  useEffect(() => delivery.listen(event), [delivery, event]);

  useEffect(() => {
    if (customEvents.length === 0) {
      watermarkRef.current = 0;
      return;
    }
    const start = tailStart(customEvents, (ce) => ce.id, watermarkRef.current);
    for (let i = start; i < customEvents.length; i++) {
      const ce = customEvents[i];
      if (!ce) continue;
      watermarkRef.current = ce.id;
      if (ce.event === event) delivery.deliver(event, ce.data, schemaRef.current);
    }
  }, [customEvents, event, delivery]);
}

/** One `useEvent`'s delivery: see {@link createEventDelivery}. */
type EventDelivery = {
  /** Start listening for `event`; the cleanup stops it. */
  listen(event: string): () => void;
  /** Hand one matching event's `data` on, through `schema` when given. */
  deliver(event: string, data: unknown, schema: StandardSchemaV1 | undefined): void;
};

/**
 * Hand matching events' `data` to a `useEvent` callback: as sent with no
 * schema, the parsed value when it passes one, and nothing when it fails —
 * an issue, a validator that THROWS and one that REJECTS all count as a
 * failure, warned about once per event name, so one bad validator cannot take
 * the component tree (or the rest of the batch) down with it.
 *
 * Async validations are CHAINED, so events reach the callback in the order
 * they arrived however long each check takes; and a result that settles after
 * the hook unmounted or moved to another `event` is dropped, the way an event
 * for another name is.
 */
function createEventDelivery(callback: {
  readonly current: ((data: unknown) => void) | undefined;
}): EventDelivery {
  let listening: string | undefined;
  let warnedFor: string | undefined;
  let tail: Promise<void> | undefined;

  const warn = (event: string, why: string) => {
    if (warnedFor === event) return;
    warnedFor = event;
    console.warn(`useEvent("${event}"): dropped an event whose data ${why}`);
  };
  const settle = (event: string, result: StandardSchemaResult<unknown>) => {
    if (listening !== event) return;
    if (result.issues === undefined) callback.current?.(result.value);
    else warn(event, `does not match its schema: ${formatSchemaIssues(result.issues)}`);
  };
  const failed = (event: string, error: unknown) => {
    if (listening === event) warn(event, `could not be validated: ${errorMessage(error)}`);
  };

  return {
    listen(event) {
      listening = event;
      return () => {
        if (listening === event) listening = undefined;
      };
    },
    deliver(event, data, schema) {
      if (schema === undefined) {
        callback.current?.(data);
        return;
      }
      let result: ReturnType<StandardSchemaV1["~standard"]["validate"]>;
      try {
        result = schema["~standard"].validate(data);
      } catch (error) {
        failed(event, error);
        return;
      }
      if (!isThenable(result) && tail === undefined) {
        settle(event, result);
        return;
      }
      // Behind every earlier check still in flight, so order is arrival order.
      const settled = result;
      const next = (tail ?? Promise.resolve())
        .then(() => settled)
        .then(
          (r) => settle(event, r),
          (error: unknown) => failed(event, error),
        );
      tail = next;
      void next.then(() => {
        if (tail === next) tail = undefined;
      });
    },
  };
}

/**
 * Fire a callback when ONE named tool starts, before its result arrives.
 *
 * A start is a MOMENT rather than a value, so unlike {@link useToolResult}
 * this never replays: a component that mounts mid-session learns nothing about
 * calls that started before it.
 *
 * @example
 * ```tsx
 * import { useState } from "react";
 * import { useToolCallStart } from "@alexkroman1/aai-ui";
 *
 * function Searching() {
 *   const [busy, setBusy] = useState(false);
 *   useToolCallStart("search_catalog", () => setBusy(true));
 *   return busy ? <p>Searching the catalog…</p> : null;
 * }
 * ```
 *
 * @typeParam A - The tool's ARGUMENT shape. Defaults to
 *   `ToolCallInfo["args"]`, which is `Record<string, any>` — so an
 *   un-parameterized call behaves exactly as it always has, and
 *   `toolCall.args.totally_made_up_field` still compiles. That default is a
 *   property of {@link ToolCallInfo} rather than a choice made here (its doc
 *   carries the argument, and the escape hatch it recommends —
 *   `args as { url: string }` — is what this type parameter replaces); until
 *   that field is tightened there is nothing stricter for this hook to fall
 *   back to. What was missing was any way to opt IN: there was no type
 *   parameter at all, so a custom client could not check args even when it
 *   knew the shape. Name it — `useToolCallStart<{ query: string }>(…)` — or
 *   derive it from the tool with a TYPE-ONLY import, which is erased and so
 *   pulls no host code into the browser graph:
 *   `useToolCallStart<InferToolInput<typeof search>>("search", …)`.
 * @param toolName - Only calls of this tool fire the callback.
 * @param callback - Called with the pending call.
 *
 * @public
 */
export function useToolCallStart<A = ToolCallInfo["args"]>(
  toolName: string,
  callback: (toolCall: Omit<ToolCallInfo, "args"> & { args: A }) => void,
): void;
/**
 * Fire a callback when ANY tool call starts — read the tool's name off the
 * call itself (`toolCall.name`).
 *
 * @example
 * ```tsx
 * import { useState } from "react";
 * import { useToolCallStart } from "@alexkroman1/aai-ui";
 *
 * function Activity() {
 *   const [now, setNow] = useState<string>();
 *   useToolCallStart((toolCall) => setNow(toolCall.name));
 *   return now ? <p>Running {now}…</p> : null;
 * }
 * ```
 *
 * @typeParam A - The tool's ARGUMENT shape; see the filtered overload. On the
 *   unfiltered form every tool's call arrives, so naming one shape here is
 *   only right for a page that switches on `toolCall.name` and narrows it
 *   itself — the default is the honest answer for a log renderer.
 * @param callback - Called with the pending call.
 *
 * @public
 */
export function useToolCallStart<A = ToolCallInfo["args"]>(
  callback: (toolCall: Omit<ToolCallInfo, "args"> & { args: A }) => void,
): void;
export function useToolCallStart(...args: unknown[]): void {
  useToolCallEffect("pending", args, fireStart);
}

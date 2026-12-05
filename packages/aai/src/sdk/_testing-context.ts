// Copyright 2026 the AAI authors. MIT license.
/**
 * The {@link ToolContext} a spec builds to drive one tool.
 *
 * Split out of `sdk/testing.ts` rather than living in it, and the reason is a
 * CYCLE rather than length: `runTool` (`sdk/testing-tools.ts`) defaults its
 * context to a fresh one, and `sdk/testing.ts` re-exports `runTool` — so the
 * builder living in the assembly point would make the assembly point import
 * itself. Everything here is re-exported from `sdk/testing.ts`; nothing outside
 * this package imports this module by name.
 *
 * @module _testing-context
 */

import { recordSessionIdentity } from "./_session-identity-store.ts";
import { createRecordingSpeech, type SaidLine } from "./_testing-session-speech.ts";
import { clientEventDropMessage, decideClientEvent } from "./client-event.ts";
import { TOOL_EXECUTION_TIMEOUT_MS } from "./constants.ts";
import { omitUndefined } from "./omit-undefined.ts";
import { createSeededRandom } from "./random.ts";
import type { SessionCall } from "./session-call.ts";
import { claimDtmfSender } from "./session-dtmf.ts";
import { claimSessionEnder } from "./session-end.ts";
import { createDetachedSlotStore, type SlotStore } from "./session-state.ts";
import { type StubDelegate, type StubDelegateScript, stubDelegate } from "./testing-delegate.ts";
import { type StubGenerate, type StubGenerateScript, stubGenerate } from "./testing-generate.ts";
import type { ToolContext } from "./types.ts";
import { rejectingWorkflows } from "./workflow-unavailable.ts";

/**
 * One `ctx.send(event, data)` call that would REACH the client, as recorded by
 * {@link createToolContext} — see the `send` default for what is left out.
 * @sealed
 */
export interface SentEvent {
  event: string;
  data: unknown;
}

/**
 * A {@link ToolContext} that records what its tools sent and said.
 *
 * Assignable to `ToolContext` wherever one is required, so it passes straight
 * to `execute`. Only {@link createToolContext} makes one, so a recorder it
 * gains is a revision rather than a break.
 *
 * @sealed
 * @public
 */
export type TestToolContext = ToolContext & {
  /**
   * Events `ctx.send` would put on the wire, in call order. An event the
   * runtime would drop (over the payload cap, an over-long name, no JSON form)
   * is not here, for the same reason it is not in the browser.
   */
  readonly sent: SentEvent[];
  /**
   * Every `ctx.speech.say`, in call order. Empty when a spec passes its own
   * `speech`, on the rule `sent` follows for `send`.
   */
  readonly said: SaidLine[];
  /** How many times `ctx.speech.interrupt()` was called. */
  readonly interrupts: number;
  /**
   * The `ctx.generate` fake — `model.calls` is every prompt the tools sent.
   *
   * Present on every context, so an assertion needs no null check, and WIRED
   * whenever `generate` arrived as a script or as a fake. Given a bare function
   * (or nothing at all) it is a fake nothing reaches: `model.calls` stays empty
   * for the same reason `TestToolContext.sent` does when a test brings its
   * own `send` spy — the seam belongs to the caller, and so does the log.
   */
  readonly model: StubGenerate;
  /**
   * The `ctx.delegate` fake — `desk.calls` is every subagent run the tools asked
   * for. Present and wired on the same terms as `TestToolContext.model`.
   */
  readonly desk: StubDelegate;
};

/**
 * What {@link createToolContext} recorded per session id for `endSession`.
 * Test-only and module-local: the context that registered the ender and the
 * spec that reads it back are this one copy of the testing module.
 */
const endSessionRecords = new Map<string, { afterReply: boolean }[]>();

/**
 * Every `endSession(ctx, …)` a tool made on a {@link createToolContext}
 * context's session, in call order, with its options resolved (`afterReply`
 * defaults to `true`). Empty when the tool never ended the session.
 *
 * A function of the context rather than a field on `TestToolContext`, for the
 * reason `endSession` is one: it reads the session, which `ctx.sessionId` names.
 *
 * ```ts
 * import { endSession, tool } from "@alexkroman1/aai";
 * import { createToolContext, endSessionCalls } from "@alexkroman1/aai/testing";
 * import { expect, test } from "vitest";
 * import { z } from "zod";
 *
 * const endCall = tool({
 *   description: "Hang up.",
 *   inputSchema: z.object({}),
 *   execute: (_args, ctx) => ({ ended: endSession(ctx) }),
 * });
 *
 * test("end_call hangs up after the goodbye", async () => {
 *   const ctx = createToolContext();
 *   await endCall.execute({}, ctx);
 *   expect(endSessionCalls(ctx)).toEqual([{ afterReply: true }]);
 * });
 * ```
 *
 * @public
 */
export function endSessionCalls(
  ctx: Pick<ToolContext, "sessionId">,
): readonly { afterReply: boolean }[] {
  return endSessionRecords.get(ctx.sessionId) ?? [];
}

/** What {@link createToolContext} recorded per session id for `sendDtmf`, as {@link endSessionRecords}. */
const dtmfRecords = new Map<string, string[]>();

/**
 * Every `sendDtmf(ctx, keys)` a tool made on a {@link createToolContext}
 * context's session, in call order, each as the keys it pressed after the
 * separators were dropped (`"1, 2"` reads `"12"`). Empty when it pressed none.
 *
 * ```ts
 * import { tool } from "@alexkroman1/aai";
 * import { sendDtmf, sentDtmfCalls } from "@alexkroman1/aai/experimental";
 * import { createToolContext } from "@alexkroman1/aai/testing";
 * import { expect, test } from "vitest";
 * import { z } from "zod";
 *
 * const pressKeys = tool({
 *   description: "Press phone keys.",
 *   inputSchema: z.object({ keys: z.string() }),
 *   execute: ({ keys }, ctx) => ({ pressed: sendDtmf(ctx, keys) }),
 * });
 *
 * test("press_keys answers the menu", async () => {
 *   const ctx = createToolContext();
 *   await pressKeys.execute({ keys: "1" }, ctx);
 *   expect(sentDtmfCalls(ctx)).toEqual(["1"]);
 * });
 * ```
 */
export function sentDtmfCalls(ctx: Pick<ToolContext, "sessionId">): readonly string[] {
  return dtmfRecords.get(ctx.sessionId) ?? [];
}

/**
 * A fresh, empty, REAL slot store — one session's, with no backend: a durable
 * write is checked and frozen exactly as a deployed session's is.
 *
 * What `createToolContext()` puts on `ctx.slots` by default; named so a spec
 * can hand ONE store to two contexts (a tool and an event handler sharing a
 * session), or build a `SlotHolder` without a whole context.
 *
 * @example
 * ```ts
 * import { createSlotStore, createToolContext } from "@alexkroman1/aai/testing";
 *
 * const slots = createSlotStore();
 * const first = createToolContext({ slots });
 * const second = createToolContext({ slots, sessionId: first.sessionId });
 * ```
 *
 * @public
 */
export function createSlotStore(): SlotStore {
  return createDetachedSlotStore();
}

/**
 * What {@link createToolContext} accepts: a field per {@link ToolContext} field,
 * each also taking `undefined` for one the caller does not have.
 *
 * **Not `Partial<ToolContext>`, and the difference is the whole point.** Under
 * `exactOptionalPropertyTypes` — which this repo and the scaffold both set —
 * `Partial<T>` means `sessionId?: string`, a property that may be ABSENT but
 * whose value may never be `undefined`. So a spec holding a `string |
 * undefined` could not pass it, and the workaround it reached for instead was a
 * conditional spread:
 *
 * ```ts
 * import { createToolContext } from "@alexkroman1/aai/testing";
 *
 * declare const sessionId: string | undefined;
 * createToolContext({ ...(sessionId ? { sessionId } : {}) });
 * ```
 *
 * Two shipped templates had that line byte-identical, and it is the exact shape
 * this repo's own `guard-invariants` rule 22 counts as debt — so the SDK's
 * signature was teaching the pattern its gates refuse. Adding `| undefined` to
 * every field costs nothing (an explicit `undefined` and an absent key
 * both fall through to the default, because {@link createToolContext} takes the
 * overrides through `omitUndefined` before spreading them) and strictly widens what compiles.
 *
 * **Every field is NAMED rather than mapped over `keyof ToolContext`.** A mapped
 * type is one a reader cannot see the members of without expanding it, and one
 * that silently grows a field when `ToolContext` does — which is the moment a
 * test double should have to decide what its default is. `testing.test-d.ts`
 * pins that the two key sets agree, so a new `ToolContext` field fails there
 * rather than being unoverridable.
 *
 * The two MODEL seams also accept the SCRIPT their fake is built from — see
 * their own docs below.
 *
 * @input
 * @public
 */
export type ToolContextOverrides = {
  /** See {@link ToolContext.env}. Defaults to `{}`. */
  env?: ToolContext["env"] | undefined;
  /** See {@link ToolContext.slots}. Defaults to a fresh, empty, REAL slot store. */
  slots?: ToolContext["slots"] | undefined;
  /** See {@link ToolContext.messages}. Defaults to `[]`. */
  messages?: ToolContext["messages"] | undefined;
  /** See {@link ToolContext.sessionId}. Defaults to a fresh id per call. */
  sessionId?: ToolContext["sessionId"] | undefined;
  /** See {@link ToolContext.send}. Defaults to the recorder behind `TestToolContext.sent`. */
  send?: ToolContext["send"] | undefined;
  /** See {@link ToolContext.signal}. Defaults to a signal that never aborts. */
  signal?: ToolContext["signal"] | undefined;
  /** See {@link ToolContext.deadlineAt}. Defaults to the runtime's tool deadline, from now. */
  deadlineAt?: ToolContext["deadlineAt"] | undefined;
  /** See {@link ToolContext.workflows}. Defaults to a client whose every method rejects. */
  workflows?: ToolContext["workflows"] | undefined;
  /** See {@link ToolContext.random}. Defaults to a SEEDED source. */
  random?: ToolContext["random"] | undefined;
  /** See {@link ToolContext.turn}. Defaults to `0` — a context that belongs to no turn. */
  turn?: ToolContext["turn"] | undefined;
  /** See {@link ToolContext.now}. Defaults to `Date.now`. */
  now?: ToolContext["now"] | undefined;
  /** See {@link ToolContext.speech}. Defaults to the recorder behind `TestToolContext.said`. */
  speech?: ToolContext["speech"] | undefined;
  /**
   * A real `ctx.generate`, or `stubGenerate`'s own SCRIPT — `{ reply }` or
   * `{ routes }`.
   *
   * A script is built into the fake here, so the two-step every spec wrote —
   * `stubGenerate(script)`, destructure, `createToolContext({ generate })` — is
   * one call, and the fake comes back on `TestToolContext.model`.
   *
   * **A FUNCTION in this position is always the seam itself**, and nothing else
   * can be one: a computed route is written `{ reply: (call) => … }`, so it
   * cannot be mistaken for a `GenerateFn` the way a bare function route used to
   * be.
   */
  generate?: ToolContext["generate"] | StubGenerateScript | undefined;
  /**
   * A real `ctx.delegate`, or `stubDelegate`'s own SCRIPT — `{ reply }` or
   * `{ routes }` keyed by subagent name. A function is the seam, on the same
   * rule as `generate` above; the fake comes back on `TestToolContext.desk`.
   */
  delegate?: ToolContext["delegate"] | StubDelegateScript | undefined;
  /**
   * A fake this spec built itself, to be exposed as `TestToolContext.model`
   * — and, unless `generate` also names a function, INSTALLED as the seam.
   *
   * The escape hatch under the script sugar: a caller holding a `stubGenerate`
   * it wants to share across two contexts names it here rather than leaving
   * `ctx.model` pointing at a fake nothing reaches.
   */
  model?: StubGenerate | undefined;
  /** The `stubDelegate` twin of `ToolContextOverrides.model`. */
  desk?: StubDelegate | undefined;
  /**
   * The device this session belongs to, as `sessionClientId(ctx)` will read it —
   * recorded under the context's `sessionId` the way the runtime records a
   * socket's `?client=`. Omitted, `sessionClientId` answers `undefined`, which is
   * what a browser tab or a phone call gets.
   */
  clientId?: string | undefined;
  /**
   * The phone number this session's client reported, as `sessionClientPhone(ctx)`
   * will read it — recorded the way the runtime records `?phone=`, in E.164
   * (`"+1 (503) 555-0123"` reads back `"+15035550123"`). Omitted, or not an
   * E.164 number at all, `sessionClientPhone` answers `undefined`.
   */
  clientPhone?: string | undefined;
  /**
   * Where this session's client is, as `sessionClientLocation(ctx)` — and the
   * `google_places` / `open_meteo` builtins — will read it, cleaned by the
   * `?location=` rule. Omitted, or refused by it, it answers `undefined`.
   */
  clientLocation?: string | undefined;
  /**
   * The IANA time zone this session's client reported, as
   * `sessionClientTimeZone(ctx)` will read it — checked and canonicalized by
   * the `?tz=` rule. Omitted, or not a zone this runtime knows, it answers
   * `undefined`.
   */
  clientTimeZone?: string | undefined;
  /**
   * The phone call this session is, as `sessionCall(ctx)` will read it —
   * recorded under the context's `sessionId` the way the runtime records a
   * `WS /phone` stream's `start` frame. Omitted, `sessionCall` answers
   * `undefined`, which is what a browser tab gets.
   */
  call?: SessionCall | undefined;
};

/**
 * The seed behind `createToolContext`'s default `ctx.random`.
 *
 * A fixed number rather than a per-call one: two contexts built by one spec
 * draw the SAME sequence, so a test comparing two runs of a tool is comparing
 * the tool rather than the draw. A spec that wants two different sequences
 * passes `createSeededRandom(n)` itself.
 */
const TEST_RANDOM_SEED = 20_260_101;

/** Distinct session ids across a file, so two contexts are two sessions. */
let sessionCounter = 0;

/**
 * The next of those ids — for a fake that needs a session id but not a whole
 * tool context (`runSessionContext`, `runSessionEnd`), which would register
 * the session with the end-session and DTMF recorders as a side effect.
 *
 * @internal
 */
export function nextTestSessionId(): string {
  sessionCounter += 1;
  return `test-session-${sessionCounter}`;
}

/**
 * Record what a spec said about a session's client under `sessionId` — through
 * the runtime's own recorder, so each field is normalized as a socket's is and
 * `sessionClientId`/`sessionClientPhone`/`sessionClientLocation`/
 * `sessionClientTimeZone`/`sessionCall` read it back. Shared by
 * `createToolContext` and `runSessionContext`.
 *
 * @internal
 */
export function recordTestSessionIdentity(
  sessionId: string,
  identity: Pick<
    ToolContextOverrides,
    "clientId" | "clientPhone" | "clientLocation" | "clientTimeZone" | "call"
  >,
): void {
  recordSessionIdentity(sessionId, {
    clientId: identity.clientId,
    phone: identity.clientPhone,
    location: identity.clientLocation,
    timeZone: identity.clientTimeZone,
    call: identity.call,
  });
}

/**
 * `ctx.generate` for a spec that named neither a function, a script nor a fake.
 *
 * It says which override to pass, which is the one thing a route-less fake
 * cannot: `stubGenerate({})` rejects naming the system prompt it could not
 * route, and the spec's mistake is one level up from there.
 */
const UNSTUBBED_GENERATE: ToolContext["generate"] = () =>
  Promise.reject(
    new Error("ctx.generate was not stubbed for this test — pass `generate` to createToolContext"),
  );

/** The `ctx.delegate` twin of {@link UNSTUBBED_GENERATE}. */
const UNSTUBBED_DELEGATE: ToolContext["delegate"] = () =>
  Promise.reject(
    new Error(
      "ctx.delegate was not stubbed for this test — pass `delegate` to " +
        "createToolContext (see stubDelegate)",
    ),
  );

/**
 * The `ctx.generate` to install, from what the caller named.
 *
 * Three cases in the order they win: a FUNCTION is the seam itself (see
 * `ToolContextOverrides.generate` for why a top-level function route
 * cannot be), a script or a caller-built `model` installs the fake, and naming
 * none of the three leaves {@link UNSTUBBED_GENERATE} in place.
 */
function generateSeam(
  override: ToolContextOverrides["generate"],
  own: StubGenerate | undefined,
  fake: StubGenerate,
): ToolContext["generate"] {
  if (typeof override === "function") return override;
  if (override === undefined && own === undefined) return UNSTUBBED_GENERATE;
  return fake.generate;
}

/** The `ctx.delegate` twin of {@link generateSeam}. */
function delegateSeam(
  override: ToolContextOverrides["delegate"],
  own: StubDelegate | undefined,
  fake: StubDelegate,
): ToolContext["delegate"] {
  if (typeof override === "function") return override;
  if (override === undefined && own === undefined) return UNSTUBBED_DELEGATE;
  return fake.delegate;
}

/** A script with no routes: the fake a context builds when nothing scripted it. */
const NO_ROUTES = { routes: {} } as const;

/**
 * Build a {@link ToolContext} for testing a tool's `execute` in isolation.
 *
 * Defaults are chosen so the context is inert: empty `env`, an empty slot store,
 * `workflows`, `generate` and `delegate` that reject with a message naming
 * themselves, a `signal` that never aborts, and a `send` that records.
 * Override any of them.
 *
 * **`generate` and `delegate` also take a SCRIPT**, which is the way in for a
 * tool that calls a model: pass `stubGenerate`'s own argument and the fake is
 * built here, installed, and handed back on `ctx.model` (`ctx.desk` for
 * `delegate`).
 *
 * **Each call is a distinct session.** `sessionId` auto-increments, which is
 * what makes the two-context isolation test — the same tool run against two
 * contexts must not share state — read the way it does. Pass `sessionId`
 * explicitly when a test needs two contexts to be the SAME session (a
 * reconnect, a keyed lock).
 *
 * **An override may be `undefined`**, which means "I do not have one" and
 * leaves the default in place — see {@link ToolContextOverrides} for why that
 * is not `Partial<ToolContext>`.
 *
 * There is no state type parameter, because there is no `ctx.state` bag to
 * type: a slot types its own value in the module that declares it, and reading
 * the slot back is how a spec asserts what a tool wrote.
 *
 * @example
 * ```ts
 * // file: shared.ts
 * import { sessionSlot } from "@alexkroman1/aai";
 *
 * export const cartSlot = sessionSlot("cart", () => ({ items: [] as string[] }));
 *
 * // file: tools/add_item.ts
 * import { z } from "zod";
 * import { cartSlot } from "../shared.ts";
 *
 * export default cartSlot.updateTool({
 *   description: "Add an item to the cart",
 *   inputSchema: z.object({ item: z.string() }),
 *   execute: ({ item }, cart) => {
 *     cart.items.push(item);
 *     return { count: cart.items.length };
 *   },
 * });
 *
 * // file: agent.test.ts
 * import { createToolContext } from "@alexkroman1/aai/testing";
 * import { expect, test } from "vitest";
 * import { cartSlot } from "./shared.ts";
 * import addItem from "./tools/add_item.ts";
 *
 * test("add_item appends to this session's cart", async () => {
 *   const ctx = createToolContext();
 *   await addItem.execute({ item: "apple" }, ctx);
 *   expect(cartSlot.get(ctx).items).toEqual(["apple"]);
 * });
 * ```
 *
 * @example Asserting on what a tool sent
 * ```ts
 * // file: tools/recommend.ts
 * import { tool } from "@alexkroman1/aai";
 * import { z } from "zod";
 *
 * export default tool({
 *   description: "Recommend something for a mood",
 *   inputSchema: z.object({ mood: z.string() }),
 *   execute: ({ mood }, ctx) => {
 *     ctx.send("recommendations", { mood, picks: ["a walk by the river"] });
 *     return { picks: 1 };
 *   },
 * });
 *
 * // file: agent.test.ts
 * import { createToolContext } from "@alexkroman1/aai/testing";
 * import { expect, test } from "vitest";
 * import recommend from "./tools/recommend.ts";
 *
 * test("recommend pushes its picks to the client", async () => {
 *   const ctx = createToolContext();
 *   await recommend.execute({ mood: "chill" }, ctx);
 *   expect(ctx.sent).toEqual([{ event: "recommendations", data: expect.anything() }]);
 * });
 * ```
 *
 * @example Scripting the model in the same call
 * ```ts
 * import { createToolContext } from "@alexkroman1/aai/testing";
 *
 * // `{ reply }` answers every call; `{ routes }`, keyed by system prompt,
 * // answers a tool that plays more than one model role.
 * const ctx = createToolContext({ generate: { reply: "A short summary." } });
 * // … run the tool, then assert on what it asked:
 * // expect(ctx.model.calls.map((call) => call.prompt)).toEqual([…]);
 * ```
 *
 * @public
 */
export function createToolContext(overrides: ToolContextOverrides = {}): TestToolContext {
  const sent: SentEvent[] = [];
  const defaultSessionId = nextTestSessionId();
  // The two model seams come OUT of the spread below, because each may arrive as
  // a SCRIPT rather than as a function and a script must never land on the
  // context — see their docs on `ToolContextOverrides`. Everything else still
  // spreads last, so an override still wins.
  const {
    generate,
    delegate,
    model,
    desk,
    clientId,
    clientPhone,
    clientLocation,
    clientTimeZone,
    call,
    ...rest
  } = overrides;
  // Built either way, so `ctx.model`/`ctx.desk` need no null check at an
  // assertion. An empty route table is what an unwired fake is: it records
  // nothing because nothing reaches it.
  const modelFake =
    model ?? stubGenerate(typeof generate === "function" ? NO_ROUTES : (generate ?? NO_ROUTES));
  const deskFake =
    desk ?? stubDelegate(typeof delegate === "function" ? NO_ROUTES : (delegate ?? NO_ROUTES));
  // Spread LAST so an override wins, including `send` — a test wanting
  // call-order assertions passes `vi.fn()` and reads that instead of `sent`.
  // An override whose value is `undefined` is DROPPED rather than spread —
  // `{ ...{ workflows: undefined } }` overwrites the default with `undefined`,
  // and the tool under test then dies on a `TypeError` instead of on the
  // sentence the default rejection carries. `omitUndefined` is the repo's one
  // spelling of that (guard-invariants rule 2), and taking a whole overrides
  // object through it is what lets every field accept `undefined` in the first
  // place.
  const speech = createRecordingSpeech();
  const ctx: TestToolContext = {
    sessionId: defaultSessionId,
    env: {},
    // A real slot store, empty, and NOT a stub: it applies the same
    // storability check and the same freeze the deployed one does, so a
    // template holding a `Map` in a slot fails in its own spec rather than on
    // the first deployment that has a database. Each call is a distinct
    // session, so two contexts never share slot values.
    slots: createDetachedSlotStore(),
    // Inert like `generate`: a tool that starts a workflow is testing
    // that it starts one, so the default names itself in the rejection and a
    // spec asserting the call passes its own stub.
    workflows: rejectingWorkflows(
      "ctx.workflows was not provided to createToolContext(). Pass `workflows` to " +
        "assert what your tool starts.",
    ),
    generate: generateSeam(generate, model, modelFake),
    // Inert for the same reason `generate` is, and NAMING `stubDelegate`: a
    // subagent run is the one collaborator a spec must never let reach a real
    // model, so the default has to fail rather than answer.
    delegate: delegateSeam(delegate, desk, deskFake),
    messages: [],
    // Never aborts: a test has no turn to cancel. Present rather than omitted
    // because it is always present at runtime, so a tool may read it.
    signal: new AbortController().signal,
    // The runtime's default deadline, from now — so a tool that budgets under
    // `ctx.deadlineAt` sees a realistic window rather than one already past,
    // and a spec that wants the tight case passes its own instant.
    deadlineAt: Date.now() + TOOL_EXECUTION_TIMEOUT_MS,
    // SEEDED, where production is `Math.random` — the one default here that is
    // deliberately not what the runtime does. A spec that never thinks about
    // randomness is then still deterministic, which is the whole reason
    // `ctx.random` exists; a spec that cares passes its own source. Seeded
    // rather than constant because a constant source is degenerate: `shuffled`
    // would return a fixed permutation and `mintCode` would re-draw one code.
    random: createSeededRandom(TEST_RANDOM_SEED),
    // No turn: a spec drives one tool, and the session around it is whatever
    // the spec says it is. A tool that branches on the turn is tested by
    // passing one, which is the whole reason the field is a seam.
    turn: 0,
    // The wall clock, which is what the runtime hands a tool too — pinned by a
    // spec that cares, left real for one that does not (a tool budgeting under
    // `deadlineAt`, which is also wall-clock here).
    now: () => Date.now(),
    /**
     * Records what the client would RECEIVE, which is not everything a tool
     * sends: `decideClientEvent` is the runtime's own rule, so an event over
     * the 64 KB payload cap, one whose name is too long, and one that has no
     * JSON form are all absent from `sent` here exactly as they are absent
     * from the wire. A double that recorded them let a spec assert a
     * notification production silently threw away — the same failure the
     * `stubStepFetch`-over-`vi.stubGlobal` rule exists to prevent, one layer
     * up. The drop is announced rather than silent, because a spec author
     * looking at an empty `sent` deserves the reason.
     */
    send: (event: string, data: unknown) => {
      const decision = decideClientEvent(event, data);
      if ("drop" in decision) {
        console.warn(`${clientEventDropMessage(event, decision.drop)} (createToolContext)`);
        return;
      }
      sent.push({ event, data });
    },
    sent,
    speech,
    said: speech.said,
    get interrupts() {
      return speech.interrupts;
    },
    model: modelFake,
    desk: deskFake,
    ...omitUndefined(rest),
  };
  recordTestSessionIdentity(ctx.sessionId, {
    clientId,
    clientPhone,
    clientLocation,
    clientTimeZone,
    call,
  });
  // Registered for EVERY context, so `endSession(ctx)` (and `sendDtmf`) answers `true` here the
  // way it does on a live session and the spec reads what was asked with
  // `endSessionCalls(ctx)`. Never released: the context outlives nothing, and a
  // later context with the same `sessionId` claims the id over it — and starts
  // its own record, so a reused id does not inherit an earlier spec's calls.
  const sessionId = ctx.sessionId;
  endSessionRecords.delete(sessionId);
  claimSessionEnder(sessionId, (options) => {
    const record = endSessionRecords.get(sessionId) ?? [];
    record.push(options);
    endSessionRecords.set(sessionId, record);
  });
  dtmfRecords.delete(sessionId);
  claimDtmfSender(sessionId, (keys) => {
    const record = dtmfRecords.get(sessionId) ?? [];
    record.push(keys);
    dtmfRecords.set(sessionId, record);
  });
  return ctx;
}

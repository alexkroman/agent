// Copyright 2026 the AAI authors. MIT license.
/**
 * `useTapToTalk` — one tap goes live, the next hangs up: the TOGGLE counterpart
 * of `usePushToTalk`, for an agent with automatic turn detection (the default).
 * It is how a smart speaker's button works, and a page that is the speaker's
 * twin wants the same thing.
 *
 * Tapping is the easy half. What each hand-written copy had to work out:
 *
 * - **Hanging up is `disconnect()`, never `end()`**, so the next tap RESUMES
 *   the session — the agent still knows what was said a minute ago.
 * - **The mic is muted unless live.** A typed turn opens the session too, and
 *   must not open the microphone with it; the mute is set before the connect,
 *   so the call opens already in the right state.
 * - **A typed turn while idle opens the session and waits for it**
 *   (`session.sendText(text, { connect: true })`) instead of being dropped.
 * - **A call that is not live hangs itself up** after `idleHangupMs` of quiet
 *   (the device's follow-up window) or `thinkingHangupMs` of thinking — every
 *   session activity restarts the clock, and a speaking agent is never cut
 *   off. A LIVE call ends only when the caller taps.
 * - **A connection that never comes is a failure**, after `connectTimeoutMs`.
 * - **The session going down on its own** (an error, the server closing it)
 *   leaves live mode — otherwise the next tap would read as "hang up".
 * - The talk key's auto-repeat is not a tap, it is ignored in a text field, and
 *   the button's own Space activation is suppressed so it does not count twice.
 * - **Something to do before dialing** (`beforeConnect`, e.g. asking for the
 *   browser's location so this very call carries it): a tap awaits it, showing
 *   `connecting`, and a second tap meanwhile is ignored.
 * - **What the page shows** is one value, `look`, rather than a ladder of
 *   phase, agent state, live and failed in every page.
 *
 * The decisions are a statechart (`_tap-to-talk-state.ts`); this hook feeds it
 * the session and runs its effects.
 *
 * @module
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { pinVoiceAudioSession } from "./_audio-session.ts";
import {
  createTapToTalk,
  type TapToTalkPhase,
  type TapToTalkStore,
  type TapToTalkTiming,
  type TapToTalkView,
} from "./_tap-to-talk-state.ts";
import { isTypingTarget } from "./_utils.ts";
import { useSessionCore, useSessionSelector } from "./context.ts";
import type { BrowserSession, SessionSnapshot } from "./session/index.ts";
import type { AgentState, SessionError } from "./types.ts";

/**
 * Options for {@link useTapToTalk}.
 *
 * @input
 * @public
 */
export type UseTapToTalkOptions = {
  /**
   * The keyboard key that taps, as a `KeyboardEvent.code` — `"Space"` by
   * default. `false` turns the page-wide key off; the button itself still
   * answers a click, Space and Enter.
   */
  key?: string | false | undefined;
  /**
   * Hang up a call that is NOT live after this long with nothing happening —
   * the device's follow-up window. Default 3000 ms.
   */
  idleHangupMs?: number | undefined;
  /**
   * Hang up a call that is not live when the agent has been thinking this
   * long. Default 60,000 ms — long enough for a slow tool.
   */
  thinkingHangupMs?: number | undefined;
  /** Give up on a connection attempt after this long, and report `failed`. Default 8000 ms. */
  connectTimeoutMs?: number | undefined;
  /**
   * Awaited by a tap before it goes live — e.g. `browserLocation().request`,
   * so the call carries the fix it asks for. Meanwhile `look` is
   * `"connecting"`, the mic stays muted, another tap is ignored and
   * {@link UseTapToTalkResult.hangUp} abandons the attempt. A rejection is
   * logged and the call still connects: what it prepares is optional to the
   * call, as a declined location is. Without it, a tap connects at once,
   * inside the gesture. Read per tap, so it may change between renders.
   */
  beforeConnect?: (() => Promise<void>) | undefined;
  /**
   * Pin the page's audio session to `"play-and-record"` at mount, rather than
   * when the mic first opens: on iOS Safari, a sound played before then (a
   * start chime) is cut and clicks when the mic's opening reconfigures the
   * output. Elsewhere it does nothing. Default `false`.
   */
  pinAudioSession?: boolean | undefined;
};

/**
 * What a tap-to-talk page shows, derived from the call, the agent and the
 * live flag — one value for a light ring or a status line:
 *
 * - `"off"` — no call, or a call opened by typing that is quiet.
 * - `"connecting"` — awaiting `beforeConnect`, or dialing.
 * - `"listening"` — live, the agent waiting for the caller.
 * - `"thinking"` / `"speaking"` — what the agent is doing, live or not.
 * - `"error"` — the last attempt failed, or the session reports an error.
 *
 * Open (`| (string & {})`) so a look added later is not a break.
 *
 * @public
 */
export type TapToTalkLook =
  | "off"
  | "connecting"
  | "listening"
  | "thinking"
  | "speaking"
  | "error"
  | (string & {});

/**
 * What {@link useTapToTalk} returns.
 *
 * @sealed
 * @public
 */
export type UseTapToTalkResult = {
  /**
   * The call: `"idle"` (not meant to be running), `"connecting"`, or
   * `"active"` — up, whatever the agent is doing. Open (`| (string & {})`) so
   * a phase added later is not a break.
   */
  phase: "idle" | "connecting" | "active" | (string & {});
  /** Whether the caller is live — mic open, in a realtime conversation. The button is ON. */
  live: boolean;
  /** What to show; see {@link TapToTalkLook}. */
  look: TapToTalkLook;
  /**
   * Whether the last attempt failed: the connection timed out or the session
   * reported an error. Cleared by the next tap or typed turn.
   */
  failed: boolean;
  /** Tap: go live (connecting first if idle), or hang up if live. */
  toggle: () => void;
  /**
   * A typed turn. Sent at once while the call is up; while idle it opens the
   * session WITHOUT the mic and is sent once connected. Blank text is ignored.
   */
  send: (text: string) => void;
  /** Hang up now — resumably (`disconnect()`), live or not. */
  hangUp: () => void;
  /**
   * Spread onto a `<button>`: the click, the keyboard guard against a double
   * tap, and `aria-pressed`. Style it however you like.
   */
  buttonProps: {
    onClick: () => void;
    onKeyDown: (event: { code: string; preventDefault(): void }) => void;
    onKeyUp: (event: { code: string; preventDefault(): void }) => void;
    "aria-pressed": boolean;
  };
};

const DEFAULT_TIMING: TapToTalkTiming = {
  idleHangupMs: 3000,
  thinkingHangupMs: 60_000,
  connectTimeoutMs: 8000,
};

const IDLE_VIEW: TapToTalkView = { live: false, failed: false, preparing: false };
const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/** The published phase: not meant to run, connecting, or up. */
function phaseOf(running: boolean, agent: AgentState): TapToTalkPhase {
  if (!running) return "idle";
  return agent === "connecting" ? "connecting" : "active";
}

// Module scope for a stable selection identity — see `use-user-transcript.ts`.
const selectPhase = (s: SessionSnapshot): TapToTalkPhase => phaseOf(s.running, s.state);
const selectAgent = (s: SessionSnapshot): AgentState => s.state;

/** The {@link TapToTalkLook} for a phase, an agent state and the machine's view. */
function lookOf(phase: TapToTalkPhase, agent: AgentState, view: TapToTalkView): TapToTalkLook {
  if (view.preparing || phase === "connecting") return "connecting";
  if (phase === "idle") return view.failed ? "error" : "off";
  if (agent === "error") return "error";
  if (agent === "speaking" || agent === "thinking") return agent;
  return view.live ? "listening" : "off";
}

/**
 * Feed `store` what the session does, out of band of React: a `SESSION` event
 * when the phase, the agent's state or the conversation content moved (every
 * one is activity, which restarts the hang-up clocks), and an `ERROR` when a
 * new error appears. The content half changes on every STT partial and TTS
 * text delta; routed through a component it re-rendered the host many times a
 * second, so only the store sees it.
 */
function feedSession(store: TapToTalkStore, session: BrowserSession): () => void {
  let last:
    | { phase: TapToTalkPhase; agent: AgentState; content: number; error: SessionError | null }
    | undefined;
  const read = (): void => {
    const s = session.getSnapshot();
    const phase = phaseOf(s.running, s.state);
    const moved =
      last === undefined ||
      last.phase !== phase ||
      last.agent !== s.state ||
      last.content !== s.contentVersion;
    const newError = s.error !== null && s.error !== last?.error;
    last = { phase, agent: s.state, content: s.contentVersion, error: s.error };
    if (moved) store.send({ type: "SESSION", phase, agent: s.state });
    if (newError) store.send({ type: "ERROR" });
  };
  read();
  return session.subscribe(read);
}

/**
 * Tap to go live, tap to hang up, over the session — see this module's doc
 * for what it handles beyond the tap.
 *
 * Must be used inside the provider `mountClient()` installs. Call it ONCE per
 * page: it owns the session's mute and hang-up clock.
 *
 * @example A talk button and a composer
 * ```tsx
 * import { useTapToTalk } from "@alexkroman1/aai-ui";
 *
 * function Speaker() {
 *   const { live, phase, send, buttonProps } = useTapToTalk();
 *   return (
 *     <>
 *       <button type="button" {...buttonProps}>
 *         {phase === "connecting" ? "Connecting…" : live ? "Tap to hang up" : "Tap to talk"}
 *       </button>
 *       <form
 *         onSubmit={(e) => {
 *           e.preventDefault();
 *           const input = e.currentTarget.elements.namedItem("say") as HTMLInputElement;
 *           send(input.value);
 *           input.value = "";
 *         }}
 *       >
 *         <input name="say" placeholder="…or type" />
 *       </form>
 *     </>
 *   );
 * }
 * ```
 *
 * @param options - The talk key, the three clocks, what to await before
 *   dialing and the audio-session pin; see {@link UseTapToTalkOptions}.
 * @returns The phase, the live flag, the look and the controls; see
 *   {@link UseTapToTalkResult}.
 *
 * @public
 */
export function useTapToTalk(options: UseTapToTalkOptions = {}): UseTapToTalkResult {
  const session = useSessionCore();
  // The one session fact the view shows. Activity and errors reach the machine
  // through `feedSession`, never through a render.
  const phase = useSessionSelector(selectPhase);
  // The agent's state for `look`: it changes per turn, not per transcript delta.
  const agent = useSessionSelector(selectAgent);

  // Read per use by the machine's clocks, so new options need no restart.
  const timing = useRef(DEFAULT_TIMING);
  timing.current = {
    idleHangupMs: options.idleHangupMs ?? DEFAULT_TIMING.idleHangupMs,
    thinkingHangupMs: options.thinkingHangupMs ?? DEFAULT_TIMING.thinkingHangupMs,
    connectTimeoutMs: options.connectTimeoutMs ?? DEFAULT_TIMING.connectTimeoutMs,
  };
  const beforeConnect = useRef(options.beforeConnect);
  beforeConnect.current = options.beforeConnect;

  const pin = options.pinAudioSession === true;
  useEffect(() => {
    if (pin) pinVoiceAudioSession();
  }, [pin]);

  // Created in an effect (and stopped in its cleanup) so a StrictMode double
  // mount gets a fresh machine rather than a stopped one.
  const [store, setStore] = useState<TapToTalkStore | null>(null);
  useEffect(() => {
    const next = createTapToTalk(
      {
        connect: () => {
          const { running: up, started } = session.getSnapshot();
          if (!up) (started ? session.toggle : session.start)();
        },
        hangUp: () => session.disconnect(),
        cancel: () => session.cancel(),
        setMuted: (muted) => session.setMicMuted(muted),
      },
      () => timing.current,
      () => beforeConnect.current,
    );
    const unfeed = feedSession(next, session);
    setStore(next);
    return () => {
      unfeed();
      next.stop();
      setStore(null);
    };
  }, [session]);

  const view = useSyncExternalStore(
    store?.subscribe ?? NO_SUBSCRIPTION,
    store ? store.getView : () => IDLE_VIEW,
  );

  const toggle = useCallback(() => store?.send({ type: "TAP" }), [store]);
  const hangUp = useCallback(() => store?.send({ type: "HANG_UP" }), [store]);
  const send = useCallback(
    (text: string) => {
      if (!text.trim()) return;
      store?.send({ type: "TEXT" });
      session.sendText(text, { connect: true });
    },
    [store, session],
  );

  const key = options.key ?? "Space";
  useEffect(() => {
    if (key === false || typeof window === "undefined") return;
    const down = (event: KeyboardEvent): void => {
      if (event.code !== key || isTypingTarget(event.target)) return;
      event.preventDefault();
      if (!event.repeat) toggle();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [key, toggle]);

  const buttonProps = useMemo<UseTapToTalkResult["buttonProps"]>(() => {
    // The page-wide key already tapped; the button's own activation of the
    // same key (a click on keyup, for Space) would tap a second time.
    const guard = (event: { code: string; preventDefault(): void }): void => {
      if (key !== false && event.code === key) event.preventDefault();
    };
    return { onClick: toggle, onKeyDown: guard, onKeyUp: guard, "aria-pressed": view.live };
  }, [key, toggle, view.live]);

  const look = lookOf(phase, agent, view);
  return useMemo(
    () => ({
      phase,
      live: view.live,
      look,
      failed: view.failed,
      toggle,
      send,
      hangUp,
      buttonProps,
    }),
    [phase, view, look, toggle, send, hangUp, buttonProps],
  );
}

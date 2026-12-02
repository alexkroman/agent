// Copyright 2026 the AAI authors. MIT license.
// @vitest-environment jsdom
/**
 * The dot is the one thing every custom chrome's header rebuilt, and the three
 * things a reviewer cannot see are missing from a copy are the three asserted
 * here: that the palette lookup is EXHAUSTIVE (a `Record` over `AgentState`,
 * so a state added upstream is a compile error in the caller rather than an
 * unpainted dot), that the label falls back to `AGENT_STATE_LABELS` for every
 * state a page did not name, and that the pulse follows the state rather than a
 * prop the caller has to keep in step with it.
 */

import { render } from "@testing-library/react";
import { act } from "react";
import { describe, expect, test } from "vitest";
import { createMockSessionCore } from "../_react-test-utils.ts";
import { AGENT_STATE_LABELS } from "../agent-state-labels.ts";
import { SessionProvider } from "../context.ts";
import type { AgentState } from "../types.ts";
import { SessionStateDot, type SessionStateDotProps, StateDot } from "./session-state-dot.tsx";

const COLORS = {
  disconnected: "#111111",
  connecting: "#222222",
  ready: "#333333",
  listening: "#444444",
  thinking: "#555555",
  speaking: "#666666",
  error: "#777777",
} satisfies Record<AgentState, string>;

const STATES: readonly (keyof typeof COLORS)[] = [
  "disconnected",
  "connecting",
  "ready",
  "listening",
  "thinking",
  "speaking",
  "error",
];

function mount(state: AgentState, props: Partial<SessionStateDotProps> = {}) {
  const core = createMockSessionCore({ state });
  const view = render(
    <SessionProvider value={core}>
      <SessionStateDot colors={COLORS} {...props} />
    </SessionProvider>,
  );
  const wrapper = view.container.firstElementChild as HTMLElement;
  const dot = wrapper.firstElementChild as HTMLElement;
  const label = wrapper.lastElementChild as HTMLElement;
  return { core, view, wrapper, dot, label };
}

describe("SessionStateDot", () => {
  test.each(STATES)(
    "paints the %s dot from the palette, and titles it with the raw state",
    (state) => {
      const { dot } = mount(state);
      expect(dot).toHaveStyle({ backgroundColor: hex(COLORS[state]) });
      expect(dot).toHaveAttribute("title", state);
    },
  );

  test("writes the colour to `color` too, so a currentColor glow needs no palette restated", () => {
    const { dot } = mount("listening");
    expect(dot).toHaveStyle({ color: hex(COLORS.listening) });
  });

  test.each(STATES)("labels %s from AGENT_STATE_LABELS when given no words of its own", (state) => {
    expect(mount(state).label.textContent).toBe(AGENT_STATE_LABELS[state]);
  });

  test("a partial `labels` overrides the named states and leaves the rest to the defaults", () => {
    const labels = { speaking: "Narrating", thinking: "PROCESSING" };
    expect(mount("speaking", { labels }).label).toHaveTextContent(/^Narrating$/);
    expect(mount("thinking", { labels }).label).toHaveTextContent(/^PROCESSING$/);
    expect(mount("listening", { labels }).label.textContent).toBe(AGENT_STATE_LABELS.listening);
  });

  test("pulses while listening and (faster) while thinking", () => {
    // Longhands, not the shorthand: its serialisation order is the DOM's choice.
    expect(mount("listening").dot.style).toMatchObject({
      animationName: "aai-pulse",
      animationDuration: "1500ms",
    });
    expect(mount("thinking").dot.style).toMatchObject({
      animationName: "aai-pulse",
      animationDuration: "800ms",
    });
  });

  test.each(["disconnected", "connecting", "ready", "speaking", "error"] as const)(
    "is still while %s",
    (state) => {
      expect(mount(state).dot).toHaveStyle({ animation: "none" });
    },
  );

  test("pulse={false} keeps every state still", () => {
    expect(mount("listening", { pulse: false }).dot).toHaveStyle({ animation: "none" });
    expect(mount("thinking", { pulse: false }).dot).toHaveStyle({ animation: "none" });
  });

  test("follows the session: a state change repaints without a re-mount", () => {
    const { core, dot, label } = mount("ready");
    act(() => core.update({ state: "thinking" }));
    expect(dot).toHaveStyle({ backgroundColor: hex(COLORS.thinking) });
    expect(label.textContent).toBe(AGENT_STATE_LABELS.thinking);
  });

  test("a state the palette does not name is painted from the theme", () => {
    // `#18181B` is the default theme's primary, which `ready` takes.
    expect(mount("ready", { colors: { speaking: "#123456" } }).dot).toHaveStyle({
      backgroundColor: hex("#18181B"),
    });
    expect(mount("ready", { colors: undefined }).dot).toHaveStyle({
      backgroundColor: hex("#18181B"),
    });
  });

  test("a coarse group paints every state in it, and an exact state wins over its group", () => {
    const colors = { idle: "#111111", live: "#222222", busy: "#333333", speaking: "#444444" };
    expect(mount("disconnected", { colors }).dot).toHaveStyle({ backgroundColor: hex("#111111") });
    expect(mount("connecting", { colors }).dot).toHaveStyle({ backgroundColor: hex("#111111") });
    expect(mount("ready", { colors }).dot).toHaveStyle({ backgroundColor: hex("#222222") });
    expect(mount("listening", { colors }).dot).toHaveStyle({ backgroundColor: hex("#222222") });
    expect(mount("thinking", { colors }).dot).toHaveStyle({ backgroundColor: hex("#333333") });
    expect(mount("speaking", { colors }).dot).toHaveStyle({ backgroundColor: hex("#444444") });
    // `error` has no group: its red is semantic and only an exact key replaces it.
    expect(mount("error", { colors }).dot).toHaveStyle({ backgroundColor: hex("#B3261E") });
    expect(mount("error", { colors: { ...colors, error: "#555555" } }).dot).toHaveStyle({
      backgroundColor: hex("#555555"),
    });
  });

  test("with no palette the idle dot is the theme's text at half strength over its ground", () => {
    const { dot } = mount("disconnected", { colors: undefined });
    // jsdom normalises the hex arguments to rgb(); the mix and the share are
    // what this pins — the default theme's text, half over its ground.
    // (jsdom has both dropped and spelled out the default 50% shares; either
    // serialisation is the same mix.)
    expect(dot.style.background).toMatch(
      /^color-mix\(in srgb, rgb\(24, 24, 27\)(?: 50%)?, rgb\(250, 250, 250\)(?: 50%)?\)$/,
    );
  });

  test("a state this version does not know gets a colour and its raw value as the label", () => {
    const { dot, label } = mount("transferring", { colors: undefined });
    expect(label.textContent).toBe("transferring");
    expect(dot.style.background).not.toBe("");
    expect(dot).toHaveStyle({ animation: "none" });
  });

  test("exposes the state on the wrapper for a chrome's own CSS", () => {
    expect(mount("error").wrapper.dataset.state).toBe("error");
  });

  test("dotClassName REPLACES the default size; className and labelClassName are appended", () => {
    const plain = mount("ready");
    expect(plain.dot).toHaveClass("w-2", "h-2");
    expect(plain.dot).toHaveClass("rounded-full");

    const sized = mount("ready", {
      dotClassName: "w-2.5 h-2.5",
      className: "text-xs",
      labelClassName: "uppercase",
    });
    expect(sized.dot).toHaveClass("w-2.5", "h-2.5");
    expect(sized.dot).not.toHaveClass("w-2");
    expect(sized.dot).not.toHaveClass("h-2");
    expect(sized.dot).toHaveClass("rounded-full");
    expect(sized.wrapper).toHaveClass("inline-flex");
    expect(sized.wrapper).toHaveClass("text-xs");
    expect(sized.label).toHaveClass("uppercase", { exact: true });
  });
});

describe("StateDot", () => {
  test("is the shared dot: a colour and a pulse length, nothing read from a session", () => {
    const { container } = render(<StateDot color="#abcdef" pulseMs={1600} className="w-1 h-1" />);
    const dot = container.firstElementChild as HTMLElement;
    expect(dot).toHaveStyle({ backgroundColor: hex("#abcdef") });
    // The inline longhands, as written: a computed duration reads `1.6s`.
    expect(dot.style).toMatchObject({
      animationName: "aai-pulse",
      animationDuration: "1600ms",
      animationTimingFunction: "ease-in-out",
      animationIterationCount: "infinite",
    });
    expect(dot).toHaveClass("w-1", "h-1");
  });

  test("a null pulse is a still dot", () => {
    const { container } = render(<StateDot color="#abcdef" pulseMs={null} />);
    expect(container.firstElementChild).toHaveStyle({ animation: "none" });
  });
});

/** jsdom normalises a hex colour to `rgb(r, g, b)`; compare in that form. */
function hex(color: string): string {
  const n = Number.parseInt(color.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

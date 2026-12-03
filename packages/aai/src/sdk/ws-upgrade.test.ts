// Copyright 2025 the AAI authors. MIT license.

import { describe, expect, test, vi } from "vitest";
import { parseWsUpgradeParams } from "./ws-upgrade.ts";

describe("parseWsUpgradeParams", () => {
  test("returns defaults for URL with no query params", () => {
    expect(parseWsUpgradeParams("/websocket")).toEqual({
      resumeFrom: undefined,
      skipGreeting: false,
    });
  });

  test("extracts sessionId and sets skipGreeting", () => {
    expect(parseWsUpgradeParams("/ws?sessionId=abc-123")).toEqual({
      resumeFrom: "abc-123",
      skipGreeting: true,
    });
  });

  test("a `resume` param without an id is not a resume", () => {
    expect(parseWsUpgradeParams("/ws?resume=1")).toEqual({ skipGreeting: false });
  });

  test("handles full URL with query params", () => {
    expect(parseWsUpgradeParams("ws://localhost:3000/websocket?sessionId=s1")).toEqual({
      resumeFrom: "s1",
      skipGreeting: true,
    });
  });

  test("treats an empty sessionId as absent (no resume, greeting kept)", () => {
    // An empty `?sessionId=` is not a resumable session; it must not become a
    // defined-but-empty resumeFrom (which would also suppress the greeting).
    expect(parseWsUpgradeParams("/ws?sessionId=")).toEqual({ skipGreeting: false });
  });

  test("does not truncate a query value containing a literal '?'", () => {
    // Slicing from the first "?" (not split[1]) keeps the whole query string,
    // so a param AFTER one whose value contains "?" is still seen.
    // (`sessionId` can no longer carry a literal "?" — see the shape guard
    // below — so the truncation this pins is shown on another param.)
    expect(parseWsUpgradeParams("/ws?other=a?b&sessionId=s1")).toEqual({
      resumeFrom: "s1",
      skipGreeting: true,
    });
  });

  // The id becomes the key of the runtime's session and ctx.state maps, and
  // presenting it claims (and evicts) that session — on a PUBLIC, auth-free
  // endpoint. Measured before this guard: a 16 000-character id was accepted
  // verbatim, as were traversal- and NUL-shaped strings.
  test("ignores an id that could not have been minted by the server", () => {
    for (const bad of [
      "x".repeat(129),
      "../../etc/passwd",
      "a/../../admin",
      "'; DROP TABLE agents;--",
      "has space",
      "nul\u0000byte",
      "emoji-🙂",
    ]) {
      const out = parseWsUpgradeParams(`/websocket?sessionId=${encodeURIComponent(bad)}`);
      // Soft, and labelled with the shape: a loosened guard usually admits a
      // whole class of ids, and which ones got through is the finding.
      expect.soft(out.resumeFrom, JSON.stringify(bad)).toBeUndefined();
      // Not resuming, so the greeting must still play.
      expect.soft(out.skipGreeting, JSON.stringify(bad)).toBe(false);
    }
  });

  test("accepts the shapes the server actually mints", () => {
    for (const ok of [crypto.randomUUID(), "a", "A-Z_0-9-abc", "x".repeat(128)]) {
      expect.soft(parseWsUpgradeParams(`/websocket?sessionId=${ok}`).resumeFrom, ok).toBe(ok);
    }
  });

  test("location is passed through, whitespace-normalized, and bounded", () => {
    const addr = "123 Example St, Portland, OR 97201";
    const q = (v: string) => parseWsUpgradeParams(`/websocket?location=${encodeURIComponent(v)}`);
    expect(q(addr)).toEqual({ skipGreeting: false, clientLocation: addr });
    expect(q("  123 Example St,\n Portland\u0000, OR  ").clientLocation).toBe(
      "123 Example St, Portland , OR",
    );
    expect(q("   ").clientLocation).toBeUndefined();
    expect(q("x".repeat(201)).clientLocation).toBeUndefined();
    expect(parseWsUpgradeParams("/websocket")).toEqual({ skipGreeting: false });
  });

  test("client names the device, and an unusable one is dropped rather than refused", () => {
    const q = (v: string) => parseWsUpgradeParams(`/websocket?client=${encodeURIComponent(v)}`);
    expect(q("kitchen-speaker_2")).toEqual({ skipGreeting: false, clientId: "kitchen-speaker_2" });
    for (const bad of ["", "has space", "a/b", "x".repeat(65)]) {
      expect.soft(q(bad).clientId, JSON.stringify(bad)).toBeUndefined();
    }
  });

  test("phone is normalized to E.164, and an invalid one is dropped with a warning that omits it", () => {
    const warn = vi.fn();
    const q = (v: string) =>
      parseWsUpgradeParams(`/websocket?phone=${encodeURIComponent(v)}`, { warn });
    expect(q("+1 (503) 555-0123")).toEqual({ skipGreeting: false, clientPhone: "+15035550123" });
    expect(warn).not.toHaveBeenCalled();
    expect(q("5035550123")).toEqual({ skipGreeting: false });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("5035550123");
    // Absent or blank is no report at all, not an invalid one.
    expect(q("  ")).toEqual({ skipGreeting: false });
    expect(parseWsUpgradeParams("/websocket", { warn })).toEqual({ skipGreeting: false });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test("tz is checked against known zones and canonicalized; an unknown one is dropped with a warning", () => {
    const warn = vi.fn();
    const q = (v: string) =>
      parseWsUpgradeParams(`/websocket?tz=${encodeURIComponent(v)}`, { warn });
    expect(q("America/New_York")).toEqual({
      skipGreeting: false,
      clientTimeZone: "America/New_York",
    });
    expect(q(" america/new_york ").clientTimeZone).toBe("America/New_York");
    // A `+` in a zone name survives the query string.
    expect(q("Etc/GMT+5").clientTimeZone).toBe("Etc/GMT+5");
    expect(warn).not.toHaveBeenCalled();
    expect(q("Mars/Olympus_Mons")).toEqual({ skipGreeting: false });
    expect(q("x".repeat(65))).toEqual({ skipGreeting: false });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("Mars");
    expect(q("   ")).toEqual({ skipGreeting: false });
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

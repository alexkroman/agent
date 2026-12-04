// Copyright 2026 the AAI authors. MIT license.
/**
 * `scripts/_assert-deps-in-sync.mjs` refuses a `node_modules` installed for
 * another commit before a suite fails to resolve an import because of it
 * (#2018). Its decision is `_deps-drift.mjs`, which imports nothing, so it is
 * imported here as a real value and driven with injected reads and a fake
 * install: no filesystem or subprocess is touched.
 */

import { describe, expect, test, vi } from "vitest";
import { sole } from "./_gate-support.ts";

type Read = () => { installed: string | null; wanted: string | null };
type Outcome = "in-sync" | "installed" | "drifted";

const { depsDrift, decideDepsSync, INSTALL_COMMAND } =
  sole(
    import.meta.glob<{
      depsDrift: (installed: string | null, wanted: string | null) => string | null;
      decideDepsSync: (deps: {
        read: Read;
        install: () => boolean;
        autoInstall: boolean;
        log: (line: string) => void;
      }) => Outcome;
      INSTALL_COMMAND: string;
    }>("../../../scripts/_deps-drift.mjs", { eager: true }),
  ) ?? {};

const LOCK = "lockfileVersion: '9.0'\n";
const MOVED = `${LOCK}  jsdom: 31.0.1\n`;

test("_deps-drift.mjs exports the decision and the fix", () => {
  expect(depsDrift).toBeTypeOf("function");
  expect(decideDepsSync).toBeTypeOf("function");
  expect(INSTALL_COMMAND).toBe("pnpm install --frozen-lockfile");
});

describe("depsDrift", () => {
  test("an installed copy that matches is in sync, one that differs is drift", () => {
    expect(depsDrift?.(LOCK, LOCK)).toBeNull();
    expect(depsDrift?.(LOCK, MOVED)).toMatch(/different pnpm-lock\.yaml/);
  });

  test("a missing copy on either side is not ours to judge", () => {
    expect(depsDrift?.(null, LOCK)).toBeNull();
    expect(depsDrift?.(LOCK, null)).toBeNull();
  });
});

describe("decideDepsSync", () => {
  const run = (reads: ReturnType<Read>[], { autoInstall = false, installs = true } = {}) => {
    const read = vi.fn<Read>();
    for (const r of reads) read.mockReturnValueOnce(r);
    const install = vi.fn(() => installs);
    const log = vi.fn<(line: string) => void>();
    const outcome = decideDepsSync?.({ read, install, autoInstall, log });
    return { outcome, install, lines: log.mock.calls.map(([line]) => line) };
  };

  test("in sync: nothing installed, nothing said", () => {
    const { outcome, install, lines } = run([{ installed: LOCK, wanted: LOCK }]);
    expect(outcome).toBe("in-sync");
    expect(install).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });

  test("drift without autoInstall names the fix and installs nothing", () => {
    const { outcome, install, lines } = run([{ installed: LOCK, wanted: MOVED }]);
    expect(outcome).toBe("drifted");
    expect(install).not.toHaveBeenCalled();
    expect(lines.join("\n")).toContain(INSTALL_COMMAND);
  });

  test("drift with autoInstall installs, then re-reads to confirm", () => {
    const { outcome, install } = run(
      [
        { installed: LOCK, wanted: MOVED },
        { installed: MOVED, wanted: MOVED },
      ],
      { autoInstall: true },
    );
    expect(install).toHaveBeenCalledOnce();
    expect(outcome).toBe("installed");
  });

  test("a failed install, or one that left the drift, is still drift", () => {
    expect(
      run([{ installed: LOCK, wanted: MOVED }], { autoInstall: true, installs: false }).outcome,
    ).toBe("drifted");
    expect(
      run(
        [
          { installed: LOCK, wanted: MOVED },
          { installed: LOCK, wanted: MOVED },
        ],
        { autoInstall: true },
      ).outcome,
    ).toBe("drifted");
  });
});

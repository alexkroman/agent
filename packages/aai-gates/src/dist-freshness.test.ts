// Copyright 2026 the AAI authors. MIT license.
/**
 * `scripts/_assert-dist-fresh.mjs` stands between a signature edit and the
 * three scripts that read the BUILT declarations (`api-report.mjs`,
 * `api-contracts.mjs`, `docs-markdown.mjs`). Run without a rebuild, they used
 * to report the surface as it was before the edit (#1899).
 *
 * Its decision lives in `_dist-freshness.mjs`, which imports nothing, so it is
 * imported here as a real value and driven through injected measurements and
 * a fake build: no filesystem or subprocess is touched.
 */

import { describe, expect, test, vi } from "vitest";
import { sole } from "./_gate-support.ts";

type Measured = {
  name: string;
  newestSource: number;
  entries: { types: string; mtime: number | null }[];
}[];
type Outcome = "fresh" | "built" | "failed";
type Deps = {
  measure: (root: string) => Measured;
  build: (root: string) => void;
  stamp?: (root: string) => void;
  env: Record<string, string | undefined>;
  log: (line: string) => void;
};

const { staleDist, decideDistFreshness } =
  sole(
    import.meta.glob<{
      staleDist: (measured: Measured) => string[];
      decideDistFreshness: (root: string, label: string, deps: Deps) => Outcome;
    }>("../../../scripts/_dist-freshness.mjs", { eager: true }),
  ) ?? {};

const pkg = (newestSource: number, ...mtimes: (number | null)[]) => ({
  name: "@alexkroman1/aai",
  newestSource,
  entries: mtimes.map((mtime, i) => ({ types: `./dist/e${i}.d.ts`, mtime })),
});

describe("staleDist", () => {
  test("is importable", () => {
    expect(typeof staleDist).toBe("function");
    expect(typeof decideDistFreshness).toBe("function");
  });

  test("declarations newer than every source are fresh", () => {
    expect(staleDist?.([pkg(100, 200, 150)])).toEqual([]);
  });

  test("ONE entry older than the newest source makes the package stale", () => {
    expect(staleDist?.([pkg(160, 200, 150)])).toEqual([
      "@alexkroman1/aai: dist/*.d.ts older than src/",
    ]);
  });

  test("a missing declaration is named", () => {
    expect(staleDist?.([pkg(100, 200, null)])).toEqual([
      "@alexkroman1/aai: ./dist/e1.d.ts missing",
    ]);
  });
});

describe("decideDistFreshness", () => {
  const run = (measured: Measured, env: Deps["env"], build = vi.fn()) => {
    const lines: string[] = [];
    const stamp = vi.fn();
    const outcome = decideDistFreshness?.("/repo", "t", {
      measure: () => measured,
      build,
      stamp,
      env,
      log: (line) => lines.push(line),
    });
    return { outcome, build, stamp, lines };
  };

  test("does not build when dist is fresh", () => {
    const { outcome, build, lines } = run([pkg(100, 200)], {});
    expect(outcome).toBe("fresh");
    expect(build).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });

  test("builds (rather than failing) when dist only LOOKS stale outside turbo", () => {
    const { outcome, build } = run([pkg(300, 200)], {});
    expect(outcome).toBe("built");
    expect(build).toHaveBeenCalledWith("/repo");
  });

  test("never builds under turbo, and names `pnpm build`", () => {
    const { outcome, build, lines } = run([pkg(300, 200)], { TURBO_HASH: "abc" });
    expect(outcome).toBe("failed");
    expect(build).not.toHaveBeenCalled();
    expect(lines.join("\n")).toContain("pnpm build");
  });

  test("a failing build fails rather than reading the old dist", () => {
    const build = vi.fn(() => {
      throw new Error("tsc exited 2");
    });
    const { outcome, lines } = run([pkg(300, 200)], {}, build);
    expect(outcome).toBe("failed");
    expect(lines.join("\n")).toContain("tsc exited 2");
  });

  // A turbo cache hit does not rewrite dist/, so without the stamp a
  // byte-correct dist kept LOOKING stale and every later run repeated a no-op
  // build (#1956). Stamp only what a successful build just vouched for.
  test("stamps dist fresh after a successful build, so a cache hit is paid for once", () => {
    const { outcome, build, stamp } = run([pkg(300, 200)], {});
    expect(outcome).toBe("built");
    expect(stamp).toHaveBeenCalledWith("/repo");
    expect(build.mock.invocationCallOrder[0]).toBeLessThan(stamp.mock.invocationCallOrder[0] ?? 0);
  });

  test("never stamps when nothing was built, or the build failed", () => {
    expect(run([pkg(100, 200)], {}).stamp).not.toHaveBeenCalled();
    expect(run([pkg(300, 200)], { TURBO_HASH: "abc" }).stamp).not.toHaveBeenCalled();
    const failing = vi.fn(() => {
      throw new Error("tsc exited 2");
    });
    expect(run([pkg(300, 200)], {}, failing).stamp).not.toHaveBeenCalled();
  });
});

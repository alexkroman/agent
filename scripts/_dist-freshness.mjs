// Copyright 2026 the AAI authors. MIT license.
/**
 * The decision behind `_assert-dist-fresh.mjs`, with every effect injected.
 *
 * Imports nothing, so `aai-gates` can import it as a real value
 * (`dist-freshness.test.ts`) without reaching a `node:` builtin; the
 * filesystem walk and the `pnpm build` subprocess live in the caller.
 */

/**
 * The packages whose declarations are missing or older than their sources, each
 * with a one-line reason.
 *
 * @param {{ name: string, newestSource: number, entries: { types: string, mtime: number | null }[] }[]} measured
 * @returns {string[]}
 */
export function staleDist(measured) {
  const reasons = [];
  for (const { name, newestSource, entries } of measured) {
    const missing = entries.filter((entry) => entry.mtime === null);
    if (missing.length > 0) {
      reasons.push(`${name}: ${missing.map((entry) => entry.types).join(", ")} missing`);
      continue;
    }
    const oldest = Math.min(...entries.map((entry) => entry.mtime ?? 0));
    if (entries.length > 0 && oldest < newestSource) {
      reasons.push(`${name}: dist/*.d.ts older than src/`);
    }
  }
  return reasons;
}

/**
 * Build when `dist` looks stale outside turbo; refuse inside turbo, where a
 * nested build races sibling tasks reading `dist/`.
 *
 * @param {string} root
 * @param {string} label - the calling script, for messages
 * @param {{
 *   measure: (root: string) => { name: string, newestSource: number, entries: { types: string, mtime: number | null }[] }[],
 *   build: (root: string) => void,
 *   stamp?: (root: string) => void,
 *   env: Record<string, string | undefined>,
 *   log: (line: string) => void,
 * }} deps
 * @returns {"fresh" | "built" | "failed"}
 */
export function decideDistFreshness(root, label, { measure, build, stamp, env, log }) {
  const reasons = staleDist(measure(root));
  if (reasons.length === 0) return "fresh";
  const list = reasons.map((reason) => `  ${reason}`).join("\n");
  if (env.TURBO_HASH) {
    log(
      `${label}: the declarations it reads look stale:\n${list}\n\n` +
        "This runs under turbo, where a nested build would race sibling tasks. " +
        "Declare `build` in the task's dependsOn, or run `pnpm build` first.",
    );
    return "failed";
  }
  log(`${label}: the declarations it reads look stale — running \`pnpm build\`:\n${list}`);
  try {
    build(root);
  } catch (err) {
    log(
      `\n${label}: \`pnpm build\` failed (${err instanceof Error ? err.message : err}). ` +
        "Fix the build, then re-run; reading the old dist/*.d.ts would report a surface " +
        "that is not the one in src/.",
    );
    return "failed";
  }
  // The build succeeded, so turbo has just confirmed `dist` matches its
  // inputs — but a cache HIT does not rewrite it, so the mtimes still look
  // stale and every later run would repeat this no-op build (#1956). Stamp
  // them now: the guess then matches what turbo decided.
  stamp?.(root);
  return "built";
}

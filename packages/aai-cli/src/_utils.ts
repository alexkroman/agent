// Copyright 2025 the AAI authors. MIT license.
import { readFileSync, type Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
// The `/utils` subpath is deliberately zod-free, so re-exporting from it
// keeps `aai --help` from paying zod's startup cost (the root barrel would).
import { errorMessage, omitUndefined } from "@alexkroman1/aai/utils";
import { CliError } from "./_output.ts";

export { errorDetail, errorMessage } from "@alexkroman1/aai/utils";

/**
 * The file that marks a directory as an agent project — the single source
 * for the entry filename every command checks or scaffolds.
 */
export const AGENT_ENTRY = "agent.ts";

/** Resolve the working directory from INIT_CWD or process.cwd(). */
export function resolveCwd(): string {
  return process.env.INIT_CWD || process.cwd();
}

/** The `code` of a Node errno-style error (`"ENOENT"`, `"EPIPE"`, …), or undefined. */
export function errorCode(err: unknown): string | undefined {
  return err instanceof Error && "code" in err && typeof err.code === "string"
    ? err.code
    : undefined;
}

/** True when `err` is a filesystem EEXIST error (target already exists). */
export function isEexist(err: unknown): boolean {
  return errorCode(err) === "EEXIST";
}

/** Validate that a module's default export is a valid agent definition. Throws if invalid. */
export function validateAgentExport(mod: unknown): void {
  // `new Object(mod)` is the boxing a property read on a primitive does
  // implicitly, so this reads `name` exactly as `mod?.name` did.
  const name: unknown =
    mod === null || mod === undefined ? undefined : Reflect.get(new Object(mod), "name");
  if (!name || typeof name !== "string") {
    throw new CliError("invalid_agent", "agent.ts must export default agent({ name: ... })");
  }
}

/** The fields of an installed package's manifest that this CLI reads. */
export type PackageManifest = {
  bin?: string | Record<string, string>;
  version?: string;
};

/**
 * Read and parse a package.json SYNCHRONOUSLY.
 *
 * Separate from {@link binFromPackageJson} so a caller that needs two fields
 * pays for one read and one parse. `resolveTsc` needed exactly that: it read
 * the TypeScript manifest for the bin and then again for the version, on a
 * path that runs after every settled write burst in the studio.
 */
export function readPackageJson(pkgJsonPath: string): PackageManifest {
  return JSON.parse(readFileSync(pkgJsonPath, "utf-8")) as PackageManifest;
}

/**
 * Absolute path of `binName`'s script declared by `manifest`, which was read
 * from `pkgJsonPath` — or undefined when the package declares no such bin.
 * Handles both `"bin": "script.js"` and `"bin": { name: "script.js" }`.
 */
export function binFromManifest(
  pkgJsonPath: string,
  manifest: PackageManifest,
  binName: string,
): string | undefined {
  const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.[binName];
  return bin ? path.join(path.dirname(pkgJsonPath), bin) : undefined;
}

/** {@link binFromManifest} for a caller that needs nothing else from the file. */
export function binFromPackageJson(pkgJsonPath: string, binName: string): string | undefined {
  return binFromManifest(pkgJsonPath, readPackageJson(pkgJsonPath), binName);
}

export async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read a UTF-8 file, or `undefined` when it does not exist (ENOENT). Any other
 * failure (EACCES, EISDIR, …) throws: an unreadable file is not an absent one.
 */
export async function readTextIfPresent(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, "utf-8");
  } catch (err) {
    if (errorCode(err) === "ENOENT") return undefined;
    throw err;
  }
}

/**
 * Write `text` to `filePath` through a temp file in the same directory and a
 * rename, so a reader (or a crash) never sees a half-written file — rename on
 * one filesystem is atomic. The temp name carries the pid AND a random suffix,
 * so two writers in one process cannot collide on it, and it is removed when
 * the rename fails rather than left beside the target.
 *
 * `mode` is applied to the temp file with an explicit `chmod` (a `writeFile`
 * mode is narrowed by the umask), and the rename carries it to the target —
 * so an existing file keeps, or is tightened to, exactly that mode. The parent
 * directory must exist.
 */
export async function writeFileAtomic(
  filePath: string,
  text: string,
  opts: { mode?: number | undefined } = {},
): Promise<void> {
  const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await fs.writeFile(tmpPath, text, omitUndefined({ mode: opts.mode }));
    if (opts.mode !== undefined) await fs.chmod(tmpPath, opts.mode);
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Read and parse a JSON file. Returns null only when the file does not exist
 * (ENOENT — the "optional file" case). A file that exists but cannot be read
 * (EACCES, …) or parsed throws instead: treating a corrupted file as absent
 * hides real problems — e.g. a corrupted `.aai/project.json` would silently
 * deploy under a NEW slug, orphaning the live deployment.
 */
export async function readJson(filePath: string): Promise<unknown> {
  const raw = await readTextIfPresent(filePath);
  if (raw === undefined) return null;
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw CliError.wrap(err, "invalid_json", `Invalid JSON in ${filePath}: ${errorMessage(err)}`);
  }
}

/**
 * Write `data` as pretty-printed JSON (+ trailing newline), creating parent dirs.
 *
 * Writes to a temp file in the same directory, then renames it into place.
 * A plain `writeFile` can be observed (or left, on crash) half-written; a
 * torn config.json fails `JSON.parse`, reads back as `{}`, and the next
 * read-modify-write silently wipes fields like `approvedServers`. Rename on
 * the same filesystem is atomic, so readers only ever see a complete file.
 *
 * Atomic per WRITE is not atomic per read-modify-write: two concurrent CLI
 * processes still lose each other's *updates* (last rename wins). That was
 * long documented here as acceptable "for these small user-config files",
 * and it is — for `.aai/project.json`, which is per-directory. It is NOT
 * acceptable for the GLOBAL config, where it dropped the API key a
 * successful `aai login` had just reported saving. Every global-config
 * update therefore goes through `updateGlobalConfig` in `_config.ts`, which
 * holds a cross-process lock around the read and the write.
 *
 * `mode` restricts the file's permissions (the rename carries the temp
 * file's mode to the destination, so an existing world-readable file is
 * tightened on the next write). The parent directory is created 0o700 in
 * that case so a fresh config dir never goes through a readable window.
 */
export async function writeJson(
  filePath: string,
  data: unknown,
  opts: { mode?: number } = {},
): Promise<void> {
  // The directory's mode is not the file's: any requested file mode means a
  // private (0o700) parent, so the guard and the value differ on purpose.
  const dirMode = opts.mode === undefined ? undefined : 0o700;
  await fs.mkdir(path.dirname(filePath), { recursive: true, ...omitUndefined({ mode: dirMode }) });
  await writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`, opts);
}

/**
 * Code-unit ordering, never `localeCompare`.
 *
 * With no explicit locale `localeCompare` answers to the runtime's ICU default,
 * so the same project would produce a differently-ordered artifact on a
 * different machine — which is why the repo's own generated files sort this way.
 * The reproducibility this protects is real in both callers: the scaffold's
 * `pnpm-workspace.yaml` overrides, and the unrun-spec report.
 */
export function compareCodeUnits(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Strip trailing slashes, so a `${base}/...` join cannot produce `//path`.
 *
 * Here rather than beside its first caller because BOTH callers need it and
 * `_agent.ts` — where it lived — is a module `workflow.test.ts` mocks whole, so
 * importing a pure helper from there breaks the mock. `workflow.ts`'s local copy
 * took `/\/$/` — ONE slash — against this `/\/+$/`, so the two disagreed on the
 * only input either was written for.
 */
export function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

/** How many names a capped list prints before it starts counting. */
export const MAX_NAMED_ITEMS = 10;

/**
 * A list as one phrase — the first {@link MAX_NAMED_ITEMS} names, then a count.
 *
 * One definition because a user reads this wording from two different commands:
 * the unrun-spec report (`aai test`) and the "no such project" hint
 * (`aai pull`). Both open-coded the same slice, the same arithmetic and the same
 * `, and N more`, so the cap could drift between two messages one CLI prints.
 *
 * Here rather than in `_ui.ts` because this is a pure formatter and that module
 * is the OUTPUT seam specs mock — `studio.test.ts` replaces it with a bare
 * factory, which drops every export the factory does not list.
 */
export function formatCappedList(items: readonly string[], max = MAX_NAMED_ITEMS): string {
  const named = items.slice(0, max).join(", ");
  const rest = items.length - max;
  return rest > 0 ? `${named}, and ${rest} more` : named;
}

/**
 * Origin of `url`, or `null` when it is not an absolute http(s) URL.
 *
 * Non-HTTP schemes are rejected rather than returned: `new URL()` yields the
 * opaque origin `"null"` for them, which would otherwise flow on as if it
 * were a real origin.
 */
export function serverOrigin(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return parsed.origin;
}

/**
 * A `--server` value, trimmed, or a usage error. The ONE rule for the flag
 * that decides where the API key goes: `defineExec` applies it to every
 * command declaring `--server`, and `resolveServerUrl` again for a caller that
 * is not a command. PROVIDED is the test, not truthy — `--server=` read as
 * "not given" sent the key to the default origin.
 */
export function parseServerFlag(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (serverOrigin(text) === null) {
    throw new CliError(
      "usage",
      `--server must be an absolute http(s) URL; got ${JSON.stringify(value)}.`,
      {
        hint: "Pass e.g. `--server https://example.com`, or leave --server out to use the project's server.",
      },
    );
  }
  return text;
}

/** `lstat`, or null when nothing is there — the link itself, never its target. */
export async function lstatOrNull(p: string): Promise<Stats | null> {
  try {
    return await fs.lstat(p);
  } catch (err) {
    if (errorCode(err) === "ENOENT") return null;
    throw err;
  }
}

/**
 * A flag value as a whole number in `[min, max]`, or `undefined` when it is
 * not one — DECIMAL DIGITS ONLY.
 *
 * `Number()` is not a parser for this: it reads `0x10` as 16, `1e3` as 1000,
 * `""`/`"  "` as 0 and `1.0` as 1, so `--port 0x10` bound port 16 and
 * `--limit ""` asked for zero runs, each without a word.
 */
export function parseDecimalInt(raw: string, min: number, max: number): number | undefined {
  if (!/^\d{1,15}$/.test(raw)) return undefined;
  const n = Number(raw);
  return n >= min && n <= max ? n : undefined;
}

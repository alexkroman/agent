// Copyright 2026 the AAI authors. MIT license.
/**
 * A `process.env` read at MODULE scope in the project's own code.
 *
 * On the platform a deployed guest's agent env comes from the boot file at
 * `AAI_AGENT_ENV_PATH` and is never merged into `process.env`
 * (`aai-server/src/guest/boot-env.ts`). So `const KEY = process.env.KEY` at
 * the top of `agent.ts` works under `aai dev` / `aai start` and is silently
 * `undefined` once deployed — the bug behind #1815. A read INSIDE a function
 * body (a tool's `execute`, a resolver, a hook) is no better on the platform,
 * but it is not evaluated at import, and the remedy there (`ctx.env`) is in
 * reach of the author; module scope is where the mistake is unambiguous.
 *
 * ## A real parse, from the bundler the CLI already ships
 *
 * `_workflow-determinism.ts` explains why a line scan cannot decide a function
 * boundary and why a native parser may not join the CLI's runtime deps. This
 * needs no new one: Vite 8 re-exports rolldown's own Oxc parser (`parseSync`),
 * the same parser that is about to read the file for the bundle anyway.
 *
 * ## It WARNS
 *
 * The same posture as `determinismWarnings`: a module-scope read can be
 * deliberate (a self-hosted `aai start`, whose env IS `process.env`), and a
 * build must not stop over it. `process.env.NODE_ENV` is exempt — the bundler
 * replaces it, so it is not a runtime read at all.
 *
 * @module
 */

import { realpathSync } from "node:fs";
import path from "node:path";
import { type PluginOption, parseSync } from "vite";

/** One module-scope `process.env` read. */
export type ModuleScopeEnvRead = {
  /** Relative to the project root, POSIX separators, so `file:line` is copy-pasteable. */
  file: string;
  /** 1-indexed. */
  line: number;
  /** The key read (`process.env.KEY`, `process.env["KEY"]`), or undefined for a whole-object use. */
  key: string | undefined;
  /** The source line, trimmed. */
  text: string;
};

/** The one key the bundler replaces at build time. */
const EXEMPT_KEY = "NODE_ENV";

/** Extensions the bundle can carry a user module in — the rest are not code. */
const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;

/** A parsed node, read structurally: the walk only needs `type` and children. */
type AstNode = { type: string; start: number; [key: string]: unknown };

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string"
  );
}

/** `process.env`, exactly — a non-computed `env` on the identifier `process`. */
function isProcessEnv(node: AstNode): boolean {
  if (node.type !== "MemberExpression" || node.computed === true) return false;
  const object = node.object as AstNode;
  const property = node.property as AstNode;
  return (
    object.type === "Identifier" &&
    object.name === "process" &&
    property.type === "Identifier" &&
    property.name === "env"
  );
}

/** The key a member access on `process.env` names, when it names one statically. */
function memberKey(member: AstNode): string | undefined {
  const property = member.property as AstNode;
  if (member.computed !== true && property.type === "Identifier") return property.name as string;
  if (property.type === "Literal" && typeof property.value === "string") return property.value;
  return undefined;
}

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

/**
 * Whether `node`'s children run LATER than the module's own evaluation.
 *
 * A function body, and an instance field initializer (it runs per `new`). A
 * `static` field and a `static {}` block run when the class is defined, so they
 * stay module scope.
 */
function defersChildren(node: AstNode): boolean {
  if (FUNCTION_TYPES.has(node.type)) return true;
  return (
    (node.type === "PropertyDefinition" || node.type === "AccessorProperty") && node.static !== true
  );
}

function parserLang(file: string): "ts" | "tsx" | "js" | "jsx" {
  if (file.endsWith(".tsx")) return "tsx";
  if (file.endsWith(".jsx")) return "jsx";
  return /\.[cm]?ts$/.test(file) ? "ts" : "js";
}

/**
 * Every module-scope `process.env` read in one source file.
 *
 * `file` is used for the parser's language and in the findings, and is
 * otherwise opaque. A file that does not parse yields nothing — the bundler
 * reports the syntax error itself, with better context than a warning pass.
 */
export function findModuleScopeEnvReads(source: string, file: string): ModuleScopeEnvRead[] {
  const parsed = parseSync(file, source, { lang: parserLang(file), sourceType: "module" });
  if (parsed.errors.length > 0) return [];
  const lines = source.split("\n");
  const lineOf = (offset: number): number => source.slice(0, offset).split("\n").length;
  const findings: ModuleScopeEnvRead[] = [];

  const visit = (node: AstNode, parent: AstNode | undefined): void => {
    if (defersChildren(node)) return;
    if (!isProcessEnv(node)) {
      for (const child of childNodes(node)) visit(child, node);
      return;
    }
    const key = readKey(node, parent);
    if (key === EXEMPT_KEY) return;
    const line = lineOf(node.start);
    findings.push({ file, line, key, text: (lines[line - 1] ?? "").trim() });
  };
  const program: unknown = parsed.program;
  if (isNode(program)) visit(program, undefined);
  return findings;
}

/**
 * The key read off a `process.env` node: `process.env.X` / `process.env["X"]`
 * reads X; anything else — `const { X } = process.env`, `{ ...process.env }`,
 * `f(process.env)` — reads the whole object, so no key (and no exemption).
 */
function readKey(env: AstNode, parent: AstNode | undefined): string | undefined {
  if (parent?.type !== "MemberExpression" || parent.object !== env) return undefined;
  return memberKey(parent);
}

/** A node's child nodes, minus type positions (`x: typeof process.env` is no read). */
function* childNodes(node: AstNode): Generator<AstNode> {
  for (const [field, value] of Object.entries(node)) {
    if (field === "typeAnnotation" || field === "returnType") continue;
    const values: unknown[] = Array.isArray(value) ? value : [value];
    for (const child of values) if (isNode(child)) yield child;
  }
}

/**
 * The remedy, once per report however many findings there are — the same
 * reason `_workflow-determinism.ts`'s `REMEDY` gives.
 */
const REMEDY =
  "A deployed agent's env is not in process.env, so a module-scope read works " +
  "under `aai dev` and is undefined once deployed. Read it where it runs: " +
  "`ctx.env` in a tool's execute or a hook, the `env` a resolver is handed " +
  "(e.g. an MCP server's `url: ({ env }) => …`), or `stepEnv(name)` inside a " +
  "workflow step. (`process.env.NODE_ENV` is replaced at build time and exempt.)";

/** One warning line per finding, plus the remedy — or nothing at all. */
export function moduleScopeEnvWarnings(findings: readonly ModuleScopeEnvRead[]): string[] {
  if (findings.length === 0) return [];
  return [
    ...findings.map(
      (found) =>
        `${found.file}:${found.line} reads ${found.key === undefined ? "process.env" : `process.env.${found.key}`} at module scope: ${found.text}`,
    ),
    REMEDY,
  ];
}

/**
 * The project-relative path of a module id the bundle loaded, or undefined
 * when it is not the project's own code (a dependency, the generated entry,
 * a virtual or query-suffixed module). `roots` is the project directory and,
 * when it differs, its realpath.
 *
 * @internal — exported for its spec.
 */
export function projectModuleFile(roots: readonly string[], id: string): string | undefined {
  if (id.startsWith("\0") || id.includes("?") || !CODE_FILE.test(id)) return undefined;
  for (const root of roots) {
    const rel = path.relative(root, id);
    if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const segments = rel.split(path.sep);
    // A dependency is not the author's to fix; `.aai/` is the CLI's scratch
    // dir, where the generated worker entry lives.
    if (segments.includes("node_modules") || segments[0] === ".aai") return undefined;
    return segments.join("/");
  }
  return undefined;
}

/** A plugin that reports into a collector, and what it has found. */
export type ModuleScopeEnvCollector = {
  /** Hand to `buildWorker`/`buildAgentBundle` through `plugins`. */
  plugin: PluginOption;
  /**
   * The warnings for findings not yet drained, then forgets them as new.
   *
   * Keyed by `file:line:text`, so a build that bundles twice (`aai build`'s
   * vendor pre-build, then the full build) reports once, and `aai dev` says a
   * finding once per process rather than on every save.
   */
  drain(): string[];
};

/**
 * Collect module-scope `process.env` reads from the project's own modules as
 * the bundler loads them.
 *
 * A `transform` hook with `enforce: "pre"`, so it sees each module's ORIGINAL
 * source (TypeScript included) before any other plugin rewrites it — and only
 * the modules the bundle actually reaches from `agent.ts`, which is the graph
 * that runs on the platform. `cwd`'s realpath is matched too, since the
 * bundler hands resolved ids.
 */
export function moduleScopeEnvCollector(cwd: string): ModuleScopeEnvCollector {
  const roots = [cwd];
  try {
    const real = realpathSync(cwd);
    if (real !== cwd) roots.push(real);
  } catch {
    // A missing directory fails the build itself, with a better message.
  }
  const seen = new Set<string>();
  let pending: ModuleScopeEnvRead[] = [];
  const plugin: PluginOption = {
    name: "aai:module-scope-env",
    enforce: "pre",
    transform(code, id) {
      const file = projectModuleFile(roots, id);
      if (file === undefined || !code.includes("process")) return null;
      for (const found of findModuleScopeEnvReads(code, file)) {
        const key = `${found.file}:${found.line}:${found.text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pending.push(found);
      }
      return null;
    },
  };
  return {
    plugin,
    drain() {
      const out = moduleScopeEnvWarnings(pending);
      pending = [];
      return out;
    },
  };
}

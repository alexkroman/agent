// Copyright 2026 the AAI authors. MIT license.
/**
 * The CLI rules — rule 42, over `aai-cli`'s shipped source.
 *
 * Its own module because its corpus is one package's source, and a scope is
 * what a rule module here is organised by (as `-rules-runtime.mjs` is for
 * `aai-runtime`).
 *
 * ## Why a NODE rule
 *
 * Three things a line pattern cannot tell apart are the whole rule: a THROW
 * from a `reject(new Error(…))`, an `unreachable:` message wrapped onto the
 * line after `throw new Error(`, and the `throw new Error(` that
 * `_vendor-openers.ts` writes INSIDE a template literal as generated code. A
 * parse sees a `ThrowStatement`, its message's first characters, and a string.
 */

import { isBareErrorThrow } from "./guard-invariants-nodes.mjs";
import { CLI_SOURCE_PATHSPECS } from "./guard-invariants-scopes.mjs";

/**
 * A template literal's hole, spelled for a sample's SOURCE text: a plain
 * string holding one reads to Biome as a forgotten template.
 */
const hole = (expr) => `$${"{"}${expr}}`;

/**
 * Node rules over `aai-cli`'s shipped source.
 *
 * @type {import("./guard-invariants-rules.mjs").NodeRule[]}
 */
export const CLI_RULES = [
  {
    id: 42,
    key: "rule42_cliBareError",
    label: "bare `throw new Error(` in aai-cli",
    match: isBareErrorThrow,
    paths: CLI_SOURCE_PATHSPECS,
    samples: {
      matches: [
        `throw new Error(\`Unknown build target "${hole("explicit")}".\`);`,
        'if (!bin) throw new Error("installed typescript package declares no tsc bin");',
        `throw new Error(\n  \`${hole("source")} must be a positive integer (got ${hole("raw")})\`,\n);`,
        `try { f(); } catch (err) {\n  throw new Error(\`no output: ${hole("err")}\`, { cause: err });\n}`,
        "throw Error(message);",
        "throw globalThis.Error(message);",
      ],
      ignores: [
        // The blessed forms.
        `throw new CliError("usage", \`Unknown target "${hole("x")}".\`, { hint: "Pass a or b." });`,
        'try { f(); } catch (err) {\n  throw CliError.wrap(err, "build_failed", "no output");\n}',
        // An invariant says so in its message, on one line or wrapped.
        'throw new Error("unreachable: no studio project and no slug");',
        `throw new Error(\n  \`unreachable: unhandled build target ${hole("String(t)")}\`,\n);`,
        'throw new Error("unreachable: " + detail);',
        // Not a throw: an error handed on to a callback.
        'reject(new Error("tsc killed"));',
        // Generated source: the throw is inside a string.
        `const stub = \`export function open() {\\n  throw new Error(${hole("message")});\\n}\\n\`;`,
      ],
    },
    remedy:
      "Throw `CliError` with a code from `CLI_ERROR_CODES` (`_output.ts`; add a\n" +
      'code there if none fits) and a hint: `new CliError("usage", msg, { hint })`.\n' +
      "Inside a `catch`, `CliError.wrap(err, code, msg, hint?)` — Biome's\n" +
      "`useErrorCause` only sees `{ cause }` as an error's SECOND argument.\n" +
      "\n" +
      "A bare `Error` reaches the user as `command_failed` with no hint: the code\n" +
      "nothing classified. A PUBLISHED subpath (`/start`, `/worker-bundler`,\n" +
      "`/client-bundler`, `/typecheck`, `/project-config`) still throws `CliError`,\n" +
      "but keeps its guidance in the MESSAGE — a programmatic caller never sees\n" +
      "`hint`. A state the types or the control flow already rule out is an\n" +
      'invariant: say so, `throw new Error("unreachable: …")`.\n' +
      "\n" +
      "Out of scope: specs, `_*test-utils.ts`, and the two test harnesses nothing\n" +
      "ships to a user, `_mock-registry.ts` and `_fault-mode.ts`\n" +
      "(`CLI_SOURCE_PATHSPECS`). The rule is ABSOLUTE: there is no baseline.",
  },
];

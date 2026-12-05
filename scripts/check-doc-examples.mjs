// Copyright 2026 the AAI authors. MIT license.
/**
 * Compile every TypeScript code example in the docs — the ```ts / ```tsx
 * fences in published-package doc comments and in the user-facing markdown
 * (scaffold CLAUDE.md, READMEs) — under the SCAFFOLD's tsconfig, the same
 * compiler `check-template-types` holds templates to.
 *
 * Nothing else checks these. TypeDoc renders fences verbatim, the bundlers
 * never see them, and the two real bugs that motivated this gate were both
 * example-only: a shipped `@example` calling `agent()` with a `voice` field
 * the type does not have, and a README example passing `params:` where
 * `tool()` takes `parameters:` — each compiled nowhere and so failed nowhere,
 * while being exactly what a reader (human or coding agent) copies first.
 *
 * Every example must be SELF-CONTAINED: it imports what it uses and declares
 * what it references. An example whose point is ANOTHER file carries it, as
 * `// file: <path>` sections compiled at those paths
 * (`_doc-example-files.mjs`). A fence that is deliberately a fragment (a
 * type-shape listing, an API sketch) opts out with `no-check` in the fence
 * info string:
 *
 *   ```ts no-check
 *
 * Renderers take the language from the first token, so the marker changes
 * nothing visually. Blocks in non-`ts`/`tsx` languages are never checked.
 *
 * ## `no-check` is an ESCAPE HATCH, and it is RATCHETED
 *
 * A skipped fence is a shipped example nothing compiles — the state this gate
 * exists to end — and it was uncounted, so nothing stopped the number growing.
 * `scripts/_no-check-ratchet.mjs` holds each file to a budget in
 * `no-check-baseline.json` and carries the argument; this file finds the fences
 * and hands them over. Both jobs read one parse and share nothing else, which is
 * the seam `_ratchet.mjs` already sits on.
 *
 *   pnpm check:doc-examples                          # compile + ratchet
 *   pnpm check:doc-examples-baseline                 # the ratchet alone (--baseline-only)
 *   pnpm doc-examples:update                         # record removals
 *
 * `--baseline-only` stops after the ratchet. It needs no build, so it runs in
 * `check.mjs`'s `ratchets` phase and a new `no-check` fence fails up front,
 * while the compile half waits for `dist/` in `after-build`; its `--update` is
 * the row's fix, so `pnpm fix` fails on a budget it may not raise.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assertEveryGuideFileListed } from "./_agent-guide.mjs";
import { parseScriptArgs } from "./_args.mjs";
import { stripReferenceDirectives } from "./_doc-example-ambients.mjs";
import { splitExampleFiles } from "./_doc-example-files.mjs";
import { assertEveryDocsPageListed } from "./_docs-site-pages.mjs";
import { enforceNoCheckBudget } from "./_no-check-ratchet.mjs";
import { REPO_ROOT as repo, runScaffoldTsc, VITE_CLIENT_TYPES } from "./_scaffold-tsc.mjs";

const { values: FLAGS } = parseScriptArgs({
  script: import.meta.url,
  options: { update: { type: "boolean" }, "baseline-only": { type: "boolean" } },
});

// Inside aai-templates so bare imports (`@alexkroman1/aai`, `zod`, react)
// resolve by the normal node_modules walk-up, exactly as templates do.
const scratch = path.join(repo, `packages/aai-templates/src/.doc-examples-scratch-${process.pid}`);

/**
 * Doc-comment sources: published packages' source trees — ALL FOUR of them.
 *
 * `aai-runtime` was absent from the day the runtime split created it, so the
 * package a self-hoster reads first had its seven `@example` blocks compiled
 * by nothing. A new published package owes an entry here and one in
 * `MARKDOWN_FILES`, or its doc comments are checked the way `aai/runtime`'s
 * dead import was: by whoever copies them.
 */
const SOURCE_GLOBS = [
  "packages/aai",
  "packages/aai-runtime",
  "packages/aai-ui",
  "packages/aai-cli",
];

/**
 * Markdown sources users and coding agents read examples from.
 *
 * **The PUBLISHED packages' READMEs are the ones npm renders**, so they
 * are the first examples a new user copies — and they were the one user-facing
 * markdown this list omitted, while the same packages' doc COMMENTS were
 * checked through `SOURCE_GLOBS`. `aai-ui/README.md` had carried
 * `client({ sidebar: <OrderSidebar /> })` for exactly that long: `sidebar` is a
 * `ComponentType`, so the element form is a `TS2322` in the reader's build and
 * in no build of ours. The root README hit the identical mistake and this gate
 * named it there in seconds, which is the argument — the corpus, not the care
 * taken, is what makes the difference.
 *
 * **`docs/home.md` is the published site's landing page** — the first code a
 * visitor to https://alexkroman.github.io/agent/ reads — and it sat outside
 * this list for as long as the list existed. It carried
 * `agent({ …, tools: { get_weather: getWeather } })`, which is not merely
 * wrong: `AgentParams` declares `tools?: InlineToolsMisuse`, a string literal
 * whose text tells the author that a tool is declared by its FILE. So the
 * most-read example in the project taught the exact misuse the type system
 * exists to reject, and contradicted `packages/aai/README.md` on the same
 * screen. Nothing downstream regenerates when it changes — the markdown
 * rendering sets `readme: "none"`, so it reaches `docs/dist` only.
 *
 * **Every runnable example's README belongs here, and only one of the three
 * did.** `examples/host-server/README.md` opens on the whole server in four
 * lines and went on importing `@alexkroman1/aai/runtime` for as long as that
 * subpath had been gone — an `ERR_PACKAGE_PATH_NOT_EXPORTED` for anyone who
 * copied it, in the one file the example exists to be read from.
 * `packages/aai-runtime/README.md` is the same specifier from the other side:
 * a published package README npm renders, carrying the import that replaced
 * it.
 */
const MARKDOWN_FILES = [
  "README.md",
  "docs/home.md",
  "packages/aai/README.md",
  "packages/aai-ui/README.md",
  "packages/aai-cli/README.md",
  "packages/aai-runtime/README.md",
  // The authoring guide: the core, then one line per topic file, for the same
  // reason the docs pages below are literal (both gate specs scrape this array).
  // `sync-agent-guide.mjs --check` fails a topic file the core does not route
  // to; `assertEveryGuideFileListed` (`_agent-guide.mjs`) fails one this omits.
  "packages/aai-templates/scaffold/CLAUDE.md",
  "packages/aai-templates/scaffold/agent-guide/AGENT-API.md",
  "packages/aai-templates/scaffold/agent-guide/HOSTING.md",
  "packages/aai-templates/scaffold/agent-guide/PIPELINE-TUNING.md",
  "packages/aai-templates/scaffold/agent-guide/PROVIDERS.md",
  "packages/aai-templates/scaffold/agent-guide/TESTING-EVALS.md",
  "packages/aai-templates/scaffold/agent-guide/TOOLS.md",
  "packages/aai-templates/scaffold/agent-guide/UI.md",
  "packages/aai-templates/scaffold/agent-guide/WORKFLOWS.md",
  "examples/host-server/README.md",
  "examples/self-hosted-server/README.md",
  // The narrative documentation site. Every fence here is something a reader
  // copies into their own project, which is the whole population this gate
  // exists for — and unlike the READMEs above, these pages are written to be
  // the FIRST code someone runs. Listed one per line rather than resolved from
  // the directory because both gate specs scrape this array's string literals
  // (see `_doc-example-corpus.ts`), and a spread would make the pages
  // invisible to them; `assertEveryDocsPageListed` (`_docs-site-pages.mjs`)
  // is what stops a new page defaulting out.
  "docs/src/content/docs/index.mdx",
  "docs/src/content/docs/404.md",
  "docs/src/content/docs/cli/index.md",
  "docs/src/content/docs/build/agent.md",
  "docs/src/content/docs/build/evals.md",
  "docs/src/content/docs/build/state.md",
  "docs/src/content/docs/build/testing.md",
  "docs/src/content/docs/build/tools.md",
  "docs/src/content/docs/deploy/anywhere.md",
  "docs/src/content/docs/deploy/local.md",
  "docs/src/content/docs/deploy/phone.md",
  "docs/src/content/docs/deploy/publish.md",
  "docs/src/content/docs/more/background-jobs.md",
  "docs/src/content/docs/more/custom-ui.md",
  "docs/src/content/docs/more/self-hosting.md",
  "docs/src/content/docs/more/voices-and-models.md",
  "docs/src/content/docs/more/workflow-evals.md",
  "docs/src/content/docs/start/how-it-works.md",
  "docs/src/content/docs/start/quickstart.md",
];

assertEveryDocsPageListed(repo, MARKDOWN_FILES);
assertEveryGuideFileListed(MARKDOWN_FILES);

/**
 * Prompt text the studio's coding agent treats as ground truth — a DIRECTORY,
 * plus the one module that sits outside it.
 *
 * `src/prompts/` exists so this corpus is resolved rather than remembered. The
 * hand-written list it replaced documented its own cost: a module with no
 * fence was listed anyway, "so the first example added is checked rather than
 * discovered by a user". Nothing
 * floored it either, the way two gate specs floor `MARKDOWN_FILES` above at 8,
 * so a new prompt module would have compiled under no gate —
 * {@link MIN_PROMPT_SOURCES} is that floor, since a resolved directory cannot
 * be parsed out of this file. `aai-guest/src/studio-chat.ts` stays named: the
 * guest's HTTP chat surface, which carries prompt text without being a prompt
 * module. Fences arrive escaped (`\`\`\``); the extractor unescapes first.
 */
const PROMPT_DIR = "packages/aai-studio-server/src/prompts";
const PROMPT_SOURCES = [
  // `sourceFiles` (hoisted) rather than a `readdirSync`, for the reasons on
  // that function: git honours `.gitignore`, `--others` still sees an uncommitted
  // module, and it drops the co-located spec and a deletion in progress.
  ...sourceFiles(repo, PROMPT_DIR)
    .map((absolute) => path.relative(repo, absolute))
    .sort(),
  "packages/aai-guest-studio/src/chat.ts",
];

/** Three modules in `prompts/` plus the guest's chat surface. Lower it deliberately. */
const MIN_PROMPT_SOURCES = 4;
if (PROMPT_SOURCES.length < MIN_PROMPT_SOURCES) {
  console.error(
    `check-doc-examples: found only ${PROMPT_SOURCES.length} prompt sources, expected at ` +
      `least ${MIN_PROMPT_SOURCES}. Either ${PROMPT_DIR} stopped resolving, or prompt ` +
      "modules were genuinely removed — in which case lower MIN_PROMPT_SOURCES deliberately.",
  );
  process.exit(1);
}

/**
 * Source files of one package, from git rather than a recursive `readdirSync`.
 *
 * The same call the file-length and escape-hatch ratchets use, and for the
 * same reasons: git already knows what is source, so `.gitignore` is honoured
 * for free (the hand-rolled walk needed a SKIP_DIRS list — node_modules, dist,
 * coverage, … — that had to be kept in sync with reality by hand), and
 * `--others --exclude-standard` still includes a new file that has not been
 * committed yet, so a doc example added in the working tree is checked.
 */
function sourceFiles(repo, pkg) {
  // A bare DIRECTORY pathspec, with the extension filter applied in JS. A
  // `${pkg}/**/*.ts` pathspec looks equivalent and is not: it requires at
  // least one directory level, so it silently skips the package-root files
  // (`index.ts`, `internal.ts`) — which dropped this check from 49 examples
  // to 43 while still reporting ✓, since "how many were found" is not
  // something a green run asserts.
  const out = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", pkg], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out
    .split("\n")
    .filter(
      (p) =>
        // `--cached` lists INDEX entries, so a file deleted in the work tree but
        // not yet staged is still named here — and reading it threw ENOENT,
        // crashing the gate rather than failing it. Any deletion in progress hit
        // this (four frozen contract examples did).
        existsSync(path.join(repo, p)) &&
        /\.tsx?$/.test(p) &&
        !/\.test(-d)?\.tsx?$/.test(p) &&
        !p.includes("/dist/") &&
        !p.includes("/__snapshots__/") &&
        !p.includes("/fixtures/"),
    )
    .map((p) => path.join(repo, p));
}

/**
 * Extract every ```ts / ```tsx fence from a markdown string.
 *
 * **Both kinds come back**, tagged `checked: false` when the info string carries
 * `no-check`. A skipped fence used to be invisible here — `open` simply stayed
 * null — and an invisible escape hatch is one nothing can count, which is what
 * let the `no-check` population grow unmeasured. The caller splits them:
 * `checked` fences are compiled, the rest are ratcheted. Tracking the skipped
 * ones as OPEN blocks also closes a latent parser bug — a line inside a
 * `no-check` body that itself began with ```` ```ts ```` was read as a
 * top-level opener.
 *
 * **An unclosed fence THROWS.** It used to fall off the end of the loop with
 * `open` still set, silently dropping that block and — because a missing
 * backtick also swallows every fence after it — everything below it:
 * demonstrated on a two-example document with one backtick missing, which
 * extracted 1. That is a discovery failure disguised as a smaller corpus, i.e.
 * the exact thing `MIN_EXAMPLES` exists to catch, arriving one document at a
 * time where the floor can only see the total.
 */
function extractFences(text, stripPrefix, origin = "<string>") {
  const blocks = [];
  const lines = text.split("\n");
  // The shape was already written here as a trailing comment; this is the same
  // sentence in a form the compiler reads.
  /** @type {{ lang: string, start: number, body: string[], checked: boolean } | null} */
  let open = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = stripPrefix ? lines[i].replace(/^\s*\*( |$)/, "") : lines[i];
    const fence = raw.match(/^\s*```(\S*)\s*(.*)$/);
    if (!open) {
      // Anything else — a bare fence, a ```sh block — is skipped: `open` stays
      // null, so its body is not collected and its close takes this branch too.
      if (fence && /^tsx?$/.test(fence[1])) {
        open = {
          lang: fence[1],
          start: i + 1,
          body: [],
          checked: !fence[2].includes("no-check"),
        };
      }
    } else if (fence) {
      blocks.push({
        lang: open.lang,
        line: open.start + 1,
        code: open.body.join("\n"),
        checked: open.checked,
      });
      open = null;
    } else {
      open.body.push(raw);
    }
  }
  if (open !== null) {
    throw new Error(
      `check-doc-examples: unclosed \`\`\`${open.lang} fence opened at ${origin}:${open.start} — ` +
        "the block and every fence after it would be dropped silently. Close it.",
    );
  }
  return blocks;
}

/** Extract fenced examples from every /** ... *\/ comment in a source file. */
function extractFromSource(text, origin) {
  const blocks = [];
  const re = /\/\*\*[\s\S]*?\*\//g;
  for (const m of text.matchAll(re)) {
    const startLine = text.slice(0, m.index).split("\n").length;
    for (const b of extractFences(m[0], true, origin)) {
      blocks.push({ ...b, line: startLine + b.line - 1 });
    }
  }
  return blocks;
}

/** Every ts/tsx fence in the corpus, checked and `no-check` alike. */
const fences = [];
/** Documents the extractor actually read — the corpus floor's subject. */
let documentsScanned = 0;
for (const pkg of SOURCE_GLOBS) {
  for (const file of sourceFiles(repo, pkg)) {
    documentsScanned += 1;
    for (const b of extractFromSource(readFileSync(file, "utf-8"), path.relative(repo, file))) {
      fences.push({ ...b, origin: path.relative(repo, file) });
    }
  }
}
for (const md of MARKDOWN_FILES) {
  documentsScanned += 1;
  for (const b of extractFences(readFileSync(path.join(repo, md), "utf-8"), false, md)) {
    fences.push({ ...b, origin: md });
  }
}
for (const src of PROMPT_SOURCES) {
  documentsScanned += 1;
  // Unescape the template-literal escapes (\` and \${) without shifting
  // line numbers, then scan like markdown.
  const text = readFileSync(path.join(repo, src), "utf-8")
    .replaceAll("\\`", "`")
    .replaceAll("\\${", "${");
  for (const b of extractFences(text, false, src)) {
    fences.push({ ...b, origin: src });
  }
}

// The `no-check` half of the same parse is the ratchet's; see the call below.
const examples = fences.filter((fence) => fence.checked);

/**
 * Floor on how many examples the extractor must find, in the same spirit as the
 * coverage floors: a green run says every example it FOUND compiles, and says
 * nothing about how many it should have.
 *
 * Zero was the old floor and it is far too loose to catch the failure that
 * actually happens — a discovery change that quietly stops matching some files.
 * Swapping the recursive walk for `git ls-files` did exactly that twice in one
 * sitting (49 → 17 on a doubled path prefix, then 49 → 43 on a `**` pathspec
 * that skips package-root files), and both runs reported ✓.
 *
 * Set a few below the current actual. Raise it when the real count rises;
 * never lower it to make a run pass — a drop means examples stopped being
 * discovered, which is the bug.
 *
 * The floor once sat at 45 against 98 with the comment still claiming "49 at the
 * time of writing", so more than HALF the corpus could stop being discovered
 * while the gate printed `all N doc examples compile ✓`. The count is
 * deterministic (same tree, same number), so the margin here is only for fences
 * legitimately deleted; re-measure and re-raise when it moves, from the run's
 * own closing line.
 *
 * **MEASURED 2026-09-01: 205 compiled, of 310 ts/tsx fences (105 `no-check`).**
 * 193 before eleven `no-check` fences that already compiled were retired.
 * 181 before the scaffold's ambients (then `scaffold/global.d.ts`, now the
 * `@alexkroman1/aai/tsconfig` preset) joined the program below: seven fences
 * were `no-check` only because the harness gave the program no ambient
 * declarations, and five more were debt that already compiled. The note here
 * read `160` against an actual of 181 for long enough that the floor sat 24
 * under the real count, which is the drift this line exists to prevent —
 * re-measure from the run's own closing line whenever it moves.
 *
 * **MEASURED 2026-10-25: 516 compiled, of 575 ts/tsx fences (59 `no-check`).**
 * 470 before `// file:` sections let the SDK's 46 "the other file" fragments
 * compile; the floor had sat at 200 against 470 since the docs site's guide
 * pages joined the corpus.
 */
const MIN_EXAMPLES = 500;
if (examples.length < MIN_EXAMPLES) {
  console.error(
    `check-doc-examples: extracted only ${examples.length} examples, expected at least ` +
      `${MIN_EXAMPLES}. Either the extractor stopped matching files (check SOURCE_GLOBS, ` +
      "MARKDOWN_FILES and PROMPT_SOURCES), or examples were genuinely removed — in which " +
      "case lower MIN_EXAMPLES deliberately, in the same commit.",
  );
  process.exit(1);
}

// ---------------------------------------------------------------------------
// The `no-check` ratchet — see scripts/_no-check-ratchet.mjs
// ---------------------------------------------------------------------------

// FIRST, before the scratch tree and the compiler: a debt regression then fails
// in a fraction of a second, though the gate itself is scheduled after the build.
enforceNoCheckBudget({ fences, documentsScanned, update: FLAGS.update === true });
if (FLAGS["baseline-only"] === true) process.exit(0);

rmSync(scratch, { recursive: true, force: true });
mkdirSync(scratch, { recursive: true });

/** scratch filename → { origin, line } for mapping diagnostics back. */
const manifest = new Map();
/**
 * Inline ambients the harness refused to honour — see `_doc-example-ambients.mjs`
 * for the four-way measurement, and why per-fence isolation is not the answer.
 *
 * Reported rather than FLOORED, deliberately: a floor here would fire when a doc
 * legitimately drops its last directive, which is a smaller hole rather than a
 * blind scan. What holds the scan honest is
 * `packages/aai-gates/src/doc-examples-ambient-gate.test.ts`, which imports the
 * stripper and re-derives this count from the corpus with its own parser.
 */
let directivesStripped = 0;
/** Fences that declared several files (`// file:` sections) — reported, not floored. */
let multiFileFences = 0;
/**
 * Write one scratch file: ambients stripped, made a module of its own.
 * `line` is where its first line sits in the document, so a diagnostic's
 * own (line,col) — relative to the scratch file — reads against the fence.
 */
const writeExample = (name, ex, source, line) => {
  manifest.set(name, { origin: ex.origin, line });
  const { code, stripped } = stripReferenceDirectives(source);
  directivesStripped += stripped;
  // `export {}` makes each example its own module, so identically-named
  // consts across examples don't collide in one global scope.
  writeFileSync(path.join(scratch, name), `${code}\nexport {};\n`);
};
examples.forEach((ex, i) => {
  const files = splitExampleFiles(ex.code, `${ex.origin}:${ex.line}`);
  if (files !== null) {
    // Each section at the path it names, under the fence's own directory, so
    // `../shared.ts` from `tools/x.ts` resolves the way a project's would.
    multiFileFences += 1;
    for (const file of files) {
      const name = `example-${i}/${file.path}`;
      mkdirSync(path.dirname(path.join(scratch, name)), { recursive: true });
      writeExample(name, ex, file.code, ex.line + file.line);
    }
    return;
  }
  // JSX in a .ts file is a parse error, so anything with JSX gets .tsx.
  const ext = ex.lang === "tsx" || /<[A-Z][^>]*>/.test(ex.code) ? "tsx" : "ts";
  writeExample(`example-${i}.${ext}`, ex, ex.code, ex.line);
});

console.log(
  `check-doc-examples: ${directivesStripped} inline \`/// <reference\` directive(s) ` +
    "stripped — a fence's ambients come from the scaffold's tsconfig preset, never a sibling fence.",
);
console.log(
  `check-doc-examples: ${multiFileFences} fence(s) declare several files (\`// file:\` sections).`,
);

let result;
try {
  result = runScaffoldTsc({
    // Per-pid, because two doc-example runs may overlap; the templates gate
    // has no such concurrency and keeps a fixed name.
    name: `doc-examples-${process.pid}`,
    overrides: {
      // `node` only, rather than the scaffold's own `["vitest/globals"]`. An
      // example that asserts writes `import { expect } from "vitest"`, which is
      // what every shipped template spec does and what keeps the fence
      // SELF-CONTAINED — the rule this whole gate is built on. Widening `types`
      // here would let an example rely on an ambient a reader cannot see in the
      // snippet, so the missing import is a finding, not a false positive.
      //
      // `vite/client` is the other half of what a scaffolded project's
      // `@alexkroman1/aai/tsconfig` puts in `types`, and it is an AMBIENT the
      // project ships, not a test global: without it `import.meta.glob` fails
      // TS2339 and `import "@alexkroman1/aai-ui/styles.css"` TS2882. The third
      // ambient, the `virtual:aai/agent` module, needs no line here: the
      // generated config EXTENDS the preset (`_scaffold-tsc.mjs`), whose `files`
      // entry (`presets/agent-env.d.ts`) survives this call's `include`.
      //
      // These are now the ONLY source of those ambients, and a property of the
      // HARNESS: the triple-slash references some fences carry are stripped
      // above (`_doc-example-ambients.mjs`), because every fence compiles as ONE
      // program and a reference in one fence used to augment `ImportMeta` for
      // every other — a fence staying green because of a sibling in another
      // package. Dropping `vite/client` here reddens the scaffold/CLAUDE.md
      // `client.tsx` fences that were carrying it.
      types: ["node", VITE_CLIENT_TYPES],
      // Examples routinely end on an import or a declaration the prose picks
      // up — unused-symbol strictness would fight the medium.
      noUnusedLocals: false,
      noUnusedParameters: false,
    },
    // `**`: a multi-file fence's sections sit under `example-N/`.
    include: [path.join(scratch, "**/*.ts"), path.join(scratch, "**/*.tsx")],
  });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

if (result.ok) {
  console.log(`check-doc-examples: all ${examples.length} doc examples compile. ✓`);
} else {
  // Rewrite scratch paths in diagnostics back to the doc that owns the fence.
  // A single file is `example-N.ts`; a section is `example-N/<its path>`.
  const out = result.output.replace(
    /[^\s(]*\.doc-examples-scratch-\d+\/(example-\d+(?:\.tsx?|\/[^\s(:]+))/g,
    (_, name) => {
      const ex = manifest.get(name);
      return ex ? `${ex.origin}:${ex.line} (example)` : name;
    },
  );
  process.stdout.write(out);
  console.error(
    "\ncheck-doc-examples: a documentation example does not compile. Examples must be\n" +
      "self-contained (import what they use, declare what they reference). A fence that\n" +
      "is deliberately a fragment opts out with `no-check`: ```ts no-check",
  );
  process.exitCode = 1;
}

---
summary: >-
  The meta-gate suite: what a gate spec may share, adding a `guard-invariants`
  rule, `check.yml`'s push list and concurrency group
read_when: >-
  adding a gate spec or a `guard-invariants` rule
---

# aai-gates

The repo's **meta-gate suite**: the tests that hold `scripts/check-*.mjs`,
`konsistent.json`, `turbo.json`, `lefthook.yml` and the GitHub workflows to
their own contracts. Nothing here is about the product. Nothing here ships.

## Why it is its own package

These 29 suites lived in `aai-templates` for as long as they existed, which put
7,700 lines of test about the REPOSITORY inside the package that holds the
example agents — 265 lines of source against 8,846 lines of test, four of the
files about templates and the rest about `ship.yml`.

Three things were wrong with that, and none of them was cosmetic:

- **`aai-templates`' coverage floors measured the gate suite.** A package whose
  numbers come from tests of something else has no floor of its own; the
  template surface it was supposed to ratchet was a rounding error in the
  denominator.
- **CI's `test (aai-templates)` job was really "the repo gate suite"**, so a red
  job named the wrong thing.
- **`aai-templates/turbo.json` reached four levels out** to hash
  `../../AGENTS.md`, `../*/CLAUDE.md`, `scripts/**` and
  `.github/workflows/*.yml`. A package declaring the repo root as its input is
  the build config saying those tests belong somewhere else. Those entries are
  in THIS package's `turbo.json` now, where they describe the truth, and
  `aai-templates` kept only the two it really reads (`biome.json` and
  `scripts/_api-contracts-tree.mjs`).

## What it may depend on: nothing

`package.json` declares `oxc-parser` and `vitest` and no workspace package at
all — deliberately. A gate spec reads the repo as TEXT (Vite `?raw` globs) and
asserts on it; it must never import the script it guards, which would be
asserting a module against itself, and the scripts reach `node:` builtins this
package's `tsconfig.json` does not admit. `_gate-support.ts`'s hand-rolled path
walk exists for exactly that reason and says so at the declaration.

### What a value-imported script may do

The exception is a spec that imports a script's PURE module as a real value (a
glob with no `query`), to test a function from text to text. "Pure" means
behaviour, not "imports nothing" — several such modules reach `node:fs` and
`node:module`. `script-value-imports-gate.test.ts` holds the rule:

- **Importing it does nothing**: no module it reaches (transitively, through
  `./*.mjs` imports) has a top-level expression statement or `await`. The CLI
  entry guard (an `if` on `import.meta.url`) is the one allowed shape.
- **It neither writes nor spawns**: the imported module imports no
  `node:child_process` and calls no filesystem write API.
- **A writer it reaches is named**: `_fs.mjs`, `_ratchet.mjs` and
  `_api-contracts-tree.mjs` hold writers the imported functions never call;
  adding a fourth means editing `WRITER_HELPERS` and saying why.

The same rule runs the other way: `byCodeUnit` and `sole` are duplicated in
`aai-templates/src/_template-support.ts` rather than exported from here. That is
the repo's `test-helper-modules` convention — a spec reaches for the helper
beside it — and publishing a test helper as a subpath so one sibling can reach
it is the shape `aai-server`'s exports map is criticized for.

## A gate spec's SOURCES are shared; its assertions are not

`_gate-support.ts` holds what every gate spec here reads and none of them owns:
`GATE_WIRING` (the two files a gate must be NAMED in — `package.json` and
`scripts/check.mjs`; `.github/workflows/check.yml` is deliberately NOT one, and
re-adding it would fail for every gate at once — the argument is at the
declaration, and `gate-wiring.test.ts` owns the CI half), `ERE_UNSUPPORTED` (the
regex constructs POSIX ERE has no answer for, banned by both pattern-shipping
gates), `repoPathOf` (a Vite glob key as a repo-relative path), `sole` (the one
value a single-file glob resolved to), `byCodeUnit` (the explicit comparator the
repo requires of anything a gate reads), `isRecord` (the gate-local copy of the
SDK guard rule 17 asks for, since this package may import no workspace package),
`numericConstant` (a cap read out of a gate script's source rather than
restated), `workflowJobs` + `bracketList` (a workflow's jobs, bounded by the
next job KEY rather than by the name of whatever job follows) and
`withoutYamlComments` (a workflow with its prose removed, so a `toContain`
cannot find a step's explanation instead of the step) and `packageDirOf` (the
workspace package a glob key names). The wiring block alone stood in FIVE specs
at seventeen lines each, differing only in the gate name the caller then
asserts; `sole` replaced two dozen reads that spelled the globbed path TWICE,
once for the transform and once to index the result — a pair that drifted would
have read `undefined`, i.e. a gate checking an empty string; `packageDirOf`
stood six times, twice under a duplicated paragraph of its own rationale.

Sharing them is safe precisely because none of it is an assertion: each spec
still makes its own, over its own gate, and a glob that stopped resolving leaves
`GATE_WIRING`'s values `undefined` so every caller's `toBeTypeOf("string")`
fails. What must NOT move here is a positive/negative sample or a floor — the
per-gate discipline is the whole point of these files, and one spec asserting
another's samples is the vacuous-guard failure they exist to prevent.

**A reading only some specs want gets its own module, not a section of
`_gate-support.ts`.** That one is imported by all 29 specs, so anything eager
and large in it is inlined into 29 workers to serve however few callers actually
read it. `_doc-example-corpus.ts` is the worked case: the five-glob markdown
corpus, the `?raw` read of `check-doc-examples.mjs` and the `MARKDOWN_FILES`
scrape stood byte-for-byte in both doc-examples specs — ~40 lines each, so a
document added to the gate's list needed the corpus widened in two places — but
it serves two callers, and putting that markdown in the shared module would have
cost the other 27. The same rule is why each whole-repo tree glob stays in the
spec that walks it, and why `vitest-setup-wiring.test.ts` keeps the widest glob
in the package (8.6 MB, ~40% of the suite's wall clock): its 60 non-`src/`
matches are template agent tests that can legitimately carry the opt-out it
counts, so narrowing the glob would narrow the GATE. Making that one cheap means
moving it to a `guard-invariants` rule with a baseline of 1, not a tighter
pattern.

`import.meta.glob` is a compile-time transform, so a caller cannot hoist the
pattern OR the options object into a constant. It can import the result, which
is the only reason this module works — and it is why the glob-per-source shape
stays wherever a spec reads a source only it cares about.

It never ships — nothing under `aai-templates`' `templates/` or `scaffold/` may
import it, and `guard-invariants` rule 13 enforces that, which since the split
is true by construction: this package is not a dependency of anything. The
shared-helper shape is right here and wrong inside a template.

## The capability-contract gate is specced by BEHAVIOUR, in pairs

Five specs hold `scripts/api-contracts.mjs`, and `api-shape.test.ts` holds
`check:api-shape`'s pure `_api-shape.mjs` the same way.
`api-contracts-gate.test.ts` reads the contract tree as text and re-derives what
the script believes (including each current epoch's pinned rollup sha, via
`crypto.subtle`). The other four import the gate's PURE modules as real values —
the one exception to "never import the script you guard", taken for the reason
`guard-invariants-scanner- rules.test.ts` takes it: the subject is a function
from text to text, and scraping it would test the scrape.
`api-contracts-hash.test.ts` holds the hash normalizations,
`api-contracts-compat.test.ts` the compatibility probe (a real TypeScript
program over two in-memory rollups; it reads lib files and writes nothing),
`api-contracts-compat-rewrite.test.ts` what the probe makes both sides agree on
first (shared brands, `@sealed`, misuse literals), and
`api-contracts-epochs.test.ts` the one-per-branch arithmetic, the mirror checks,
the one-owner baseline and the unexported-reference pass. Every one is written
in PAIRS: each change the gate lets through beside the neighbouring break it
must still catch, because an over-eager normalization or probe ships a breaking
change under a checkmark. What reads files or git (`_api-contracts-mint.mjs`,
`-base.mjs`) is kept thin over those pure modules and has NO spec here — a unit
spec may not write files or spawn git — so its flows (pass-unrecorded, re-mint
in place, `--unbump`, point back) were exercised by hand against an edited
`dist` when they landed. That is a known gap, not a guarantee.

## A new guard-invariants rule, and what the linter cannot do for you

Two things any new rule must respect, and `guard-invariants-gate.test.ts` is
where both are asserted.

**A pattern that matches nothing prints the same checkmark as a rule being
upheld**, so the spec feeds every rule a positive sample it must catch and a
negative twin it must spare, importing the rules as real values rather than
scraping them out of the source. Rule 4 shipped its first draft with `[^)]*`
between `new Promise(` and `setTimeout(`, which cannot cross the arrow's own
parameter list — 0 reported against five real occurrences, the same
silently-dead-pattern shape as the `\b` bug in `check-escape-hatches.mjs`. And
**the rules module matches most of its own rules**, since every `label` and `re`
describes what it bans; it, the gate, the baseline and the gate's spec are all
in the script's `SELF_REFERENTIAL` set. That is the third and fourth time this
trap has been paid for.

### `vitest-setup-wiring.test.ts` — a gate is only as wide as its rollout

`scripts/fail-on-process-warning.mjs` re-raises `MaxListenersExceededWarning` as
an unhandled error, turning Node's only built-in leak detector into a failure
(otherwise a leaking test passes while printing the warning into a scrollback
CI's `dot` reporter buries).

The same signal is watched at RUNTIME in the guest
(`aai-guest/harness/leak-watch.ts`, since Node warns only once per emitter), and
`aai-runtime/transports/pipeline/transport.ts` raises the threshold with
`setMaxListeners` as "A LEAK threshold, not a capacity one". This gate closes
the remaining half: a leak a suite already provokes.

**One suite may opt out: `aai-guest/harness/leak-watch.test.ts`**, whose subject
IS the warning. It sets `globalThis[Symbol.for("aai.expectsProcessWarnings")]`
at module scope, which is the one legitimate opt-out; every other suite is
clean, so the rule is absolute rather than baselined.
`vitest-setup-wiring.test.ts` asserts the opt-out has exactly ONE user, because
an exemption nobody counts is how a gate narrows with no diff saying so.

**Only `MaxListenersExceededWarning` fails a run.** Failing on every
`process.on("warning")` would fold in `DeprecationWarning` /
`ExperimentalWarning` from dependencies we do not control, which is how a gate
gets muted rather than fixed.

**What this spec guards is the ROLLOUT, because a partial one looks identical to
a complete one.** `setupFiles` is an ARRAY, so a package config writing
`setupFiles: ["./_jsdom-setup.ts"]` after `...sharedConfig.test` REPLACES the
shared list rather than extending it — no error, no warning, that package simply
stops being gated. FOUR of the nine packages declare their own — plus
`vitest.slow.config.ts`, a fifth config — so that is five chances to opt out
silently, and the tenth package added will be a sixth. It is the same trap the
root guide records for `test` itself, where it cost every package its
`reporters`; that one was found by reading, this one is mechanical. The spec
asserts against config SOURCE rather than a loaded config object deliberately: a
resolved array is what is right today and silently regresses on the next edit —
the spread is the invariant.

Two mechanical notes on the script, both load-bearing. The listener installs
once per PROCESS via a marker property read off `process.listeners("warning")`:
`setupFiles` runs per test FILE and `process` is itself an EventEmitter capped
at 10, so a plain `process.on` here would trip the gate on ITSELF around the
eleventh file in a worker — correct code reported as a leak, by the leak
detector. And it throws from a `queueMicrotask` rather than from the listener,
so the failure does not unwind whichever call site happened to add the listener.

### Promise rules run on oxlint: Biome cannot see a `node:` builtin

Biome's `noFloatingPromises` / `noMisusedPromises` are ON. Measured against
Biome 2.5, what they DO catch: a floating call in local or relatively-imported
source, from a third-party package (`p-timeout`, `zod`), from a global
(`fetch`), a `.then` chain with no rejection handler, `Promise.all`, a promise
in a boolean position, and an async callback passed to a **locally-declared**
`() => void` parameter.

What they report NOTHING for is every promise whose type comes from a `node:`
module: `writeFile` (node:fs/promises), `pipeline` / `finished`
(node:stream/promises), `setTimeout` (node:timers/promises), `resolve4`
(node:dns/promises), `once` (node:events) — and the two that matter most here,
`EventEmitter.on(…, async …)` and `AbortSignal.addEventListener(…, async …)`. It
is not a resolution failure, not a `Promise<void>` exemption, and not fixable by
re-exporting: the blindness follows the type's ORIGIN.

**`pnpm lint:promises` closes it.** oxlint's `oxlint-tsgolint` backend runs the
typescript-eslint rules on tsgo, so it needs no `ts.createProgram` — the
constraint that ruled out typescript-eslint itself under `typescript@7`.
`.oxlintrc.json` turns on `no-floating-promises` and `no-misused-promises` and
nothing else; Biome stays the linter. Measured before adopting, on every shape
above: all seven floating `node:` calls and all four listener registrations
(including the `{ once: true }` third argument) reported, and none of the
correct twins — the arrow body that RETURNS `readFile(…)`, the `void p.catch()`
listener, the awaited call. That also covers the floating half rule 23 could not
take, since a type checker can tell a returned promise from a dropped one where
a line scan could not.

First run over the tree: 110 findings, and what they were is the argument for
the tool. 100 came from seven specs typing their fetch stub as
`ReturnType<typeof vi.fn>`, which erases the return to `void` and so hid every
async implementation from both linters — typed as
`Mock<(url, init?) => Promise<Response>>` now. The rest were real: a `dispatch`
option typed `=> void` that the engine awaits, a retry button discarding a
promise, `.finally(() => shutdown())` in `aai start`, and two `examples/`
servers registering an `async` SIGINT listener (a shape that has caused a real
shutdown bug).

**`guard-invariants` rule 23 is retired**, its number with it. It was the
listener half, matched by method NAME at argument index 1; the type-aware rule
matches any callback slot typed to return `void`, wherever it comes from.

**A file is linted against its NEAREST `tsconfig.json`**, which is the trap to
know. `scripts/**/*.mjs` belong to `tsconfig.scripts.json`, which nothing finds
by walking up, so they were silently linted with no types at all until
`scripts/tsconfig.json` (a bare `extends`) put a discoverable config beside
them. A new directory of JS or TS outside every `tsconfig.json`'s reach has the
same failure: no error, just nothing reported.

## A gated-runtime suite's CI wiring is specced here too

`runtime-pins-gate.test.ts` holds the CLI's runtime matrix
(`aai-cli/_target-runtimes.scenario.test.ts`, which boots one emitted deployment
under `node`, `deno` and `bun`) to CI. Each non-node arm skips when its binary
is absent — right on a laptop, worthless as a gate — so being a gate in CI takes
four separate things, and every one of them is a silent no-op when it breaks:
the workflow installs the runtime, in the job that runs the scenario tier,
BEFORE the step that runs it, exporting `AAI_REQUIRE_<X>`, with that variable
declared in the task's `env` (turbo's strict env mode strips an undeclared one
before the task starts, so the export would set nothing).

Nothing held any of them, and the cost is on the record: the Deno arm shipped on
the branch that added the target with no `deno` installed anywhere in CI, green
on every leg, over the only assertion that target rests on.

Two things about its shape are the ones to preserve. The expectation is DERIVED
from the suite's own `requireEnv` declarations, so a FOURTH runtime fails this
gate until the workflow installs it — a hand-kept list would rot in exactly the
direction that matters. And `node`'s exemption is pinned in both directions
(declared by the suite, absent from `turbo.json`), so exempting a runtime stays
a decision somebody edits a named constant for.

A/B'd against three real breakages before landing, per this package's
non-vacuity rule: no `setup-bun` step, the flag undeclared in `turbo.json`, and
a fourth runtime added with no wiring. Each fails, naming what is missing.

## `check.yml`'s push list and concurrency group are specced here

`ci-gate-job.test.ts` guards the `ci` job — the single required check — and it
also owns the two facts about WHEN that workflow runs, because both are the
shape this package's gates exist for: config that looks live while checking
nothing.

**The push list is `main` and nothing else.** `changeset-release/main` sat
beside it and was a straight duplicate: a Version Packages PR targets main, so
the `pull_request` arm already covers that branch, the two runs land in
different concurrency groups (`check-<number>` vs `check-<sha>`), and nothing
dedupes them — every push to a version PR ran the whole matrix twice. 97 such
push runs are in the history, and they stopped on 2026-08-07 when
`RELEASE_TOKEN` went dead: `GITHUB_TOKEN` cannot trigger a workflow. That PAT is
gone now, so the entry can never fire again — but it was invisible in a diff AND
in the run list for weeks, which is the shape worth asserting against.

**The push concurrency group is per-SHA, and that is what makes
`cancel-in-progress: false` mean anything.** GitHub keeps at most ONE pending
run per group and cancels it when a newer run joins, so declining to cancel the
IN-FLIGHT run does not save the QUEUED one. With every commit on main sharing a
single `github.ref` group, each main run died at the exact second the next merge
arrived — measured over 28 consecutive main pushes: 5 cancelled, every one's
`updated_at` equal to the next run's `created_at`, and nothing reaching a
verdict on main across five merges between 16:00 and 21:57 on 2026-08-18. That
is precisely the "gap in its history exactly where it is merging fastest" the
workflow's own comment says the setting prevents. The pull-request side stays
keyed on the PR NUMBER: a PR's `github.sha` is the merge ref and changes on
every push, so a bare per-SHA group there would supersede nothing.

Both specs were A/B'd against the old config before landing — the non-vacuity
rule every gate in this package carries.

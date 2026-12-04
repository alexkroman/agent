/**
 * The SHAPE rules — 2, 17, 18, 22, 28, 39 and 40.
 *
 * Each replaces an open-coded expression with a primitive the repo already
 * publishes (39's "expression" is prose: a JSON shape restated in a prompt
 * string beside the schema that already states it; 40's is a font size the
 * studio's `@theme` type scale already names).
 *
 * Grouped because all of them are about a value's shape being re-derived at a
 * call site rather than asked for once, and because several shipped a
 * one-polarity pattern first and had to be widened to the spelling the code
 * actually uses (rule 2 saw one of three spread forms; rule 17 saw the positive
 * conjunction and missed the negated disjunction, grading 1 of 21).
 *
 * **Rule 30 used to live here and does not any more.** It bans a call rather
 * than reshaping an expression, so by cohesion it belongs beside rule 26 in
 * `-rules-timing.mjs`, which shares its scope (`WORKFLOW_BODY_PATHSPECS`) and
 * its argument (what a shipped `workflows/` body may contain). It was here only
 * because that is the module its author owned, and moving it cost nothing — the
 * ids being stable, `LINE_RULES` being sorted by id rather than by module order,
 * and the baseline therefore not moving a byte.
 *
 * Rule IDs are STABLE across the split from `guard-invariants-rules.mjs`.
 */

import {
  AND,
  ARBITRARY_TEXT_SIZE,
  ARGV_SCAN,
  IS_NULL,
  NOT_NULL,
  NOT_TYPEOF_OBJECT,
  OR,
  SPLIT_ON_QUERY,
  SPREAD_OPEN,
  SPREAD_TRUTHY,
  TYPEOF_OBJECT,
} from "./guard-invariants-ere.mjs";
import {
  SCRIPT_PATHSPECS,
  SOURCE_PATHSPECS,
  STUDIO_CLIENT_SOURCE_PATHSPECS,
  TEMPLATE_SOURCE_PATHSPECS,
} from "./guard-invariants-scopes.mjs";

/**
 * Rule 39's three spellings of "the prompt restates the JSON shape".
 *
 * Two are the SENTENCE (`JSON only`, `JSON and nothing else` — the one a
 * `system:` string opens or closes with) and one is the SHAPE: an opening
 * brace, a quoted key, a colon and a TYPE NAME or a `"..."` placeholder, which
 * is prose about JSON and never JSON. A real JSON string has a VALUE after the
 * colon (`'{"headline":"H"}'`), so a spec's stubbed reply does not match; a
 * `string[]` type does, through its `string` prefix, so no `[` alternative is
 * needed — and one would score a stub's `"items":["apple"]` as prose.
 *
 * BUILT from an array, for `CLASSIFIABLE_STEP_CALLS`'s reason: end to end the
 * alternation is long enough that biome's `noSecrets` heuristic scores it as a
 * credential.
 */
const JSON_SHAPE_PROSE = [
  "JSON only",
  "JSON and nothing else",
  // Three pieces: the brace and quoted key, the colon, then a type name or a
  // `"..."` placeholder. Joined, so no one literal is long enough to score.
  [
    '\\{ ?"[A-Za-z_]+"',
    ": ?",
    `(${["string", "number", "boolean", '"\\.\\.\\."'].join("|")})`,
  ].join(""),
].join("|");

/** @type {import("./guard-invariants-rules.mjs").LineRule[]} */
export const SHAPE_RULES = [
  {
    id: 2,
    key: "rule2_spreadTernary",
    label: "spread-ternary object composition",
    // THREE spellings of one idiom, not one. The original pattern required
    // `!== undefined ?`, so the two other ways the repo writes the same
    // conditional spread scored zero and were free to spread: the INVERTED
    // ternary (`...(x === undefined ? {} : { x })`) and the `&&` form
    // (`...(x !== undefined && { x })`). Both were in the tree in quantity, in
    // sdk, host, transports, guest, server and ui, while the rule reported three.
    //
    // The trailing `{}` / `{` is what keeps this honest rather than merely
    // wider. `...(opts.system === undefined ? [] : [{ role: "system", … }])`
    // spreads an ARRAY, which `omitUndefined` cannot express at all, and
    // `...(opts.languages !== undefined && opts.languages.length > 0 ? … )` is a
    // compound condition rather than a presence test. Neither matches, and
    // neither should.
    //
    // **`undefined` is a BOUNDARY, not a fourth spelling waiting to be added.**
    // All three patterns here test PRESENCE, and `omitUndefined` is exactly that
    // test, so every match has a mechanical rewrite that cannot change
    // behaviour. A truthiness guard does not: `...(x && { x })` also drops `""`,
    // `0` and `false`, so pointing this rule's remedy at one would have the gate
    // recommend a behaviour change. That is why the truthiness family — 147
    // occurrences, measured, i.e. an order of magnitude more than this rule's 13
    // — is RULE 22 with its own three-way remedy rather than a widening here.
    // Widening was proposed and rejected; do not re-propose it without reading
    // rule 22 first.
    re: `${SPREAD_OPEN} !== undefined \\?|${SPREAD_OPEN} === undefined \\? \\{\\}|${SPREAD_OPEN} !== undefined && \\{`,
    paths: SOURCE_PATHSPECS,
    skipComments: true,
    remedy:
      "Use `...omitUndefined({ x })` from @alexkroman1/aai/utils.\n" +
      "All three spellings mean the same thing and this rule sees all three —\n" +
      "`x !== undefined ? { x } : {}`, `x === undefined ? {} : { x }`, and\n" +
      "`x !== undefined && { x }`.\n" +
      "Baseline an occurrence only when the GUARD IS NOT THE VALUE —\n" +
      "`params.port !== undefined ? { AAI_GUEST_PORT: String(params.port) }`\n" +
      'would stringify undefined into "undefined", and\n' +
      "`opts.mode !== undefined ? { mode: 0o700 }` sets a different value from\n" +
      "the one it tests.\n" +
      "A frozen `contracts/compatibility/**` example is the other legitimate\n" +
      "entry: those are authoring examples written the way an epoch WAS\n" +
      "authored, and editing one destroys the check it exists to be.",
  },
  {
    id: 22,
    key: "rule22_truthySpread",
    label: "truthiness-guarded conditional spread",
    // Rule 2's sibling, and the FIRST rule here seeded as DEBT rather than as a
    // short list of legitimate exceptions. Its baseline opens at 147 occurrences
    // across 77 files, which is the same order as the escape-hatch ratchet's
    // `as unknown as` (83 across 59) and 7x this gate's largest existing entry.
    // That is stated rather than hidden because it changes how an entry here
    // reads: for every other rule a baselined line is a decision someone
    // defends, and for this one it is a line nobody has looked at yet. The goal
    // is zero.
    //
    // Seeding is the cheap half of the alternative. `--update` refuses to raise,
    // so the only other way to introduce this rule is to convert all 147 sites
    // in one commit — and a conversion is NOT mechanical here (see the remedy),
    // so that commit would be 147 behaviour judgements landing together. Counting
    // stops the growth today, which is the whole finding: `as never` went 98 ->
    // 110 in three days while uncounted, and this family is bigger than that was.
    //
    // Why it is not folded into rule 2: same shape, different remedy. Read the
    // `undefined`-is-a-boundary paragraph on rule 2.
    re: SPREAD_TRUTHY,
    paths: SOURCE_PATHSPECS,
    skipComments: true,
    samples: {
      matches: [
        "    ...(auth && { auth }),",
        "    ...(notifier ? { notifier } : {}),",
        // Optional chaining is the one punctuation a bare truthiness test may
        // carry, which is why `MEMBER_Q` exists apart from `MEMBER`.
        "      ...(startOpts?.onOpen ? { onOpen: startOpts.onOpen } : {}),",
        // The brace-at-end-of-line form Biome emits for a long property list.
        "    ...(overrides.studioSessionRegistry && {",
      ],
      ignores: [
        // Rule 2's three shapes: a different rule with an exact remedy.
        "    ...(x !== undefined ? { x } : {}),",
        "    ...(x === undefined ? {} : { x }),",
        "    ...(x !== undefined && { x }),",
        // A comparison is not a bare truthiness test.
        "    ...(failures.length > 0 && { failures }),",
        '    ...(init.body != null && { "Content-Type": "application/json" }),',
        '    ...("url" in opts.bundle ? { url: opts.bundle.url } : {}),',
        // An ARRAY spread, which `omitUndefined` cannot express — the trailing
        // brace is what excludes it, exactly as in rule 2.
        "    ...(placed ? [item] : []),",
      ],
    },
    remedy:
      "A truthiness guard on a conditional spread is THREE different\n" +
      "situations wearing one spelling, and which one it is decides the fix:\n\n" +
      "1. The value cannot be falsy-but-defined — a function, an object, a\n" +
      "   validated slug. Then the guard is a presence test written the loose\n" +
      "   way, and `...omitUndefined({ x })` is an exact rewrite. Most of the\n" +
      "   seeded occurrences are this one.\n" +
      '2. Dropping `""` / `0` / `false` is DELIBERATE. Then the truthiness is\n' +
      "   load-bearing, `omitUndefined` would change behaviour, and the\n" +
      "   occurrence stays — baseline it with a comment saying which falsy\n" +
      "   value it is filtering and why.\n" +
      "3. The GUARD IS NOT THE VALUE — `...(opts.allowPreviewSlug ? {\n" +
      "   allowPreviewSlug: true } : {})` sets a literal, and\n" +
      '   `...(body ? { body, duplex: "half" } : {})` adds a second key.\n' +
      "   `omitUndefined` cannot express either; baseline with a comment, the\n" +
      "   same way rule 2 documents its own guard-is-not-the-value entries.\n" +
      "4. It is a TWO-WAY CHOICE, not an optional key: `...(opts.slug ? {} :\n" +
      "   { retry: 0 })` spreads on the FALSY side, and `...(error ? { error }\n" +
      "   : { result })` spreads a different object in each branch. Neither is\n" +
      "   an optional-key spread and `omitUndefined` has nothing to say about\n" +
      "   either; both are reported because the else branch is not something a\n" +
      "   line-based pattern can inspect — rule 2 over-reports the same shape\n" +
      "   for the same reason. Baseline with a comment.\n\n" +
      "Do NOT convert by pattern-matching the spelling. The whole reason this\n" +
      "is a separate rule from rule 2 is that rule 2's rewrite is mechanical\n" +
      "and this one's is a judgement about the value's type.\n\n" +
      "A multi-line spread whose `?` wraps to the next line is NOT reported —\n" +
      "`git grep` is line-based, and the alternative that would catch it also\n" +
      "catches every wrapped spread of a plain call. Measured: 15 multi-line\n" +
      "spreads exist and none is this shape.",
  },
  {
    id: 17,
    key: "rule17_openCodedRecordGuard",
    label: "open-coded record guard",
    // FOUR spellings: the positive conjunction in both operand orders, and the
    // NEGATED DISJUNCTION in both — `if (typeof v !== "object" || v === null)
    // return null;` followed by a cast, which is how a guard clause is written
    // and which is how this codebase actually writes it.
    //
    // The two-way version of this pattern graded 1 occurrence out of 21 and
    // printed a checkmark. Its own comment argued that a one-way pattern "would
    // have left a quarter of them representable"; leaving the negated form out
    // left 95%. De Morgan is not a different check, it is the same check read
    // from the failing side, and the cast that follows it is the same cost —
    // which is the thing the rule is actually about.
    //
    // The null half is still what makes this a duck-type rather than a narrow.
    // `typeof addr === "object" && addr` (an `AddressInfo | string | null` from
    // `server.address()`) and `typeof root === "object"` (a declared union in
    // `studio/build.ts`) are ordinary union narrowing over a type the compiler
    // already knows, and none of the four alternatives matches either — which is
    // the whole reason this rule can run without an allowlist of them.
    re:
      `${TYPEOF_OBJECT}${AND}${NOT_NULL}|${NOT_NULL}${AND}${TYPEOF_OBJECT}|` +
      `${NOT_TYPEOF_OBJECT}${OR}${IS_NULL}|${IS_NULL}${OR}${NOT_TYPEOF_OBJECT}`,
    paths: SOURCE_PATHSPECS,
    skipComments: true,
    remedy:
      // Not "Use `isRecord(value)` from …", which reads better and trips
      // `noSecrets`: the heuristic scores the whole literal, and the call's
      // parens and the scoped path together push it over. The module doc's
      // point 2 is about the REGEXES; it applies to remedy prose too.
      "Use the `isRecord` guard from @alexkroman1/aai/utils.\n" +
      "\n" +
      "The narrowing is the point, not the keystrokes. This spelling narrows to\n" +
      "`object`, on which every field read is an error — so all twelve sites it\n" +
      "replaced paid for the check a SECOND time with a cast\n" +
      "(`(v as { kind?: unknown }).kind`, `(v as PromiseLike<unknown>).then`).\n" +
      "A cast asserts what the check was supposed to establish and stops\n" +
      "reporting the moment the shape moves. `isRecord` returns\n" +
      "`value is Record<string, unknown>`, so the cast goes with it.\n" +
      "\n" +
      "Note it EXCLUDES arrays, because every caller here reads a named field.\n" +
      'For "any non-null object, arrays included", write the two comparisons\n' +
      "inline and baseline it — `sdk/standard-schema.ts` narrows a declared\n" +
      "union that way and is the entry to copy.\n" +
      "\n" +
      "The guard is defined in a LEAF module so that anything may import it;\n" +
      "if it looks unreachable from where you are, check that before writing\n" +
      "the comparisons out — an import cycle was the historical reason nine\n" +
      "of these existed inside this package at once.\n" +
      "\n" +
      "A `scripts/*.mjs` gate is the one place the remedy genuinely does not\n" +
      "apply: plain node with no build step cannot import the SDK's TypeScript,\n" +
      "and a second copy of the guard living in `scripts/` would be the very\n" +
      "duplication this rule exists to stop. Those are baselined, one line each.\n" +
      "\n" +
      "In `packages/aai-gates`, which may import no workspace package, use the\n" +
      "gate-local `isRecord` exported by `_gate-support.ts` beside the spec.",
  },
  {
    id: 18,
    key: "rule18_splitOnQuestionMark",
    label: "hand-split request target",
    // The CALL, not the indexing, so both halves are caught with one pattern —
    // `[0]` (the path) and `[1]` (the query) were each open-coded, and the
    // second is the one that is wrong.
    re: `${SPLIT_ON_QUERY}`,
    paths: SOURCE_PATHSPECS,
    skipComments: true,
    remedy:
      "Use requestPath or requestQuery from @alexkroman1/aai/internal.\n" +
      "\n" +
      "Taking index 1 of the split keeps only the segment BETWEEN the first\n" +
      "and second question mark, so a query value carrying a literal one is\n" +
      "silently truncated — a namespace of `a?b` reads as `a`. That was the\n" +
      "spelling at five of the six query sites in this repo, against two\n" +
      "other spellings that got it right, one of which carried a comment\n" +
      "explaining the hazard that nothing else could see.\n" +
      "\n" +
      "The path half has the mirror-image problem. A split never returns an\n" +
      "empty array, so index 0 is always a string and the fallback after it\n" +
      "is dead code that exists to satisfy `noUncheckedIndexedAccess`. Four\n" +
      "different dead fallbacks were in the tree, which left a reader to work\n" +
      "out which one was load-bearing.\n" +
      "\n" +
      "Splitting a string that is NOT a request target is legitimate and\n" +
      "baselined: `aai-cli/workflow-bundler.ts` strips a Vite module id's query\n" +
      "suffix, where there is no request and no path to answer with.",
  },
  {
    id: 28,
    key: "rule28_argvScan",
    label: "argv scanned by hand (parse it strictly)",
    re: ARGV_SCAN,
    paths: SCRIPT_PATHSPECS,
    // The pattern is the METHOD, not the flag, so a mention in prose reads as a
    // hit — and half this file's job is describing what it bans. Every module in
    // the rule set is also in the gate's SELF_REFERENTIAL list.
    skipComments: true,
    samples: {
      matches: [
        'const CHECK = process.argv.includes("--check");',
        '  const i = process.argv.indexOf("--package");',
        // The six loadtest harnesses' reader, with its template literal
        // flattened to a plain comparison. Verbatim it read
        // a.startsWith(BACKTICK --DOLLAR{name}= BACKTICK), which biome's
        // noTemplateCurlyInString reads as a placeholder somebody forgot to
        // make a template — and the repo is otherwise warning-clean. Nothing is
        // lost: what these samples prove is that the pattern keys on
        // process.argv plus the METHOD, and the argument is not part of it.
        'const hit = process.argv.find((a) => a === "--speak");',
      ],
      ignores: [
        // The remedy: hand the arguments to a parser.
        "    args: [...(argv ?? process.argv.slice(2))],",
        "const arg = valueReader(process.argv.slice(2));",
        // A main-module guard, which is not argument parsing at all.
        "if (process.argv[1] === import.meta.filename) {",
        // A method on a LOCAL argv — what `_args.mjs` is built out of, and the
        // one shape a pattern keyed on the method alone would wrongly ban.
        '    const hit = argv.find((arg) => arg === "--speak");',
        '  const force = argv.includes("--force");',
      ],
    },
    remedy:
      "Use parseScriptArgs from scripts/_args.mjs, which is node:util's\n" +
      "parseArgs with strict: true and a usage error that names the script.\n\n" +
      "The point is not tidiness. An argv SCAN cannot fail: includes, indexOf\n" +
      "and find all answer the same thing for a flag that is absent and for a\n" +
      "flag that is misspelled, so a typo is indistinguishable from a default.\n" +
      "Six gates in this directory decided whether to VERIFY or to WRITE THE\n" +
      "TREE on exactly that read — sync-agent-guide, sync-scaffold-versions,\n" +
      "sync-guest-toolchain, sync-workflow-schema, docs-markdown and\n" +
      'api-report, each a `const CHECK = process.argv.includes("--check")`\n' +
      "followed by `if (!CHECK) { write }`. So `--chekc`, or `--check=1`, or a\n" +
      "wrapper that swallowed the argument, rewrote the committed copy the gate\n" +
      "exists to compare against and exited 0. That is this repo's standing\n" +
      "failure shape — a gate whose success output is indistinguishable from a\n" +
      "gate that checked nothing — reached by a new route.\n\n" +
      "indexOf plus argv[i + 1] has a second mode: it answers undefined for a\n" +
      "value flag in final position, which the caller then reads as 'not\n" +
      "given'. requiredValue covers the one parseArgs cannot see, an EMPTY\n" +
      "string, which is what a quoted CI matrix variable sends to --package\n" +
      "when it does not expand.\n\n" +
      "Two legitimate shapes, neither matched: process.argv[1] in a\n" +
      "main-module guard, and a wrapper that forwards a whole command\n" +
      "(dev-server.mjs, with-test-pg.mjs) — those take parseLeadingFlags,\n" +
      "which is strict about its OWN flags and passes the rest through.\n\n" +
      "The rule is ABSOLUTE: there are no occurrences left, and no baseline.\n" +
      "A script whose knobs are genuinely open-ended (the loadtest harnesses)\n" +
      "uses valueReader, which reads a LOCAL argv and so does not match.",
  },
  {
    id: 39,
    key: "rule39_jsonShapeProse",
    label: "a prompt restating the JSON shape beside a schema",
    re: JSON_SHAPE_PROSE,
    paths: TEMPLATE_SOURCE_PATHSPECS,
    // A module doc explaining what `stepGenerateJson` appends says "JSON only"
    // in prose; a comment is not a prompt.
    skipComments: true,
    samples: {
      matches: [
        // The sentence, in a `system:` string and in a prompt.
        '      system: "You audit recorded calls. You answer with JSON and nothing else.",',
        '      "Answer with JSON only, in this shape:\\n" +',
        // The shape, as a TYPE listing and as a placeholder listing.
        '      `Reply with JSON only: {"headline": string, "points": string[]}. ` +',
        '      `{"headline": "...", "risks": ["..."], "spoken": "..."}\\n\\n` +',
        '        \'{"summary": string, "keyPoints": string[]}. Keep the summary short\' +',
      ],
      ignores: [
        // The remedy: the schema carries the shape, `.describe()` the guidance.
        "  const reply = await orFail(stepGenerateJson)(prompt, { schema: Summary });",
        '  headline: z.string().describe("One line naming what the call was about."),',
        "  points: z.array(z.string()).transform((a) => a.slice(0, MAX_POINTS)),",
        // A spec's stubbed reply IS JSON: a value after the colon, not a type.
        `  const reply = '${JSON.stringify({ headline: "H", points: ["a"] })}';`,
        "  const body = JSON.stringify(reply);",
        // A `system:` line that says what the model IS, not what shape to answer in.
        '      system: "You summarize recordings for a daily digest.",',
      ],
    },
    remedy:
      "Delete the sentence. `stepGenerateJson(prompt, { schema })` and\n" +
      "`ctx.generate({ prompt, schema })` append the schema's own JSON shape\n" +
      "to the request and validate the reply against it, so a `system:` or a\n" +
      'prompt that spells the shape again — `Reply with JSON only: {"headline":\n' +
      "string, …}` — is a second copy of the contract that drifts from the\n" +
      "first the day a field is added, and a model told two shapes obeys one.\n" +
      "\n" +
      "Per-field guidance goes on the SCHEMA FIELD with `.describe()`:\n" +
      "\n" +
      '  headline: z.string().describe("One line naming what the call was about."),\n' +
      "\n" +
      "That sentence reaches the model inside the schema it is validated\n" +
      "against, beside the field it describes, instead of in a paragraph the\n" +
      "schema cannot see. A cap on an array belongs in the schema too —\n" +
      "`.transform((a) => a.slice(0, N))` — rather than in prose the model may\n" +
      "or may not honour.\n" +
      "\n" +
      "Scoped to the templates' shipped source because that is what a user\n" +
      "copies, and a spec's stubbed reply is JSON by design. Baselined where\n" +
      "the prose still stands; the budget only comes down.",
  },
  {
    id: 40,
    key: "rule40_arbitraryTextSize",
    label: "an arbitrary text-[Npx] size in the studio front-end",
    // A size in brackets; an arbitrary colour or a named step is not one.
    re: ARBITRARY_TEXT_SIZE,
    paths: STUDIO_CLIENT_SOURCE_PATHSPECS,
    skipComments: true,
    samples: {
      matches: [
        '  <p className="text-[13px] text-muted">',
        '  <span className="text-[11px]">',
        "  @apply self-start text-[10px];",
        '  <h1 className="md:text-[1.75rem]">',
      ],
      ignores: [
        '  <p className="text-sm text-muted">',
        '  <span className="text-2xs">',
        '  <h1 className="text-[#131210]">',
        '  <div className="min-h-[84px]">',
      ],
    },
    remedy:
      "Use a named step of the studio's type scale, declared in\n" +
      "`packages/aai-studio-client/src/styles.css`'s `@theme`.\n" +
      "\n" +
      "An arbitrary `text-[13px]` sets the size and nothing else, so the\n" +
      "element inherits whatever line-height is above it while a `text-sm`\n" +
      "beside it carries the step's own — the same text at two leadings — and\n" +
      "a change to the scale misses every arbitrary site. Override the leading\n" +
      "explicitly (`leading-5`) where a step's is wrong; a size the scale lacks\n" +
      "is a new named step in `@theme`, not a one-off.",
  },
];

// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />
/**
 * Guards the `ci` job in `.github/workflows/check.yml` — the SINGLE required
 * check that branch protection is pointed at.
 *
 * Four specs in this package already read `check.yml`, and every one of them
 * asks the same narrow question: does this gate's NAME still appear somewhere
 * in the file? None looked at the job that decides whether the workflow passed,
 * and that job had two defects at once:
 *
 * - **`setup` was not in `needs`.** All five real jobs declare `needs: setup`,
 *   so a broken lockfile or a failing `turbo run build` fails `setup` and
 *   GitHub reports every downstream job as `skipped` — a result the gate never
 *   looked at, because the job that produced it was not among its dependencies.
 * - **`"skipped"` was accepted as a pass.** Under `if: always()` the two
 *   compose: `setup` fails, all five downstream jobs report `skipped`, the loop
 *   accepts every one of them, prints "All CI jobs passed" and exits 0. A green
 *   required check over a tree that was never built and never tested.
 *
 * That is the same failure shape the ratchets in this package are specced
 * against — something green that checked nothing — sitting on the one check
 * protecting `main`, so it belongs here beside them rather than in a comment.
 *
 * It reads its subject as TEXT (`?raw`, eager) rather than importing it: this
 * package's tsconfig pulls in no node types, and a spec that imported the
 * script it guards would be asserting a module against itself.
 *
 * The parsing is deliberately not a YAML library. Five facts are read — the job
 * names, one `needs:` list, one shell loop, the `push:` branch list and the
 * concurrency block — this package carries no YAML parser, and a malformed file
 * fails the shape assertions below anyway.
 */

import { describe, expect, test } from "vitest";
import {
  bracketList,
  byCodeUnit,
  packageDirOf,
  sole,
  withoutYamlComments,
  workflowJobs,
} from "./_gate-support.ts";

const workflow = sole(
  import.meta.glob("../../../.github/workflows/check.yml", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
);

/** The composite action that holds every job's prologue (#1935). */
const setupAction =
  sole(
    import.meta.glob("../../../.github/actions/setup-workspace/action.yml", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  ) ?? "";

/**
 * Every workspace package manifest, for the coverage-matrix spec below.
 *
 * `eager` and `?raw` like the workflow above: this package carries no way to
 * read the filesystem at test time, and the glob is what turbo hashes.
 */
const manifests: Record<string, string> = import.meta.glob("../../*/package.json", {
  query: "?raw",
  import: "default",
  eager: true,
});

/**
 * The jobs, read structurally and SHARED.
 *
 * This file's readers were the sound ones — bounded by the next job key,
 * throwing on a job the workflow does not declare — while the two `ship.yml`
 * specs each sliced by the name of whatever job came next. They are one reader
 * now, in `_gate-support.ts`, which is where a shared SOURCE reading belongs;
 * the assertions below are still this spec's own.
 */
const jobs = workflowJobs(workflow ?? "", "check.yml");
const { header, names: jobNames } = jobs;
const jobBody = jobs.body;

/** The `branches: [...]` list belonging to the `push:` trigger. */
function pushBranches(): string[] {
  const found = /^\s*push:\s*\n\s*branches:\s*\[([^\]]*)\]/m.exec(header());
  if (found === null)
    throw new Error("check.yml declares no `push:` trigger with a bracketed `branches:`");
  return bracketList(found[1]);
}

/**
 * The `needs:` list of a job, in declaration order.
 *
 * Still THROWS on a job that declares none — this spec only ever asks it of
 * jobs whose whole point is an ordering edge, so an empty answer there would be
 * the vacuous pass rather than a fact about the file.
 */
function needsOf(name: string): string[] {
  const declared = jobs.needs(name);
  if (declared.length === 0) throw new Error(`the ${name} job declares no \`needs:\``);
  return declared;
}

describe("the ci gate job", () => {
  test("the workflow is readable and declares several jobs", () => {
    expect(workflow, ".github/workflows/check.yml not found").toBeTypeOf("string");
    // A floor, for the reason every gate in this package carries one: an empty
    // parse would make every assertion below a statement about nothing, and
    // "the gate needs every job" is vacuously true of no jobs.
    expect(jobNames().length, "no jobs parsed out of check.yml").toBeGreaterThanOrEqual(6);
    expect(jobNames(), "the required gate job is gone").toContain("ci");
  });

  test("its needs cover EVERY other job in the workflow", () => {
    // `setup` was the one missing, and it is the one whose failure the gate most
    // needs to see: every other job depends on it, so its failure arrives
    // downstream as `skipped` rather than as a failure of anything the gate was
    // watching.
    //
    // Derived from the parsed job list rather than a hand-kept array, so a NEW
    // job is covered on the day it is added — a list here would rot exactly the
    // way the one in the workflow did.
    const others = jobNames().filter((name) => name !== "ci");
    expect(others.length, "no non-gate jobs parsed").toBeGreaterThanOrEqual(5);
    for (const job of others) {
      expect
        .soft(
          needsOf("ci"),
          `the ci gate does not depend on "${job}", so that job's failure cannot fail the gate`,
        )
        .toContain(job);
    }
  });

  test("every job it depends on is read in the result check", () => {
    // `needs` alone only ORDERS the job. A dependency whose `result` is never
    // interpolated into the loop's input is watched by nothing, which is a
    // second route to the same green-over-a-failure outcome.
    const body = jobBody("ci");
    for (const job of needsOf("ci")) {
      expect
        .soft(body, `the ci gate never reads needs.${job}.result`)
        .toContain(`needs.${job}.result`);
    }
  });

  test("it does not accept a skipped job as a pass", () => {
    // The other half of the defect. No downstream job carries an `if:` condition
    // of any kind, so `skipped` can only ever mean "a dependency failed" — and
    // accepting it is what turned a failed `setup` into "All CI jobs passed".
    //
    // Asserted on the STRING the shell compares: a job that legitimately skips
    // ITSELF needs its own accepted-result handling, never a blanket allowance
    // restored here.
    expect(
      jobBody("ci"),
      'the ci gate accepts "skipped" again — a failed `setup` makes every other job skip',
    ).not.toContain('"skipped"');
  });

  test("it runs on a push to main, so something evaluates the branch itself", () => {
    // The gate above is about a run REACHING a verdict. This is about a run
    // happening at all: with `main` absent from the push list every run of this
    // workflow was a `pull_request` evaluating a MERGE REF, so nothing anywhere
    // evaluated main — and `ship.yml` / `docs.yml`, which no pull request
    // runs, broke unreported (the release line: 20 of 30 consecutive pushes). Same silent-absence shape as the rest of this package's gates:
    // a green PR history that says nothing about the branch it merged into.
    expect(
      pushBranches(),
      "check.yml no longer runs on a push to main — nothing evaluates the branch, only merge refs",
    ).toContain("main");
  });

  test("the version branch is NOT in the push list", () => {
    // `changeset-release/main` used to sit beside `main` here, and it was a pure
    // duplicate: that branch's PR targets main, so the `pull_request` arm
    // already covers it, and the two runs get different concurrency groups
    // (`check-<number>` vs `check-<sha>`), so nothing dedupes them — every push
    // to a Version Packages PR ran this whole matrix twice. 97 such push runs
    // are in the history.
    //
    // Asserted rather than commented because the entry is INVISIBLE: the only
    // identity the release line has is `GITHUB_TOKEN`, which cannot trigger a
    // workflow, so it would fire nothing — and the day somebody gives that job
    // an App token it silently resumes double-running. Same shape as this
    // package's other gates: config that looks live and checks nothing.
    expect(
      pushBranches(),
      "the version branch is back in the push list — its pull_request arm already covers it, so the whole matrix runs twice",
    ).not.toContain("changeset-release/main");
  });

  test("its push concurrency group is per-COMMIT", () => {
    // The other half of the spec below, and the half that makes it mean
    // anything. GitHub keeps at most ONE pending run per concurrency group and
    // cancels it when a newer run joins, so `cancel-in-progress: false` does not
    // save a QUEUED run — with every commit on main sharing one `github.ref`
    // group, each main run died at the exact second the next merge arrived. Over
    // 28 consecutive main pushes: 5 cancelled, every one's `updated_at` equal to
    // the next run's `created_at`, and nothing reached a verdict on main across
    // five merges on 2026-08-18.
    //
    // The PR side must stay keyed on the PR NUMBER: a pull request's `github.sha`
    // is the merge ref and changes on every push, so a bare per-SHA group would
    // put each push in its own group and cancel nothing.
    const found = /^\s*group:\s*(.+)$/m.exec(header());
    expect(found, "check.yml declares no concurrency `group`").not.toBeNull();
    const group = found?.[1]?.trim() ?? "";
    expect(
      group,
      "the push concurrency group is keyed on the ref again — the next merge cancels the previous commit's pending run",
    ).toContain("github.sha");
    expect(
      group,
      "the concurrency group no longer keys pull requests by number — a merge-ref sha changes per push, so nothing would be superseded",
    ).toContain("pull_request.number");
  });

  test("it does not cancel superseded runs on a push", () => {
    // Cancelling is right for a pull request, where only the newest push is a
    // candidate. On a push it drops the verdict for a commit that is already on
    // the branch, which is worst exactly when merges are landing fastest — so
    // the setting has to be an expression scoped to pull requests, never a bare
    // `true`.
    const found = /^\s*cancel-in-progress:\s*(.+)$/m.exec(header());
    expect(found, "check.yml declares no `cancel-in-progress`").not.toBeNull();
    const value = found?.[1]?.trim() ?? "";
    expect(
      value,
      "cancel-in-progress is unconditional again — a push to main cancels the previous commit's verdict",
    ).not.toBe("true");
    expect(value, "cancel-in-progress is no longer scoped to pull requests").toContain(
      "pull_request",
    );
  });

  test("it fails the run rather than only reporting", () => {
    const body = jobBody("ci");
    expect(body, "the ci gate no longer runs `if: always()`").toContain("if: always()");
    // Without a non-zero exit the job is decorative: branch protection reads the
    // job's conclusion and nothing else.
    expect(body, "the ci gate never exits non-zero").toContain("exit 1");
    expect(body, "the ci gate no longer compares against success").toMatch(/!=\s*"success"/);
  });
});

/**
 * The Postgres image pull, which is the one network fetch on the required path.
 *
 * Guarded because a retry loop that has stopped retrying looks EXACTLY like one
 * that works — the job is green either way until the registry throttles, and
 * then it is a red on the only required check with no test executed. That
 * happened three times across two PRs on 2026-08-18, all cleared by a rerun.
 */
describe("the Postgres image pull", () => {
  const pgStep = jobBody("scenario");

  test("the pull is its own command, so it can be retried", () => {
    // `docker run` pulls implicitly and cannot be retried without also
    // re-creating the container, which is why the two are separate.
    expect(pgStep, "the image is no longer pulled before `docker run`").toContain("docker pull");
  });

  test("it retries more than once, with a growing delay", () => {
    const loop = /for attempt in ([^\n]+); do/.exec(pgStep);
    expect(loop, "the pull is not wrapped in an attempt loop").not.toBeNull();
    const attempts = (loop?.[1] ?? "").trim().split(/\s+/).filter(Boolean);
    expect(
      attempts.length,
      "one attempt is not a retry — a rate limit needs a second request",
    ).toBeGreaterThan(1);
    // Backoff, not a fixed delay: the quota is per unit TIME, so equal short
    // waits spend the same exhausted budget again.
    expect(pgStep, "the delay no longer grows between attempts").toMatch(
      /delay=\$\(\(delay \* \d+\)\)/,
    );
  });

  test("a non-transient failure is NOT retried", () => {
    // A wrong tag must stay fast and loud. Blanket retries would spend the whole
    // backoff in front of an error nobody reads — the same argument as the
    // extension check in that step.
    expect(pgStep, "the retry no longer classifies the failure text").toContain("toomanyrequests");
    expect(pgStep, "a non-transient pull failure is retried instead of failing fast").toMatch(
      /NON-transient|not retrying/,
    );
  });

  test("a SUCCESSFUL pull reports which attempt it took", () => {
    // The output is captured so it can be classified, so a green log says
    // nothing on its own — and the attempt count is the only evidence that
    // throttling is getting worse, on the step whose reason for existing is
    // throttling. Silence on the happy path is the wrong silence here.
    expect(pgStep, "a successful pull no longer reports its attempt number").toMatch(
      /succeeded on attempt \$\{attempt\}/,
    );
  });

  test("each attempt falls back across registries, pulling one pinned DIGEST", () => {
    // public.ecr.aws's anonymous DATA cap is per IP per month, not per unit
    // time, so no backoff inside a job outlasts it (2026-09-30: all four
    // attempts refused while ghcr.io and Docker Hub served the same digest).
    // A digest, not a tag, is what makes trying another registry safe.
    const registries = /for registry in ([^\n]+); do/.exec(pgStep);
    expect(registries, "the pull no longer falls back to another registry").not.toBeNull();
    expect(
      (registries?.[1] ?? "").trim().split(/\s+/).length,
      "a fallback needs more than one registry",
    ).toBeGreaterThan(1);
    expect(pgStep, "the image is no longer pinned by digest").toMatch(
      /PG_REF=\S+@sha256:[0-9a-f]{64}/,
    );
    expect(pgStep, "a data-cap refusal is no longer classified as transient").toContain(
      "data limit",
    );
    // ghcr.io throttles with `retry-after: …, allowed: 44000/minute` and no
    // `toomanyrequests`; unmatched, it failed main (2026-10-29) as NON-transient.
    // Comments stripped: the step's own note quotes the throttle text.
    expect(
      withoutYamlComments(pgStep),
      "ghcr.io's retry-after throttle is no longer transient",
    ).toContain("retry-after");
  });

  test("the Supabase stack's retry switches registry, not only waits", () => {
    // Same failure, other job: `supabase start` pinned to public.ecr.aws hit
    // its data cap on every one of four attempts (2026-09-30). Only a second
    // registry clears that, so the retry must move `SUPABASE_INTERNAL_IMAGE_REGISTRY`.
    const stack = jobBody("platform-stack");
    const registries = /registries=\(([^)]+)\)/.exec(stack);
    expect(registries, "`supabase start` no longer rotates registries").not.toBeNull();
    expect(
      new Set((registries?.[1] ?? "").trim().split(/\s+/)).size,
      "a rotation needs more than one distinct registry",
    ).toBeGreaterThan(1);
    expect(stack, "the retry no longer sets the registry per attempt").toMatch(
      /export SUPABASE_INTERNAL_IMAGE_REGISTRY="\$\{registries\[/,
    );
    expect(stack, "a data-cap refusal no longer triggers the retry").toContain("data limit");
    expect(stack, "ghcr.io's retry-after throttle no longer triggers the retry").toContain(
      "retry-after",
    );
  });

  test("every workspace cache is keyed on the Node its own job set up", () => {
    // The key hashed `.node-version`, which the matrix legs never read (#1936):
    // a bump past the engine floor would restore one major's node_modules into
    // a job running another. The restore and the save live in ONE place now,
    // `setup-workspace` (#1935), and must name ITS setup-node's output.
    const offenders = (action: string): string[] => {
      const body = withoutYamlComments(action);
      const keys = [...body.matchAll(/key: (workspace-[^\n]+)/g)].map((m) => m[1] ?? "");
      const setsUpNode = /- id: node\n\s+uses: actions\/setup-node@/.test(body);
      if (keys.length < 2) return ["the restore or the save is gone"];
      if (!setsUpNode) return ["setup-node no longer has id `node`"];
      return keys.filter((key) => !key.includes("steps.node.outputs.node-version"));
    };
    expect(offenders(setupAction)).toEqual([]);
    // The shape that shipped is caught.
    const old = setupAction.replace(
      /steps\.node\.outputs\.node-version/g,
      "hashFiles('.node-version')",
    );
    expect(offenders(old).length).toBeGreaterThan(0);
  });

  test("every job sets the workspace up through the one composite action", () => {
    // Six hand-written copies of the prologue drifted (#1893, #1935). A job
    // that installs must do it through `setup-workspace`, never by hand.
    const users = jobNames().filter((name) =>
      withoutYamlComments(jobBody(name)).includes("uses: ./.github/actions/setup-workspace"),
    );
    expect(users.length, "no job uses setup-workspace").toBeGreaterThanOrEqual(6);
    const byHand = jobNames().filter((name) => {
      const body = withoutYamlComments(jobBody(name));
      return /pnpm install|uses: actions\/setup-node@|uses: pnpm\/action-setup@/.test(body);
    });
    expect(byHand, "these jobs set up pnpm/Node by hand").toEqual([]);
    expect(withoutYamlComments(jobBody("setup")), "setup no longer SAVES the workspace").toMatch(
      /mode: save/,
    );
  });

  test("the Supabase stack excludes only container names the CLI accepts", () => {
    // `analytics`, `rest`, `meta` and `inbucket` are service names the CLI
    // rejects ("not valid to exclude"), so those services started anyway (#2009).
    // The valid set is `supabase start --help`'s, CLI 2.x.
    const valid = new Set([
      "gotrue",
      "realtime",
      "storage-api",
      "imgproxy",
      "kong",
      "mailpit",
      "postgrest",
      "postgres-meta",
      "studio",
      "edge-runtime",
      "logflare",
      "vector",
      "supavisor",
    ]);
    const stack = withoutYamlComments(jobBody("platform-stack"));
    const excluded = /supabase start -x (\S+)/.exec(stack)?.[1]?.split(",") ?? [];
    expect(excluded.length, "`supabase start` no longer excludes anything").toBeGreaterThan(0);
    expect(excluded.filter((name) => !valid.has(name))).toEqual([]);
    expect(["analytics", "rest"].filter((name) => !valid.has(name))).toHaveLength(2);
  });

  test("the Supabase stack retries a port-bind failure", () => {
    const stack = withoutYamlComments(jobBody("platform-stack"));
    expect(stack, "a port-bind failure is no longer classified").toContain(
      "address already in use",
    );
    expect(stack, "the port-bind retry no longer names the holder").toMatch(/\bss -ltnp\b/);
  });

  test("exhausting the retries FAILS the job", () => {
    // The trap this guards is a loop that falls out and carries on, leaving
    // `docker run` to fail later with an error naming the container rather than
    // the pull — or worse, a suite that skips itself.
    expect(pgStep, "a pull that never succeeded no longer exits non-zero").toMatch(
      /pulled:-0.*\n?[\s\S]{0,200}?exit 1/,
    );
  });
});

describe("the coverage test matrix", () => {
  /**
   * The package directory a glob key names.
   *
   * Vite normalizes the globbing package's OWN manifest to `./package.json`
   * rather than `../aai-templates/package.json` — whatever spelling the glob
   * uses, verified against both — so the self entry needs its directory from
   * somewhere else. `import.meta` is that somewhere, rather than a literal name
   * that would go stale if this spec moved. Getting it wrong is silent: the
   * self entry simply drops out, and the package this spec lives in is the one
   * the matrix stops being checked against.
   */
  // Through `repoPathOf` rather than a prefix test: the two glob key shapes it
  // enumerated by hand both moved a level when source went under `src/`.

  /** Package directory names that declare a `test:coverage` script. */
  function packagesWithCoverage(): string[] {
    return Object.entries(manifests)
      .filter(([, source]) => /"test:coverage"\s*:/.test(source))
      .map(([key]) => packageDirOf(key))
      .filter((dir) => dir !== "")
      .sort(byCodeUnit);
  }

  /** The entries of the `test` job's `package: [...]` matrix, as written. */
  function matrixEntries(): string[] {
    const found = /^\s*package:\s*\[([^\]]*)\]/m.exec(jobBody("test"));
    if (found === null) throw new Error("the test job declares no bracketed `package:` matrix");
    return bracketList(found[1]);
  }

  /**
   * Every package the matrix runs. An entry with spaces is a GROUP sharing one
   * leg (#1937), so the members are what must match, not the entries.
   */
  const membersOf = (entries: string[]): string[] =>
    entries.flatMap((entry) => entry.split(/\s+/).filter(Boolean));

  function matrixPackages(): string[] {
    return membersOf(matrixEntries()).sort(byCodeUnit);
  }

  /** Members named by more than one entry: each would run (and be gated) twice. */
  const duplicated = (entries: string[]): string[] =>
    membersOf(entries).filter((name, i, all) => all.indexOf(name) !== i);

  test("both sides parse to something", () => {
    // The floor every gate in this package carries: two empty lists agree, and
    // "the matrix covers every package" is vacuously true of no packages.
    expect(packagesWithCoverage().length, "no package.json declares test:coverage").toBeGreaterThan(
      5,
    );
    expect(matrixPackages().length, "no matrix entries parsed").toBeGreaterThan(5);
  });

  test("it names EVERY package with a test:coverage script", () => {
    // Twice now a package's whole suite and all four of its coverage floors
    // have been gated by nothing in CI while passing locally, because
    // `scripts/check.mjs` runs `turbo run test:coverage` unfiltered and this
    // list does not: `aai-evals`, and then `aai-runtime`, which arrived with
    // the runtime split and was absent for every PR after it — 147 test files
    // and 2143 tests, in the package that runs every agent. The comment above
    // the list has recorded the bug class since the first one; a comment is
    // not a gate.
    expect(matrixPackages(), "a package with a test:coverage script is not in CI's matrix").toEqual(
      packagesWithCoverage(),
    );
  });

  test("a group entry's members count, and no package is in two entries", () => {
    expect(duplicated(matrixEntries())).toEqual([]);
    // A group is read as its members, and a package listed alone AND in a
    // group is caught.
    expect(membersOf(["aai", "aai-guest-core aai-evals"])).toEqual([
      "aai",
      "aai-guest-core",
      "aai-evals",
    ]);
    expect(duplicated(["aai-evals", "aai-guest-core aai-evals"])).toEqual(["aai-evals"]);
  });

  test("each step reads the entry's members, not the entry as one filter", () => {
    // A group entry interpolated straight into `--filter "./packages/…"` names
    // a directory that does not exist, and turbo runs nothing for it.
    const body = withoutYamlComments(jobBody("test"));
    expect(body).not.toContain('--filter "./packages/${{ matrix.package }}"');
    expect(body).toContain('for pkg in $PACKAGES; do filters+=(--filter "./packages/$pkg")');
    expect(body).toContain('--package "${PACKAGES// /,}"');
  });
});

describe("the platform-stack job's package filter", () => {
  /**
   * Every scenario suite and scenario helper, as text: a `describeWithStack`
   * suite is found by its call site, wherever in the tree it lands.
   */
  const scenarioSources: Record<string, string> = import.meta.glob<string>(
    "../../*/src/**/*.scenario.test.ts",
    { query: "?raw", import: "default", eager: true },
  );

  /** Packages holding at least one suite that calls `describeWithStack(`. */
  function stackSuitePackages(): string[] {
    const dirs = Object.entries(scenarioSources)
      .filter(([, source]) => /\bdescribeWithStack\s*\(/.test(source))
      .map(([key]) => packageDirOf(key));
    return [...new Set(dirs)].sort(byCodeUnit);
  }

  /** The `./packages/<dir>` filters on the step that runs the stack suites. */
  function filteredPackages(): string[] {
    const step = withoutYamlComments(jobBody("platform-stack"))
      .split("\n")
      .find((line) => line.includes("--require-stack"));
    if (step === undefined) {
      throw new Error("platform-stack no longer runs with-test-pg --require-stack");
    }
    return [...step.matchAll(/--filter "\.\/packages\/([\w-]+)"/g)]
      .map((hit) => hit[1] ?? "")
      .sort(byCodeUnit);
  }

  test("the stack run is filtered, not the whole scenario tier", () => {
    // The `scenario` job already runs every scenario file; an
    // unfiltered run here repeated ~70 of them to reach the five that need
    // the stack (#1892).
    expect(filteredPackages().length, "the stack run names no package filter").toBeGreaterThan(0);
  });

  test("every package with a describeWithStack suite is in the filter", () => {
    // AAI_REQUIRE_STACK is exported in this job only, so a stack suite in a
    // package the filter misses SKIPS in every job and never runs at all.
    const stack = stackSuitePackages();
    // A floor: a scan finding nothing would pass the containment below.
    expect(stack.length, "no describeWithStack suite found in any package").toBeGreaterThanOrEqual(
      2,
    );
    const filtered = filteredPackages();
    expect(
      stack.filter((dir) => !filtered.includes(dir)),
      "these packages hold a describeWithStack suite the platform-stack job does not run",
    ).toEqual([]);
  });

  test("the build covers each filtered package's dependencies", () => {
    // The build runs inside `setup-workspace`, which turns each word of
    // `build-filter` into one `--filter`.
    const body = withoutYamlComments(jobBody("platform-stack"));
    const filter = /^\s*build-filter:\s*(.+)$/m.exec(body)?.[1]?.trim().split(/\s+/) ?? [];
    expect(filter.length, "platform-stack no longer passes a build-filter").toBeGreaterThan(0);
    for (const dir of filteredPackages()) {
      expect(filter, `platform-stack no longer builds ${dir} with its dependencies`).toContain(
        `./packages/${dir}...`,
      );
    }
    expect(setupAction, "setup-workspace no longer turns build-filter into --filter").toMatch(
      /for f in \$BUILD_FILTER; do filters\+=\(--filter "\$f"\); done/,
    );
  });
});

describe("the e2e job's shards", () => {
  /** aai-cli's e2e files, the set the `e2e` vitest project includes. */
  const e2eFiles: Record<string, string> = import.meta.glob<string>(
    "../../aai-cli/src/e2e*.test.ts",
    { query: "?raw", import: "default", eager: true },
  );

  test("the file matrix names every e2e file, and nothing else", () => {
    // Sharded by file (#1989): a new `src/e2e*.test.ts` the matrix does not
    // name would run in no CI job at all.
    const onDisk = Object.keys(e2eFiles)
      .map((key) => /\/(e2e[^/]*)\.test\.ts$/.exec(key)?.[1] ?? key)
      .sort(byCodeUnit);
    expect(onDisk.length, "no e2e file found").toBeGreaterThanOrEqual(2);
    const declared = /^\s*file:\s*\[([^\]]*)\]/m.exec(withoutYamlComments(jobBody("e2e")));
    expect(declared, "the e2e job no longer has a `file:` matrix").not.toBeNull();
    expect(bracketList(declared?.[1]).sort(byCodeUnit)).toEqual(onDisk);
  });

  test("each leg runs only its own file", () => {
    const body = withoutYamlComments(jobBody("e2e"));
    expect(body).toMatch(/turbo run check:e2e[^\n]*-- "src\/\$\{E2E_FILE\}\.test\.ts"/);
    expect(body).toMatch(/E2E_FILE: \$\{\{ matrix\.file \}\}/);
  });
});

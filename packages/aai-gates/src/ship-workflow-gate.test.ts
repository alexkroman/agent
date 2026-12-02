// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />
/**
 * The ORDERING in `.github/workflows/ship.yml`, which used to be three
 * workflows and two polling scripts.
 *
 * The two gate specs this file replaces (`npm-wait-gate.test.ts`,
 * `guest-image-wait-gate.test.ts`) each guarded a waiter that stood in for a
 * dependency GitHub Actions could not express across workflows. Both waiters
 * are deleted, so what needs guarding is no longer a poll loop or a packument
 * shape — it is the `needs:` edges themselves, plus the two places the release's
 * packed tarballs are handed along. Every one of them is a single line that can
 * be dropped in an edit while the workflow still parses, still runs, and still
 * goes green over the failure it was there to stop.
 *
 * The edge that matters most is `deploy` → `guest-image`. Without it a red
 * image build cannot fail a deploy, and that is not hypothetical: over the 25
 * pushes before this change the publisher failed four times, and the Version
 * Packages push on 2026-08-31 shipped a real 665s rollout beside a red image
 * build. The deploy was green, and every sandbox spawn then 404'd on the pull,
 * because the image is fetched at SPAWN time and not at deploy time.
 *
 * Deploy runs on no pull request, so nothing else reads this wiring before
 * production does.
 *
 * It reads its subject as TEXT (`?raw`, eager) rather than importing it: this
 * package's tsconfig pulls in no node types, and a spec that imported the
 * script it guards would be asserting a module against itself.
 */

import { describe, expect, test } from "vitest";
import { sole, withoutYamlComments, workflowJobs } from "./_gate-support.ts";

const workflow = sole(
  import.meta.glob<string>("../../../.github/workflows/ship.yml", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
);

/**
 * `check.yml`, read for ONE assertion: that its Supabase CLI pin agrees with
 * the version `migrate` applies with. Two literals in two files is the shape
 * that drifts, and this one drifted to `latest`.
 */
const check = sole(
  import.meta.glob<string>("../../../.github/workflows/check.yml", {
    query: "?raw",
    import: "default",
    eager: true,
  }),
);

/**
 * The workflow source, read once.
 *
 * Every reader and nearly every test below used to open with its own
 * `const source = workflow ?? "";` — 21 sites in this file, which also forced
 * the two job readers to take a `source` parameter that only ever received
 * this one value. `file-length-gate.test.ts` and `package-layout-gate.test.ts`
 * already pay for and document the same fix. Readability stays asserted, in
 * its own case.
 */
const source: string = workflow ?? "";

/**
 * The jobs, read structurally — bounded by the next job KEY, not by the name of
 * whatever job follows, and THROWING on a job the file does not declare.
 *
 * Deliberately not a YAML parser — this package carries none, for the reason
 * `ci-gate-job.test.ts` gives. The slice-by-next-job-name and the fail-open
 * `[]` this replaced are argued at {@link workflowJobs}.
 */
const jobs = workflowJobs(source, "ship.yml");
const needsOf = (job: string): string[] => jobs.needs(job);

describe("the ordering is declared, not polled", () => {
  test("deploy waits on the guest image, the release and the migration", () => {
    expect(workflow).toBeTypeOf("string");
    const needs = needsOf("deploy");
    // guest-image is the edge whose absence let four green deploys ride over a
    // red image build; the other three are the stages a rollout stands on.
    expect(needs).toContain("guest-image");
    expect(needs).toContain("release");
    expect(needs).toContain("migrate");
    expect(needs).toContain("changed");
  });

  test("the guest image waits on the release that packs its SDK", () => {
    expect(needsOf("guest-image")).toContain("release");
    expect(needsOf("guest-image-arch")).toContain("release");
    // The stitch publishes nothing of its own: it needs both legs pushed.
    expect(needsOf("guest-image")).toContain("guest-image-arch");
  });

  test("each guest image platform builds on a native runner, never under QEMU", () => {
    // Emulated arm64 node died mid-`npm install` with SIGILL (exit 132).
    expect(source).not.toContain("setup-qemu-action");
    const legs = withoutYamlComments(jobs.body("guest-image-arch"));
    expect(legs).toMatch(/arch: amd64\n\s+runner: ubuntu-latest/);
    expect(legs).toMatch(/arch: arm64\n\s+runner: ubuntu-24\.04-arm/);
    expect(legs).toMatch(/--platform "linux\/\$ARCH"/);
  });

  test("deploy's condition never accepts a skipped or failed dependency", () => {
    // `always()` would re-open the hole this file exists to close: it makes a
    // job run despite a failed `needs:`, which is exactly how a deploy shipped
    // over a red image build before. A plain `if:` on an output is the whole
    // point — GitHub skips the job when any dependency fails.
    expect(workflow).not.toMatch(/always\(\)/);
  });

  test("the Version Packages PR blocks nothing", () => {
    // Opening a PR for humans and shipping the code have different failure
    // modes, and this step has wedged the whole line before (#1131: an empty
    // `changeset-release/main` and "No commits between main and
    // changeset-release/main"). Nothing may depend on it, so a broken PR step
    // costs a PR and not a release.
    // DERIVED over every job in the file. This stood as a hardcoded roster of
    // five names, over a `needsOf` that answered `[]` for a job it could not
    // find — so a renamed or newly-added job satisfied the `not.toContain` by
    // being invisible, and the one edge protecting the release line from the
    // #1131 wedge was asserted about by nothing.
    const names = jobs.names().filter((job) => job !== "version-pr");
    expect(names.length, "ship.yml parsed to no jobs").toBeGreaterThanOrEqual(5);
    for (const job of names) {
      expect.soft(needsOf(job), `${job} must not depend on version-pr`).not.toContain("version-pr");
    }
    // And the action must live there rather than in the shipping line.
    const action = source.slice(source.indexOf("changesets/action@"));
    expect(source.indexOf("version-pr:")).toBeLessThan(source.indexOf("changesets/action@"));
    expect(action.indexOf("release:")).toBeGreaterThan(0);
  });

  test("no deleted waiter is still invoked", () => {
    // The INVOCATION, not the name: this workflow's header explains at length
    // why both scripts were deleted, and a rule that could not tell a `run:`
    // from the prose about it would make the explanation unwriteable.
    expect(workflow).not.toMatch(/node scripts\/wait-for-/);
  });
});

/**
 * The `if:` one job declares, read the same way and for the same reason as
 * `needsOf` — the whole gate below is one such line.
 */
const ifOf = (job: string): string => jobs.field(job, "if") ?? "";

/**
 * The `changed` job's `diff` step, which is the whole decision.
 *
 * The STEP, not the job — the header comment above it argues at length about
 * the source-path arm and names the very globs the assertion below forbids,
 * which is the comment-versus-condition problem this file already works
 * around for the deleted waiters. Every caller therefore asserts something
 * PRESENT as well, since an empty slice satisfies a `not.toContain` for free.
 */
function diffStep(): string {
  const diff = source.slice(source.indexOf("      - id: diff"));
  return diff.slice(0, diff.indexOf('$GITHUB_OUTPUT"\n\n'));
}

describe("a merge to main ships nothing", () => {
  /**
   * The whole point of the gate. `changeset pack` was already a no-op on an
   * ordinary push — every version it would pack is on the registry — which is
   * what made the line LOOK release-gated when it was not: the guest image job
   * behind it ran on every merge with no `paths` filter and pushed a fresh
   * content-addressed tag to a public registry that no deploy would ever pin.
   *
   * Asserted on the `release` job because it is the one edge that puts every
   * publishing job behind the version bump: `guest-image` needs `release`, and
   * `deploy` needs both.
   */
  test("the npm release runs only when a version moved", () => {
    expect(needsOf("release")).toContain("changed");
    expect(ifOf("release")).toBe("needs.changed.outputs.release == 'true'");
  });

  /**
   * The output the line above reads. A gate whose producer stopped emitting it
   * is an empty string, which `== 'true'` answers false to — so the failure
   * mode of a half-edit here is a workflow that never ships anything again,
   * and the failure mode of deleting the consumer is one that ships on every
   * merge. Both are one line.
   */
  test("the gate is a version line, and it defaults to not shipping", () => {
    const step = diffStep();
    // A regex, not a `toContain`: a `${{ … }}` inside a plain string reads to
    // Biome as a template placeholder — the same reason the image spec below
    // asserts on the expression body.
    expect(source).toMatch(/\n {6}release: \$\{\{ steps\.diff\.outputs\.release \}\}\n/);
    expect(step).toContain("release=false");
    // The bump is read off the workspace manifests with a SHELL glob: a git
    // pathspec `*` crosses `/`, so it would also answer for the scaffold and
    // toolchain manifests, which a release does not bump.
    expect(step).toContain("for manifest in packages/*/package.json; do");
  });

  /**
   * `supabase db push` applies whatever is PENDING, so the release is where a
   * migration merged earlier — without a version bump of its own — is applied,
   * ahead of the code that assumes it. Before the gate this job armed `migrate`
   * off a `HEAD^..HEAD` diff over `supabase/migrations/**`, which at a release
   * commit finds nothing: the migration is in an earlier commit. Counted like
   * the deploy pairing below, because the failure is an ABSENT line.
   */
  test("the branch that arms a release also arms the migration", () => {
    const step = diffStep();
    // The BRANCH, not a count over the whole step: the deploy branch arms a
    // migration too, so a total satisfies itself and this mutation passes.
    const loop = step.slice(step.indexOf("for manifest in"), step.indexOf("\n          done"));
    expect(loop, "the version scan no longer slices out — the shape of this step moved").toContain(
      "release=true",
    );
    expect(
      loop,
      "a release arms no migration, so it can deploy over a schema nothing applied",
    ).toContain("migrate=true");
  });

  /**
   * The escape hatch, and the rollback path with it: a dispatch names a ref to
   * ship and no version line has to have moved for it. A gate that forgot this
   * branch would leave `release` empty on a dispatch and skip the whole line,
   * which is a rollback that silently does nothing.
   */
  test("a dispatch ships without a version bump", () => {
    const step = diffStep();
    const dispatch = step.slice(0, step.indexOf("\n          fi"));
    expect(dispatch).toContain('github.event_name }}" = "workflow_dispatch"');
    expect(dispatch).toContain('echo "release=true"');
  });
});

describe("what arms a deploy", () => {
  /**
   * A version bump is what ships the platform, and BOTH server packages count.
   * There is one Modal app serving both surfaces from the aai-studio-server
   * entry, so gating on `aai-server` alone strands every studio-only release.
   */
  test("a version bump to either server package arms the deploy", () => {
    const step = diffStep();
    expect(step).toContain("deploy=false");
    expect(step).toContain("bumped aai-server");
    expect(step).toContain("bumped aai-studio-server");
  });

  /**
   * #1343 armed the deploy off a source diff over `packages/aai-server/src/**` and
   * `packages/aai-studio-server/src/**`, and it is reverted: it made a production
   * rollout the consequence of a MERGE rather than of a RELEASE, so every
   * server PR deployed on its own, several times a day, with no release to
   * name. The remedy is a changeset naming a server package — which is the
   * model `guard-invariants` rule 20's `SHIPS_VIA` table is already built on,
   * and why an `aai-studio-client` or `aai-guest` change must name a carrier.
   *
   * Asserted because the symptom it was written for is real and documented, so
   * the arm is the first thing a reader of that history re-adds.
   */
  test("a server SOURCE change alone does not arm the deploy", () => {
    const step = diffStep();
    expect(step, "the diff step no longer slices out — the shape of this job moved").toContain(
      "deploy=false",
    );
    for (const glob of ["packages/aai-server/src/**", "packages/aai-studio-server/src/**"]) {
      expect
        .soft(step, `${glob} arms a deploy, so every server merge ships instead of every release`)
        .not.toContain(glob);
    }
  });

  /**
   * `deploy` declares `needs: [changed, migrate, …]` with no `always()`, so a
   * SKIPPED migrate skips the deploy however `outputs.deploy` reads. Every
   * branch that sets `deploy=true` therefore has to set `migrate=true` too, or
   * it is a silent no-op. Asserted by counting, because the failure is an
   * ABSENT line rather than a wrong one.
   */
  test("every branch that arms a deploy also arms the migration", () => {
    const step = diffStep();
    const arms = step.match(/^ *deploy=true$/gm) ?? [];
    const migrates = step.match(/^ *migrate=true$/gm) ?? [];
    expect(arms.length, "no branch arms a deploy — the scan has stopped matching").toBeGreaterThan(
      0,
    );
    expect(
      migrates.length,
      "a branch arms deploy without migrate, which `needs: migrate` turns into a no-op",
    ).toBeGreaterThanOrEqual(arms.length);
  });
});

describe("the packed release reaches the image", () => {
  test("pack, publish and the image build all name the same directory", () => {
    // One directory, three consumers: `changeset pack` writes it, `changeset
    // publish` uploads from it, and the image installs from it. Two of the
    // three agreeing is a release whose image holds different bytes than npm.
    expect(source).toContain("changeset pack --out-dir .changeset-pack");
    expect(source).toContain("changeset publish --from-pack-dir .changeset-pack");
    expect(source).toContain("--sdk-pack-dir .changeset-pack");
  });

  test("the pack directory is uploaded despite being hidden", () => {
    // The directory those three consumers agree on is DOT-PREFIXED, and since
    // upload-artifact v4.4 that makes it hidden and excluded by default. The
    // hand-off then fails in the one way this file exists to catch: the pack
    // step prints its four tarballs, the upload one line later reports "No
    // files were found", and `if-no-files-found: error` takes the publish, the
    // tags, the image and the deploy down with it (run 33410419652). Asserted
    // against the upload step rather than the file, so a second artifact
    // elsewhere cannot satisfy it.
    const upload = source.slice(source.indexOf("name: Upload the packed release"));
    const step = upload.slice(0, upload.indexOf("      - name:"));
    expect(step).toContain("path: .changeset-pack");
    expect(step).toContain("include-hidden-files: true");
  });

  test("pack and publish sit outside the changesets action", () => {
    // `changesets/action` only invokes its own `publish:` when there are NO
    // pending changesets, so a version bump landing while changesets are queued
    // is never published — the 6.1.0 failure. The action must therefore carry
    // `version:` and nothing else.
    const action = source.slice(source.indexOf("changesets/action@"));
    const step = action.slice(0, action.indexOf("      - run:"));
    expect(step).toContain("version: pnpm run version");
    expect(step).not.toContain("publish:");
  });

  test("the release tags are pushed, not merely created", () => {
    // `changeset publish` calls `git tag` and stops there — pushing them was the
    // changesets action's job, and the action no longer runs the publish. Drop
    // this step and the versions still reach npm while every release tag names
    // no commit, which nothing notices until somebody goes looking for one.
    //
    // The RUN LINE, not the string anywhere in the file: the workflow's header
    // now quotes `git push --tags` while explaining that it printed
    // `Everything up-to-date` over nine releases' worth of tags that were never
    // created, so a `toContain` over the whole source is satisfied by the prose
    // about the step and would survive its deletion.
    expect(source).toMatch(/^\s*run: git push --tags$/m);
  });

  test("the image build is told whether a release was packed", () => {
    // Passing `--sdk-pack-dir` unconditionally would fail every ordinary push,
    // because `stageSdkPackDir` refuses an absent or stale directory by design.
    // The expression body only: an assertion carrying the whole `${{ … }}`
    // wrapper reads to Biome as a template placeholder, and the wrapper is not
    // the part that can be wrong.
    expect(source).toContain("packed: ");
    expect(source).toContain("steps.pack.outputs.packed");
    expect(source).toContain("needs.release.outputs.packed == 'true'");
  });
});

/**
 * The `release` job's steps, with every COMMENT LINE dropped.
 *
 * This file's header explains why it reads raw text rather than parsing YAML,
 * and the release job is where that choice costs something: its steps are argued
 * at length in prose that NAMES what it forbids — the deleted `NODE_AUTH_TOKEN`
 * fallback, the `git push --tags` that reported success over nothing, the
 * annotated tag git will not write without an identity. An assertion that could
 * not tell a `run:` from the paragraph about it would make the explanation
 * unwriteable, which is the same trade `diffStep` above already makes for the
 * `changed` job — so every caller here asserts something PRESENT too, since an
 * empty slice satisfies a `not.toContain` for free.
 */
function releaseSteps(): string {
  // Bounded by the next job KEY, not by `indexOf("\n  guest-image:")` — a job
  // inserted between the two silently widened this slice to cover it, and a
  // renamed `guest-image` made `indexOf` answer -1, so `slice(start, -1)` ran to
  // the end of the file. See {@link workflowJobs}.
  return withoutYamlComments(jobs.body("release"));
}

/** One named step of that job, up to the next one. */
function releaseStep(name: string): string {
  const steps = releaseSteps();
  const start = steps.indexOf(`- name: ${name}`);
  if (start === -1) return "";
  const rest = steps.slice(start + name.length);
  const end = rest.indexOf("      - name:");
  return end === -1 ? rest : rest.slice(0, end);
}

describe("a released version names its commit", () => {
  /**
   * The tags were silently broken for nine releases — npm reached
   * `@alexkroman1/aai@13.0.0` while the highest tag in the repo stayed at
   * `5.14.0`, so 9.0.1 through 13.0.0 name no commit.
   *
   * The cause is one absent line. `@changesets/git`'s `tag()` runs
   * `git tag <name> -m <name>`, and `-m` makes it an ANNOTATED tag — the one
   * kind git refuses to write without a committer identity (`fatal: unable to
   * auto-detect email address (got 'root@vm.(none)')`, exit 128). Nothing
   * reports it: `createGitTags` discards the boolean `git.tag()` returns and
   * writes "Created git tags" to its reporter regardless. The identity used to
   * come from `changesets/action`, which stopped being the thing that publishes
   * here — on exactly the date tagging stopped.
   *
   * Asserted BEFORE the publish, because the publish is what tags: `changeset
   * publish` creates them as a side effect, so an identity configured after it
   * is an identity configured too late.
   */
  test("the release job configures a git identity before it publishes", () => {
    const steps = releaseSteps();
    expect(steps, "the release job no longer slices out — its shape moved").toContain(
      "changeset publish",
    );
    expect(
      steps,
      "the release tags are annotated, so `git tag` fails without an identity — and " +
        "reports success anyway",
    ).toContain('git config user.name "github-actions[bot]"');
    expect(steps).toContain("git config user.email");
    expect(steps.indexOf("git config user.email")).toBeLessThan(steps.indexOf("changeset publish"));
  });

  /**
   * Tagging is a step rather than a by-product of a command named "publish",
   * and `changeset git-tag` is idempotent about it: `splitByTagStatus` consults
   * the local tags and `git.remoteTagExists` before writing, so an existing tag
   * is skipped rather than moved. It also tags every non-private workspace
   * package at its manifest version rather than only what this run packed,
   * which is what lets a release backfill a version that reached npm on a run
   * that failed to tag it — the nine-release hole above.
   */
  test("the tags are created by a step of their own", () => {
    const steps = releaseSteps();
    expect(steps).toMatch(/^\s*run: pnpm exec changeset git-tag$/m);
    // After the publish (a tag for a version that failed to upload names a
    // release that does not exist) and before the push.
    expect(steps.indexOf("changeset git-tag")).toBeGreaterThan(steps.indexOf("changeset publish"));
    expect(steps.indexOf("changeset git-tag")).toBeLessThan(steps.indexOf("git push --tags"));
  });

  /**
   * `git push` runs the lefthook pre-push hook, and in this job that was the
   * ENTIRE `pnpm check` (it is `check:local` now). Measured on run
   * 33772177324: the tag-push step ran `changeset-status`, `✔️ check (683.15 seconds)` — build, api-report,
   * docs:md, typedoc and the e2e suite — `no-conflicts-with-main`,
   * `no-push-main` and `up-to-date-with-main`, then printed `Everything
   * up-to-date`. 11m26s to push nothing, on the critical path: `guest-image`
   * started 8 seconds after this job finished and `deploy` waits on that.
   *
   * `version-pr` has set `LEFTHOOK: "0"` for this reason all along, and its
   * comment carries the argument — the merge commit was already gated by the
   * Check workflow.
   */
  test("the tag push does not re-run the pre-push gate", () => {
    const push = releaseStep("Push the release tags");
    expect(push, "the tag-push step no longer slices out").toContain("git push --tags");
    expect(
      push,
      "the pre-push hook runs the whole `pnpm check` here — 683 seconds, on the " +
        "critical path, to push four tags",
    ).toContain('LEFTHOOK: "0"');
  });

  /**
   * The push is verified rather than trusted, and that is the whole reason the
   * missing identity survived nine releases: `git push --tags` printed
   * `Everything up-to-date` over tags that had never been created, and nothing
   * else in the run had an opinion about whether they existed. Reading them
   * back off the REMOTE is the only question worth asking — AGENTS.md's own
   * standing rule, never report success over a comparison you could not make.
   */
  test("the tag push is read back off the remote", () => {
    const verify = releaseStep("Verify the release tags reached the remote");
    expect(verify, "nothing verifies the tag push, which reports success either way").toContain(
      "git ls-remote --tags origin",
    );
    // A report is not a gate: a missing tag has to fail the job.
    expect(verify).toContain("exit 1");
    const steps = releaseSteps();
    expect(steps.indexOf("Verify the release tags")).toBeGreaterThan(
      steps.indexOf("run: git push --tags"),
    );
  });
});

describe("a rollback can name its commit", () => {
  test("every checkout honours the ref input", () => {
    const checkouts = source.match(/uses: actions\/checkout@/g) ?? [];
    const refs = source.match(/ref: \$\{\{ inputs\.ref \|\| github\.sha \}\}/g) ?? [];
    // A checkout that ignored the input would ship main's head under a rollback
    // dispatch — the one outcome a rollback must never produce. There are as
    // many honouring checkouts as there are checkouts.
    expect(checkouts.length).toBeGreaterThan(0);
    expect(refs).toHaveLength(checkouts.length);
  });

  /**
   * The fallback is `github.sha` and never `github.ref`, which is a MUTABLE
   * branch pointer on a push. This assertion used to pin the `github.ref` form
   * — it was written to check that a checkout honours the rollback input and
   * was indifferent to what the other half of the `||` named, so it locked in
   * the bug and would have rejected the fix.
   *
   * The failure needs a second push mid-release to appear at all, so no run of
   * this workflow reproduces it on demand: run 33660483457 checked out four
   * different commits across six jobs, published a guest image built from one
   * tree, deployed a server built from another, and took every sandbox spawn
   * down for ~50 minutes on a content-addressed tag nothing had built. The
   * workflow's own header carries the full account.
   */
  /**
   * A dispatch ships a ref; it must not RE-PLAN the next release.
   *
   * `version-pr` carried no `if:` at all, so it ran on every push AND every
   * dispatch — and a dispatch is the rollback path, whose `inputs.ref` may name
   * an old commit. `changeset version` against that older tree then force-pushes
   * `changeset-release/main` from it, so rolling production back would also
   * replace the Version Packages PR that is currently open with whatever the
   * changesets in the rolled-back tree happened to say. The two acts are
   * unrelated and the job is behind nothing, so the event has to be named
   * directly.
   */
  test("a dispatch does not re-plan the next release", () => {
    expect(
      ifOf("version-pr"),
      "a rollback dispatch recomputes and force-pushes changeset-release/main from " +
        "the ref it is rolling back to",
    ).toBe("github.event_name == 'push'");
    // And the shipping line still runs on a dispatch, or this spec could pass
    // by the whole workflow quietly becoming push-only — which would make the
    // rollback path a no-op instead.
    expect(ifOf("release")).toBe("needs.changed.outputs.release == 'true'");
    expect(diffStep()).toContain('github.event_name }}" = "workflow_dispatch"');
  });

  test("no checkout resolves a mutable branch ref", () => {
    // Anchored on `ref:` — `github.ref` is legitimate in the concurrency GROUP,
    // where one group per branch is exactly what is wanted, and asserting on the
    // bare expression would forbid that too.
    expect(source).not.toMatch(/\n\s*ref: .*github\.ref/);
    // And the concurrency group still uses it, so this spec cannot pass by the
    // expression disappearing from the file altogether.
    expect(source).toMatch(/group: ship-\$\{\{ github\.ref \}\}/);
  });
});

describe("the rollout is observed, not only predicted", () => {
  /**
   * `needs: guest-image` proves the PUBLISHER went green; it cannot prove the
   * registry serves what it pushed. Modal pulls a guest image at SPAWN time, so
   * an unpullable one is otherwise discovered by the smoke step — which runs
   * after the rollout has already replaced production.
   *
   * Two properties, and both are load-bearing. It reads the publisher's own job
   * OUTPUT rather than recomputing the tag, because two producers computing one
   * content hash from two trees is the incident this file's rollback specs now
   * describe. And it runs BEFORE `modal deploy`, since a check that runs after
   * the traffic moved is a report and not a gate.
   */
  test("deploy preflights the guest image before it moves any traffic", () => {
    expect(source).toContain("name: Preflight the guest image");
    expect(source).toMatch(/GUEST_IMAGE_REF: \$\{\{ needs\.guest-image\.outputs\.ref \}\}/);
    // The publisher has to expose it, or the expression above is an empty
    // string and the preflight checks nothing.
    expect(source).toMatch(/ref: \$\{\{ steps\.push\.outputs\.ref \}\}/);
    expect(source.indexOf("name: Preflight the guest image")).toBeLessThan(
      source.indexOf("name: Deploy platform"),
    );
  });

  test("deploy verifies the rollout and then spawns a real sandbox", () => {
    expect(source).toContain("verify_modal_deploy.py");
    expect(source).toContain("scripts/smoke-spawn.mjs");
    // Ordered: the spawn is meaningless against a rollout that never started,
    // and its failure message assumes a serving platform.
    expect(source.indexOf("verify_modal_deploy.py")).toBeLessThan(
      source.indexOf("scripts/smoke-spawn.mjs"),
    );
  });

  /**
   * The harness drives an agent through the runtime its BUNDLE ships, so the
   * smoke worker must be a real `aai build` output — a hand-written stub cannot
   * carry that surface and failed every spawn once the harness required it.
   * The deploy job has no `pnpm install`, so the image job (which holds the
   * built CLI) builds it and hands it over.
   */
  test("the smoke worker is a real build, handed from the image job to the spawn", () => {
    const imageJob = withoutYamlComments(jobs.body("guest-image-arch"));
    expect(imageJob).toContain("name: Build the smoke worker");
    expect(imageJob).toMatch(/aai-cli\/bin\.mjs build/);
    expect(imageJob).toMatch(/name: smoke-worker\n/);
    const deployJob = withoutYamlComments(jobs.body("deploy"));
    expect(deployJob).toMatch(/name: smoke-worker\n/);
    expect(deployJob).toMatch(/smoke-spawn\.mjs --worker /);
    expect(deployJob.indexOf("name: Download the smoke worker")).toBeLessThan(
      deployJob.indexOf("name: Smoke-spawn a sandbox"),
    );
  });
});

describe("the migration step enforces its own rules", () => {
  /**
   * The job's own comment forbids the transaction pooler, and for a long time
   * that comment was the only thing enforcing it. `assertSessionModeUrl`
   * refuses one in the SERVER, on the same secret, by the same rule — so the
   * platform was protected and the one place that runs DDL was not.
   *
   * Transaction pooling cannot hold the locks a migration takes, and the
   * failure it produces names neither pooling nor the URL, which is what makes
   * a prose rule insufficient here.
   */
  test("a transaction-pooler URL is rejected before anything is applied", () => {
    const step = source.slice(source.indexOf("name: Apply Supabase migrations"));
    const body = step.slice(0, step.indexOf("\n  # ─"));
    expect(body, "the migrate step no longer slices out").toContain("supabase db push");
    // Both forms `assertSessionModeUrl` refuses, spelled the same way.
    expect(body).toContain(":6543");
    expect(body).toContain("pgbouncer=true");
    expect(body).toContain("exit 1");
    // Before the push, or it is a post-mortem rather than a guard.
    expect(body.indexOf(":6543")).toBeLessThan(body.indexOf("supabase db push --db-url"));
  });

  test("the pending set is listed before it is applied", () => {
    // `db push` reports an inversion as "Remote migration versions not found in
    // local migrations directory", which reads as a missing FILE. Printing both
    // histories first is what makes the log say which it is, mid-release, on a
    // database nobody can reach from here.
    expect(source).toContain("supabase migration list --db-url");
    expect(source.indexOf("supabase migration list --db-url")).toBeLessThan(
      source.indexOf("supabase db push --db-url"),
    );
  });

  /**
   * The pin's own argument — "the CLI decides how migrations are applied and
   * what counts as pending" — applies at least as strongly to the arm whose job
   * is to PROVE the migrations work. `check.yml`'s platform-stack job took
   * `latest`, which is the green-in-CI / red-at-release asymmetry running the
   * wrong way: CI validated with one CLI and production applied with another.
   */
  test("both workflows install the same Supabase CLI version", () => {
    const ship = source;
    expect(check, "check.yml not found").toBeTypeOf("string");
    const versionsIn = (source: string) =>
      [
        ...source.matchAll(
          /supabase\/setup-cli@[0-9a-f]{40}[^\n]*\n\s*with:\n(?:[^\n]*\n)*?\s*version: (\S+)/g,
        ),
      ].map((match) => match[1]);
    const shipVersions = versionsIn(ship);
    const checkVersions = versionsIn(check ?? "");
    expect(shipVersions, "ship.yml declares no setup-cli version").not.toHaveLength(0);
    expect(checkVersions, "check.yml declares no setup-cli version").not.toHaveLength(0);
    for (const version of [...shipVersions, ...checkVersions]) {
      expect.soft(version, "the Supabase CLI must be pinned, never `latest`").not.toBe("latest");
      expect.soft(version).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(new Set([...shipVersions, ...checkVersions]).size).toBe(1);
  });
});

describe("the deploy names the commit it shipped", () => {
  /**
   * Without `--tag`, Modal's own deployment history is a list of version
   * numbers with no provenance — so "which commit is production running", the
   * question this workflow's header is a long account of, is answerable from
   * GitHub and not from Modal. It is also what lets `modal app rollback` be
   * aimed at a version somebody can identify (see MODAL-CLAUDE.md, "Rolling
   * back").
   */
  test("modal deploy is tagged with the resolved ref", () => {
    expect(source).toMatch(/modal deploy --tag "\$DEPLOY_TAG"/);
    // The SAME expression every checkout in this file resolves, so the tag
    // names the tree that was built rather than a branch pointer — the
    // distinction run 33660483457 in the header is about.
    expect(source).toMatch(/DEPLOY_TAG: \$\{\{ inputs\.ref \|\| github\.sha \}\}/);
  });
});

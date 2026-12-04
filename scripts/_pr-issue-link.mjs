// Copyright 2026 the AAI authors. MIT license.
/**
 * Does a pull request say which issue it fixes? (#2015)
 *
 * PRs that implemented an open issue without naming it left the issue looking
 * unclaimed, so another session picked it up and did the work twice. The
 * `pr-workflow` skill's step 0 finds a claim by searching open PR BODIES, so a
 * body that names nothing defeats it. This is the rule `pr-issue-link.yml`
 * holds every PR to: the body names an issue with `Fixes`/`Closes`/`Resolves`
 * or `Refs` (a partial fix), or says `No issue` outright.
 *
 * HTML comments are dropped first: the PR template's own `<!-- … Fixes #123 -->`
 * hint would otherwise satisfy it on every PR.
 *
 * Imports nothing, so `aai-gates` imports it as a real value
 * (`pr-issue-link.test.ts`).
 */

/** An issue reference: `#12`, `owner/repo#12`, or an issue URL. */
const ISSUE = String.raw`(?:#\d+|[\w.-]+/[\w.-]+#\d+|https://github\.com/[\w.-]+/[\w.-]+/issues/\d+)`;

const LINK = new RegExp(
  String.raw`\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?|refs?)\b:?\s+${ISSUE}`,
  "i",
);
const NO_ISSUE = /\bno issue\b/i;

/**
 * Whether `body` links an issue or explicitly declines to.
 *
 * @param {string | null | undefined} body
 * @returns {boolean}
 */
export function linksIssue(body) {
  const text = (body ?? "").replace(/<!--[\s\S]*?-->/g, "");
  return LINK.test(text) || NO_ISSUE.test(text);
}

/**
 * Branches exempt from the rule: the release bot's Version Packages PR, which
 * no issue asks for.
 *
 * @param {string | null | undefined} headRef
 * @returns {boolean}
 */
export function exemptBranch(headRef) {
  return (headRef ?? "").startsWith("changeset-release/");
}

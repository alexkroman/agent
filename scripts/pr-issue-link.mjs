#!/usr/bin/env node
// Copyright 2026 the AAI authors. MIT license.
/**
 * `pr-issue-link.yml`'s check: fail a PR whose body names no issue and does not
 * say `No issue` (#2015). Reads `PR_BODY` and `PR_HEAD_REF` from the
 * environment (never interpolated into the workflow's shell). The rule is
 * `_pr-issue-link.mjs`'s.
 */

import process from "node:process";

import { exemptBranch, linksIssue } from "./_pr-issue-link.mjs";

if (exemptBranch(process.env.PR_HEAD_REF) || linksIssue(process.env.PR_BODY)) {
  console.log("pr-issue-link: the PR body names its issue (or says No issue).");
  process.exit(0);
}
console.error("pr-issue-link: the PR body names no issue.");
console.error(
  "  Add `Fixes #N` / `Closes #N`, `Refs #N` for a partial fix, or a line saying `No issue`.",
);
console.error(
  "  An unlinked PR leaves its issue looking unclaimed, so another session fixes it twice.",
);
process.exit(1);

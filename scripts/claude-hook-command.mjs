#!/usr/bin/env node
// Copyright 2026 the AAI authors. MIT license.
/**
 * For the Claude Code hooks: read a hook's JSON payload on stdin and print what
 * its Bash command does, as space-separated words — `commit`, `push`, `pr`,
 * plus `passed` when the tree as it is now already passed `pnpm check:local`
 * (#2023). Prints nothing for a command that does none of those, or a payload
 * that is not a Bash call.
 *
 *   kinds=$(node scripts/claude-hook-command.mjs < payload.json)
 *
 * The matching is `_hook-command.mjs` (pure, specced in `aai-gates`); the pass
 * check is `_check-pass-state.mjs`, the same reader `check.mjs` uses.
 */

import process from "node:process";

import { maySkipCheck } from "./_check-pass.mjs";
import { currentPassKey, readPassStamp } from "./_check-pass-state.mjs";
import { repoRoot } from "./_fs.mjs";
import { classifyCommand } from "./_hook-command.mjs";

let raw = "";
for await (const chunk of process.stdin) raw += chunk;

let command = "";
try {
  const value = JSON.parse(raw)?.tool_input?.command;
  if (typeof value === "string") command = value;
} catch {
  // Not JSON: nothing to classify.
}

const { commit, push, createsPr } = classifyCommand(command);
const kinds = [];
if (commit) kinds.push("commit");
if (push) kinds.push("push");
if (createsPr) kinds.push("pr");
if (commit || push) {
  const root = repoRoot(import.meta.url);
  const key = currentPassKey(root);
  if (maySkipCheck({ key, recorded: readPassStamp(root), force: false })) kinds.push("passed");
}
process.stdout.write(kinds.join(" "));

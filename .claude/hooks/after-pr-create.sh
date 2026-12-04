#!/bin/bash
# PostToolUse (Bash): after a `gh api` call that CREATES a pull request (a write to
# repos/<owner>/<repo>/pulls, the way cloud sessions open one), remind Claude to watch
# it. The MCP tool's own PostToolUse matcher covers sessions that have that tool.
# The command is classified in node (scripts/claude-hook-command.mjs), so an `echo`
# of such a call, or a payload that merely contains one, does not fire it (#2017).

hooks_dir="$(dirname "$0")"
kinds=$(node "$hooks_dir/../../scripts/claude-hook-command.mjs")
case " $kinds " in
  *" pr "*) "$hooks_dir/pr-reminder.sh" ;;
esac
exit 0

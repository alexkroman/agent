#!/bin/bash
# PostToolUse (Bash): after a `gh api` call that CREATES a pull request (a write to
# repos/<owner>/<repo>/pulls, the way cloud sessions open one), remind Claude to watch
# it. The MCP tool's own PostToolUse matcher covers sessions that have that tool.
# shellcheck source=.claude/hooks/_tool-input.sh
source "$(dirname "$0")/_tool-input.sh"

command=$(tool_input_field command)
echo "$command" | grep -qE 'gh[[:space:]]+api' || exit 0
echo "$command" | grep -qE "repos/[^/[:space:]]+/[^/[:space:]]+/pulls([\"'[:space:]?]|$)" || exit 0
echo "$command" | grep -qE '(^|[[:space:]])(-f|-F|--field|--raw-field|--input|-XPOST|-X[[:space:]]+POST|--method[[:space:]]+POST)([[:space:]=]|$)' || exit 0

"$(dirname "$0")/pr-reminder.sh"

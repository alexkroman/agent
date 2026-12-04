#!/bin/bash
# PreToolUse (Edit|Write): refuse a direct edit of pnpm-lock.yaml. Exit 2 blocks the
# call and feeds stderr back to Claude. AGENTS.md: "never edit pnpm-lock.yaml directly".
# shellcheck source=.claude/hooks/_tool-input.sh
source "$(dirname "$0")/_tool-input.sh"

file_path=$(tool_input_field file_path)
if [ "$(basename -- "${file_path:-none}")" = "pnpm-lock.yaml" ]; then
  echo "BLOCKED: Do not edit pnpm-lock.yaml directly. Run pnpm install instead." >&2
  exit 2
fi
exit 0

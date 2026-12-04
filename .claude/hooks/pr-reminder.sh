#!/bin/bash
# PostToolUse: the reminder to watch a newly opened PR. Shared by the MCP
# create_pull_request matcher and after-pr-create.sh's `gh api` detection.
# shellcheck source=.claude/hooks/_tool-input.sh
source "$(dirname "$0")/_tool-input.sh"

add_context "IMPORTANT: Subscribe to this PR using subscribe_pr_activity and monitor for CI failures and review comments. If CI fails, investigate the failure, fix the code, commit, and push. Continue monitoring until CI passes." PostToolUse

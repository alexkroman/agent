#!/bin/bash
# PreToolUse (Bash): before a `git commit` or `git push`, remind Claude to run
# pnpm check:local, and warn when a commit touches packages/ with no changeset staged.
# The git call is matched ANYWHERE in the command (`cd … && git commit` is the usual
# shape), not only at its start.
# shellcheck source=.claude/hooks/_tool-input.sh
source "$(dirname "$0")/_tool-input.sh"

command=$(tool_input_field command)
git_call='(^|[;&|(]|[[:space:]])git[[:space:]]+'
echo "$command" | grep -qE "${git_call}(push|commit)([[:space:]]|$)" || exit 0

message="IMPORTANT: Before committing or pushing, run pnpm check:local (typecheck + lint + syncpack + tests). It catches version drift in template package.json, lint issues in non-staged files, and test assertion mismatches, the top causes of fix-up commits. If you have not run it yet, abort this action and run pnpm check:local first."

if echo "$command" | grep -qE "${git_call}commit([[:space:]]|$)"; then
  staged=$(git diff --cached --name-only 2>/dev/null)
  if echo "$staged" | grep -q '^packages/' && ! echo "$staged" | grep -q '^\.changeset/'; then
    message="$message WARNING: You are committing changes to packages/ but no changeset file is staged. Run pnpm changeset:create --pkg <package> --bump patch --summary <description>, or pnpm changeset add --empty if no release is needed."
  fi
fi

add_context "$message" PreToolUse

#!/bin/bash
# PreToolUse (Bash): before a `git commit` or `git push`, remind Claude to run
# pnpm check:local, and warn when a commit touches packages/ with no changeset staged.
#
# What the command RUNS is decided in node (scripts/claude-hook-command.mjs): a
# command that only MENTIONS `git commit` inside a quoted string does not fire this
# (#2017). The reminder is skipped when the tree being committed or pushed already
# passed pnpm check:local — the same stamp the pre-push job reads (#2023) — because a
# reminder that fires whether or not it applies teaches the reader to ignore it.

hooks_dir="$(dirname "$0")"
kinds=$(node "$hooks_dir/../../scripts/claude-hook-command.mjs")
case " $kinds " in
  *" commit "* | *" push "*) ;;
  *) exit 0 ;;
esac

# shellcheck source=.claude/hooks/_tool-input.sh
source "$hooks_dir/_tool-input.sh"

message=""
case " $kinds " in
  *" passed "*) ;;
  *)
    message="IMPORTANT: If you have changed anything since your last pnpm check:local (typecheck + lint + syncpack + tests), run it before committing or pushing: it catches version drift in template package.json, lint issues in non-staged files, and test assertion mismatches, the top causes of fix-up commits. It takes minutes, so run it in the background."
    ;;
esac

case " $kinds " in
  *" commit "*)
    staged=$(git diff --cached --name-only 2>/dev/null)
    if echo "$staged" | grep -q '^packages/' && ! echo "$staged" | grep -q '^\.changeset/'; then
      message="${message:+$message }WARNING: You are committing changes to packages/ but no changeset file is staged. Run pnpm changeset:create --pkg <package> --bump patch --summary <description>, or pnpm changeset add --empty if no release is needed."
    fi
    ;;
esac

[ -n "$message" ] || exit 0
add_context "$message" PreToolUse

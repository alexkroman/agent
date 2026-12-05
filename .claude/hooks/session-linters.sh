#!/bin/bash
# Install the pinned PATH linters (scripts/linter-pins.txt) in a cloud session,
# so `check:workflows`, `check:polyglot` and `check:shell` lint rather than
# print SKIPPED (#1934). CI installs the same list with pipx; the cloud image
# has no pipx, so this uses `uv tool install` (one isolated env per tool, like
# pipx) and falls back to `pip install --user`.
#
# Run by session-setup.sh. Locally, your own tools are used and nothing is
# installed. `scripts/check.mjs` sets AAI_REQUIRE_WORKFLOW_LINT/POLYGLOT in a
# cloud session, so a pin this failed to install fails check:local by name
# instead of passing as a skip.

set -uo pipefail

[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 1

pins="$(grep -v -e '^#' -e '^$' scripts/linter-pins.txt)"
failed=0
for pin in $pins; do
  if command -v uv >/dev/null 2>&1; then
    # --force: the image may already carry an unpinned copy (it ships ruff).
    uv tool install --force "$pin" >/dev/null 2>&1 && continue
  fi
  pip install --user --quiet "$pin" >/dev/null 2>&1 && continue
  echo "session-linters: could not install $pin" >&2
  failed=1
done
[ "$failed" -eq 0 ] && echo "session-linters: $(echo "$pins" | wc -l) pinned linters installed"
exit "$failed"

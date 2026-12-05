#!/bin/bash
# Install dependencies and build the workspace on the Node that
# session-start.sh provisioned. Usage: session-deps.sh install|build|lefthook
#
# session-start.sh puts its Node on PATH only through CLAUDE_ENV_FILE, which
# the session's later Bash tool calls read and other hook processes do NOT.
# session-setup.sh runs this after session-start.sh, in order (hooks of one
# event run in parallel, which raced the build against provisioning: #2026). Run bare, `pnpm install` and `turbo run build` resolve the image's
# Node 22, warn "Unsupported engine" once per package, and leave node_modules
# and every dist/ built on a Node the repo does not support (#1929). So this
# sources that file first, and in a cloud session REFUSES to run when the
# resulting `node -v` is not the major in .node-version — the warning must not
# come back quietly. Locally your own Node is used and nothing is checked.
#
# EVERY SessionStart hook that runs pnpm, npx, node or turbo goes through this
# script (`claude-hooks-gate.test.ts` fails on one that does not): the bug of a
# hook quietly running on the image's Node was filed five times (#2000).
#
# No `set -e`, for the reason in session-start.sh's header: the env file may
# have been written after sourcing nvm, and failures are checked explicitly.

set -uo pipefail

say() { echo "session-deps: $*"; }
warn() { echo "session-deps: $*" >&2; }

step="${1:-}"
case "$step" in
  install | build | lefthook) ;;
  *)
    warn "usage: $0 install|build|lefthook"
    exit 2
    ;;
esac

cd "${CLAUDE_PROJECT_DIR:-.}" || exit 1

remote=false
[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] && remote=true

# The build only matters in the cloud (dist/ for Vite worker builds); a local
# checkout builds on demand.
if [ "$step" = build ] && [ "$remote" != true ]; then
  exit 0
fi

if [ -n "${CLAUDE_ENV_FILE:-}" ] && [ -f "$CLAUDE_ENV_FILE" ]; then
  # shellcheck disable=SC1090
  . "$CLAUDE_ENV_FILE"
fi

if [ "$remote" = true ]; then
  want="$(tr -d '[:space:]' <.node-version 2>/dev/null || true)"
  have="$(node -v 2>/dev/null || echo none)"
  have_major="${have#v}"
  have_major="${have_major%%.*}"
  if [ -z "$want" ] || [ "$have_major" != "$want" ]; then
    warn "REFUSING to $step: node -v is $have, but .node-version pins ${want:-<unreadable>}."
    warn "  session-start.sh did not provision Node (see its output above), or"
    warn "  CLAUDE_ENV_FILE (${CLAUDE_ENV_FILE:-unset}) did not put it on PATH."
    warn "  Building on the wrong Node leaves node_modules and dist/ for a runtime"
    warn "  the repo does not support. Fix provisioning, then run: pnpm install"
    exit 1
  fi
fi

# lefthook: install the git hooks — but not in a linked worktree, which shares
# the main checkout's hooks directory.
if [ "$step" = lefthook ] \
  && [ "$(git rev-parse --git-dir 2>/dev/null)" != "$(git rev-parse --git-common-dir 2>/dev/null)" ]; then
  exit 0
fi

case "$step" in
  lefthook)
    npx lefthook install --force
    ;;
  install)
    pnpm install --frozen-lockfile 2>/dev/null || pnpm install
    ;;
  build)
    pnpm turbo run build --output-logs=errors-only
    ;;
esac
status=$?
if [ "$status" -ne 0 ]; then
  warn "$step failed on Node $(node -v) (exit $status)"
  exit "$status"
fi
say "$step done on Node $(node -v)"

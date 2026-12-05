#!/bin/bash
# The ONE SessionStart hook: provision Node, then install the git hooks,
# install dependencies and build, IN THAT ORDER.
#
# Claude Code runs an event's matching hooks IN PARALLEL ("When an event fires,
# its matching hooks run in parallel", hooks reference). These four steps used
# to be four sibling hooks, so `session-deps.sh build` raced Node provisioning
# and `pnpm install`: it either refused on the image's Node (the env file was
# not written yet) or ran before node_modules existed, and a non-zero exit from
# a SessionStart hook is shown to nobody. The session then started with no
# `packages/aai/dist` and said nothing (#2026). A cold build takes about 20 s,
# so it was never the timeout. `claude-hooks-gate.test.ts` fails on a second
# SessionStart hook.
#
# (Then the pinned linters, session-linters.sh.)
#
# Each step's outcome is written to node_modules/.cache/aai-session/<step>:
# `started` before it runs, then `ok` or `failed (exit N)`. A step this hook's
# timeout killed stays at `started`, which says what happened. The root vitest
# config names the build's outcome when the SDK's dist is missing; read the
# rest with `head node_modules/.cache/aai-session/*`.
#
# No `set -e`, for the reason in session-start.sh's header.

set -uo pipefail

cd "${CLAUDE_PROJECT_DIR:-.}" || exit 1
hooks="$(dirname "$0")"
status_dir="node_modules/.cache/aai-session"
mkdir -p "$status_dir"

# Runs one step, logging its output to <step>.log beside the status file. A
# failure prints the log's tail on STDOUT: with exit 0, plain stdout is the one
# channel a SessionStart hook has to the session itself, so the failure is in
# front of whoever starts work rather than in a file nobody opens.
run_step() {
  local name="$1"
  shift
  echo started >"$status_dir/$name"
  "$@" >"$status_dir/$name.log" 2>&1
  local code=$?
  if [ "$code" -eq 0 ]; then
    echo ok >"$status_dir/$name"
    # Provisioning's log is a few lines and can carry a stale-Node WARNING on
    # exit 0, which a sibling hook's stderr never showed anyone: print it all.
    if [ "$name" = provision ]; then cat "$status_dir/$name.log"; else tail -n 1 "$status_dir/$name.log"; fi
  else
    echo "failed (exit $code)" >"$status_dir/$name"
    echo "session-setup: $name FAILED (exit $code). Last lines of $status_dir/$name.log:"
    tail -n 20 "$status_dir/$name.log"
  fi
  return "$code"
}

run_step provision "$hooks/session-start.sh"
run_step lefthook "$hooks/session-deps.sh" lefthook
# A failed install leaves nothing to build with, so the build is skipped and
# its status says why rather than reporting a second, misleading failure.
if run_step install "$hooks/session-deps.sh" install; then
  run_step build "$hooks/session-deps.sh" build
else
  echo "skipped (install failed)" >"$status_dir/build"
fi
# The pinned PATH linters (#1934). Independent of the install: a failure here
# only means those gates fail by name in check:local.
run_step linters "$hooks/session-linters.sh"
# Exit 0: a SessionStart failure cannot stop the session, and the status files
# (not this exit code) are what a later reader can find.
exit 0

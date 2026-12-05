---
"@alexkroman1/aai-cli": patch
---

The last user-facing errors that surfaced as a hint-less `command_failed` now
carry a code: an unknown `aai build --target` and a bad `--workers`,
`--drain-timeout` or `--max-calls-per-worker` (or their env vars) fail `usage`
with a hint naming what is accepted; a `tools/` or `workflows/` file where the
directory belongs and a `system-prompt/` directory fail `invalid_agent`; a
client build with no output or an unwritable temporary `index.html` fail
`build_failed`. Errors from the published `/start`, `/worker-bundler` and
`/client-bundler` subpaths keep their guidance in the message, unchanged.

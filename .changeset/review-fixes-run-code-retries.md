---
"@alexkroman1/aai": patch
"@alexkroman1/aai-runtime": patch
---

Four fixes from a review of the changes since the last release:

- `run_code` now answers with an error when the code throws a value that cannot
  be turned into a string, such as `throw Object.create(null)`. Before, the Deno
  executor wrote no result and the guest's worker posted nothing, so the call
  failed differently on each backend. The answer is now `[object Object]` on
  every executor, and a parity row pins it.
- Session-start database reads retry only a dropped connection
  (`CONNECTION_CLOSED`, `ECONNRESET`), not a timeout (`CONNECT_TIMEOUT`,
  `ETIMEDOUT`). A timed-out attempt has already used a whole connect timeout, so
  retrying it could hold a bind for about 90 s after a start that had already
  failed.
- `fatalOnMissingEnv` also treats a `MissingEnvError` thrown by a second copy of
  the SDK as fatal, so the model no longer retries a tool on every step against
  a variable that is still unset.
- A workflow announcement that the caller talks over is logged at info as
  `Session announcement interrupted` instead of as a warning. Dropped and failed
  announcements still warn.

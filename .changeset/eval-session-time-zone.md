---
"@alexkroman1/aai-runtime": patch
---

Evals: `timeZone` on `EvalSessionOptions` and `EvalCaseOptions` (per case,
`null` clears), the IANA zone a client reports as `?tz=`. It is recorded with
the client id before the session is built, so `sessionContext` and the system
prompt already see it: an opening built from the caller's zone is now testable
without wrapping the hook and calling `setSessionTimeZone` from
`@alexkroman1/aai/host-internal`. A zone the socket would drop throws, as an
invalid `phone` or `location` does. (`location` already shipped in the previous
release.)

---
"@alexkroman1/aai-runtime": minor
"aai-templates": patch
---

A workflow eval now runs each `ctx.step` under the step's own retry policy, the
same decision the replay engine makes. A thrown error is retried up to
`maxAttempts`, a `FatalError` fails at once, and a `Retry-After` is waited out
under `maxWaits` without spending an attempt. `stepInfo()` reports the real
attempt, so a body is measured on its primary branch rather than always on its
last-attempt one.

`EvalWorkflowRun.steps` (type `EvalStepAttempts`) records each step's attempts
and the failures it retried. `EvalWorkflowsOptions.retries: false` runs every
step once, as before. `retryDelays` chooses whether a backoff is skipped
(`"record"`) or really waited out (`"wait"`); `describeWorkflowEval` waits in a
live run and skips in a scripted one.

The workflow templates' eval headers drop the "no per-step retry" caveat, and
`link-digest-workflow`'s eval no longer re-runs the whole workflow by hand on a
malformed model reply.

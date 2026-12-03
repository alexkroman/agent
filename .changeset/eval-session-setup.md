---
"@alexkroman1/aai-runtime": minor
"@alexkroman1/aai": minor
"@alexkroman1/aai-cli": minor
---

Evals: set up what a case's session connects to, and leave no run behind.

- `describeEval` and `openEvalSession` take a client `location` (per case too,
  `null` to clear), recorded where the socket's `?location=` is, so "near me"
  cases no longer reach for `setSessionLocation` on `host-internal`.
- A case's `beforeSession` runs before the session opens, for the rows
  `sessionContext` reads at connect.
- `describeEval({ settleRuns: true })` waits for every workflow run (the ones
  `onSessionEnd` starts included) when a case ends, pass or fail.
- `aai eval` names the keys it loaded from `.env`, and `describeEval` hands the
  agent that env when the suite passes none — the env `aai dev` would build.
- `installStubClientTranscript` (`@alexkroman1/aai/testing/vitest`, and the
  runtime's `/testing/vitest`) installs `stubClientTranscript` for one test.

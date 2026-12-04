---
"@alexkroman1/aai-runtime": minor
---

Eval and testing helpers:

- `evalAgentEnv()` (on `/eval`, `/eval/vitest` and `/testing/vitest`) returns
  the agent env `aai eval` declared for the run, or `undefined` outside it.
  `openEvalSession`, `openEvalTextAgent`, `evalSimulation`, `openEvalWorkflows`
  and `describeWorkflowEval` now default `env` to it, as `describeEval` already
  did.
- `describeEval({ settleRuns: { timeoutMs } })` bounds the settle. A run still
  in flight past the deadline fails the case with each stuck run's workflow name
  and run id, instead of hanging until the test timeout. Each run's own
  `workflowOptions.timeoutMs` still applies.
- `EvalCaseOptions<State = unknown>` is generic over the suite's network state,
  and a networked suite's `test` takes `EvalCaseOptions<State>`. A wrapper
  around a suite's `test` can now name its options without a cast.

---
"@alexkroman1/aai-runtime": minor
"@alexkroman1/aai": minor
---

Eval and testing helpers:

- `evalAgentEnv()` (on `/eval`, `/eval/vitest` and `/testing/vitest`) returns
  the agent env `aai eval` declared for the run, or `undefined` outside it.
  `openEvalSession`, `openEvalTextAgent` and `evalSimulation` now default `env`
  to it, as `describeEval` already did.
- `describeEval({ settleRuns: { timeoutMs } })` bounds the settle. A run still
  in flight past the deadline fails the case with each stuck run's workflow name
  and run id, instead of hanging until the test timeout.
- `EvalCaseOptions<State = unknown>` is generic over the suite's network state,
  and a networked suite's `test` takes `EvalCaseOptions<State>`. A wrapper
  around a suite's `test` can now name its options without a cast.
- `installStubStepMcp(tools?)` on `@alexkroman1/aai/testing/vitest` (and
  `@alexkroman1/aai-runtime/testing/vitest`) is `stubStepMcp` that restores
  itself when the test finishes. The `StubStepMcp` handle type is now named.

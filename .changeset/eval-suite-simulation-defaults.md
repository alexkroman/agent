---
"@alexkroman1/aai-runtime": minor
---

Eval simulation defaults and a judge output budget:

- The judge now sends an output-token budget on every request, so a long verdict
  is no longer cut off mid-JSON. It defaults to 8000;
  `judgeCall(input, { maxOutputTokens })` changes it.
- `describeEval` and `describeTextEval` take
  `simulation: { callerLlm, judgeLlm, judgeMaxOutputTokens }`. Every
  `evalSimulation` built inside one of their cases starts from these.
- `evalSimulation`'s `agent` is optional inside a running case:
  `evalSimulation({ mode, target: session })` takes the agent and the suite's
  `env`, `llm` and `providerEnv` from the suite. Anything the call passes wins.
  `evalSimulation` also takes `judgeMaxOutputTokens`. Called outside a case with
  no `agent`, it throws.

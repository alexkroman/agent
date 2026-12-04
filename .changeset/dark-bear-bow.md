---
"@alexkroman1/aai-runtime": patch
---

judgeCall now retries the judge once when its verdict omits a criterion's
ruling, and if a ruling is still missing reports the case as INCONCLUSIVE:
explain() opens with a "judge error" line instead of reading as the agent
failing every criterion.

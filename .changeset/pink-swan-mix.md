---
"@alexkroman1/aai-runtime": patch
---

metrics.collected: add `llm.maxStepInputTokens`, the input tokens of the reply's
largest single model request, and document that `llm.inputTokens` is summed over
every step (a one-tool reply reads as about twice its prompt).

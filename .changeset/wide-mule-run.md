---
"@alexkroman1/aai-runtime": patch
---

describeEval: each AAI_EVAL_REPEAT repeat after the first loads no client
history written before it started, so a repeat no longer opens on the previous
repeat's conversation

---
"@alexkroman1/aai-runtime": patch
---

Log every provider failover as "Provider failed over" with the stage, both
kinds, the reason and, for an LLM fallback, both model ids, so a switch between
two models of one provider (the AssemblyAI gateway on two endpoints or two
models) shows which model answered.

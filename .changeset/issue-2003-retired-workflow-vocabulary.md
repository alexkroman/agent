---
"@alexkroman1/aai": patch
"@alexkroman1/aai-ui": patch
"@alexkroman1/aai-cli": patch
"@alexkroman1/aai-runtime": patch
"aai-studio-server": patch
---

The SDK's doc comments and the shipped templates now describe the replay engine
as it is: durability is `ctx.step(...)`, and "the engine" retries a step. They
no longer mention `"use step"` / `"use workflow"` directives, a builder that
scans `workflows/`, or the removed Workflow DevKit. `publicWebhookUrl`'s doc
names the webhook route it composes. The studio's coding agent is told the same
rule: a workflow body lives in `workflows/*.ts`, and clocks, randomness and
network calls go inside a `ctx.step(...)` callback.

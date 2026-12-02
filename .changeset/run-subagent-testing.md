---
"@alexkroman1/aai-runtime": minor
---

Add `runSubagent` to `@alexkroman1/aai-runtime/testing`: delegate a task to a
`speaker()` exactly as `ctx.delegate` does — the real subagent runner, the
subagent's real tools through the real executor — with a scripted model, and
read back every tool call WITH its result. A subagent's own tools (a read-only
gate, a guard) can now be tested in the unit tier instead of through a
live-model text-agent eval.

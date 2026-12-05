---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
"@alexkroman1/aai-cli": patch
---

`ctx.sayOnClient` gives each call its own default delivery id. The id is now
`<runId>:<name>#<n>`, where `n` counts that name's earlier calls in the walk, so
a loop that announces several times reaches the device on every call instead of
the device dropping each repeat as a duplicate of the first. A replay counts the
same way, so a re-delivered call keeps its id. `StepName<S>` (the literal-only
step-name type every `ctx` method takes) is now exported from the root.

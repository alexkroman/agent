---
"@alexkroman1/aai-runtime": patch
---

`runTextAgent` and `runSubagent` now report a tool call the AI SDK refused
itself — a name no tool declares, as when a gate drops one — with the error text
the model was sent, instead of `undefined`.

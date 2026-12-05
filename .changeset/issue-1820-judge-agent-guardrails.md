---
"@alexkroman1/aai": patch
"@alexkroman1/aai-runtime": patch
---

Add `judgeAgentGuardrails(def, "input" | "output", text, { ctx })` to
`@alexkroman1/aai/testing` (re-exported from
`@alexkroman1/aai-runtime/testing`). It runs an agent's `inputGuardrails` or
`outputGuardrails` list the way the runtime does: the first refusal wins, `""`
counts as acceptance, and a guardrail that throws fails open and is reported in
`errors`. It answers `{ verdict, blocked, by?, errors }`, and throws when the
def declares no guardrails in that direction. `ctx` defaults to a fresh session
context with an empty slot store; pass the context your tools wrote to when a
guardrail reads slots.

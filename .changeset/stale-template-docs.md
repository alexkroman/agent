---
"@alexkroman1/aai-cli": patch
---

Templates: correct stale comments and prompt text so the shipped examples
describe the current SDK — `deskGate`, `sessionSlot({ sync, view })`,
`agent({ roster })`/`speaker()`, the runtime replay engine instead of the
Workflow DevKit, idle timeouts rather than hang-ups, and the real reason
applicant-screening locks its re-scores. The spoken-summary eval drops its
`duplex` workaround and reads WAV facts through the SDK helpers, the
technical-support eval scripts its keyless cases through the graded loop, the
link-digest eval asserts which `summarize` prompt it grades, the
code-interpreter prompt stops asking the agent to explain its code aloud, and
the text-adventure prompt stops promising a command history the game never
records.

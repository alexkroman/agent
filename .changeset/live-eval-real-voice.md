---
"@alexkroman1/aai-runtime": patch
"aai-templates": patch
---

A LIVE `describeWorkflowEval` suite now publishes the real AssemblyAI speech
synthesizer when it is given no `speech`, so a workflow whose step calls
`stepSpeak` really speaks in a live eval (a wrong voice id now fails there). It
is loaded lazily, keeping `ws` out of the `/eval/vitest` module graph. A suite's
own `speech` and a case's `installStubSpeech` still replace it, and a SCRIPTED
suite keeps the fail-by-name default. `spoken-summary-workflow`'s live case now
checks for audible audio. Closes #1874.

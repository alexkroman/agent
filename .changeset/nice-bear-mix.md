---
"@alexkroman1/aai": patch
"@alexkroman1/aai-runtime": patch
---

`onSessionEnd` is told when the session opened and when it stopped: `SessionEndContext` gains `startedAt` and `endedAt` (epoch ms), read off the runtime's clock, and `runSessionEnd` defaults both to the test clock. The `outbound-call-agent` template now reports `duration_seconds` from the session's own span instead of the first and last transcript lines, so a voicemail call no longer reports 0.

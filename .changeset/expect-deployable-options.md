---
"@alexkroman1/aai": patch
"@alexkroman1/aai-runtime": patch
---

`expectDeployable` now checks that each declared stage's options (STT, LLM, TTS
or S2S) survive into the deployed config unchanged, not just the stage's kind. A
conversion that dropped or rewrote an option fails with both sides named.

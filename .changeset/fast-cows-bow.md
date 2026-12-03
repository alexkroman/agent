---
"@alexkroman1/aai-runtime": patch
---

The pipeline LLM now takes its API key on every open, as STT and TTS do:
resolved once per runtime without a key, opened per session on that session's
key. A missing LLM key is no longer a throw at createRuntime (the CLI preflight
still warns at boot); a session that cannot open its LLM reports a fatal llm
error naming the variable, as a missing STT or TTS key does.

---
"@alexkroman1/aai": minor
"aai-studio-server": patch
---

Default AssemblyAI TTS to the voice AssemblyAI's docs default to: `aai-kyla`
(`ASSEMBLYAI_TTS_DEFAULT_VOICE`, was `aai-jane`). With `language` set and no
`voice`, `assemblyAITts()` and `stepSpeak()` now pick the service's default for
that language (`es` → `aai-antonioluis`, `de` → `aai-magdalena`, `it` →
`aai-giada`, `fr` → `aai-donatien`, `pt` → `aai-nelson`).
`ASSEMBLYAI_TTS_VOICES` is now the docs' current list of 34 starter voices (it
listed 11 older ones), so a voice from the docs no longer warns as unknown.

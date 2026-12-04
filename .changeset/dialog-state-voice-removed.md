---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
---

**Breaking:** removed the per-state `voice` field from `DialogStateSpec` and
`DialogVoiceConfig` (`aai:dialog` epoch 2). No transport ever applied it,
because the TTS voice is fixed when the provider stream opens. It also did harm:
a child state that declared only `voice` became the deepest declaration and
silently replaced its parent's live `interruption`/`toolChoice`/`temperature`.
`dialog()` now throws at declaration when a state sets `voice`, in both the spec
and machine forms. The error tells you to set the voice once on the TTS
descriptor instead (`agent({ tts: assemblyAITts({ voice }) })`).
`Dialog.voiceConfig` no longer reads `voice`, and the runtime's first-session
"inert knob" warning is gone.

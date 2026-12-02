---
"@alexkroman1/aai": patch
---

Default listening (STT) audio to 24 kHz, the same rate as speaking (TTS). 24 kHz
is the only rate AssemblyAI's Voice Agent API accepts in either direction, so
the default S2S config no longer has to be re-pinned. The browser's pre-connect
capture now guesses 24 kHz too, and the mic backpressure threshold grows to keep
about two seconds of audio.

---
"@alexkroman1/aai": patch
"aai-studio-server": patch
---

Add `stepTranscribeDelete(id)` to `@alexkroman1/aai/step`: deletes a transcript
job with the transcription family's key and deadline, resolves
`{ deleted: false }` on a 404 so a replayed undo is safe, and classifies every
other refusal like submit and poll. `stubTranscribe` answers the new `delete`
leg, and `meeting-recap-agent`'s compensation is now
`orFail(stepTranscribeDelete)`. The studio prompt's copy of the authoring guide
mentions it.

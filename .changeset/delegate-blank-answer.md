---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
---

A delegated subagent that ends with a blank answer is now sent back for revision
by default, through the same revision loop a guardrail uses, instead of handing
an empty string to the caller. The complaint it hears can be set per speaker
with `SpeakerDef.emptyAnswerComplaint`. A run that is still blank after its
revisions returns `accepted: false` as before, and the log names it a "blank
answer".

---
"@alexkroman1/aai": minor
---

Add `speakable(text)` to the root: text bound for a TTS voice with its web
addresses taken out (a markdown link keeps its label). `stepSayOnClient`, and so
`ctx.sayOnClient`, now applies it to what it says and sends as `data.said`, so a
link a model slipped into an announcement is never read out character by
character.

Add reminder-time helpers to `@alexkroman1/aai/experimental`, beside the
zoned-time conversions: `nextClockTime` (the next time the caller's clocks read
`"HH:MM"`), `firstOccurrence`/`nextOccurrence` (a `Repeat` of `"daily"`,
`"weekdays"` or `"weekly"`, kept at the same wall-clock time across DST) and
`spokenWhen` (a due time said back: "in 20 minutes", "tomorrow at 7 AM").

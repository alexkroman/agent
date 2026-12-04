---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
---

`speech.announce()` can now tell you whether the caller actually heard the
announcement. Pass `{ onOutcome }` and it is called once with `"told"`,
`"interrupted"`, `"failed"` or `"dropped"`. `announce()` still returns `true` as
soon as the turn is queued, so keep anything you hand over (such as a run's
result you mark as told) until the outcome is `"told"`, then release it and
retry on anything else.

An injected turn (an announcement or a silence nudge) whose model call fails is
now silent. The runtime no longer speaks `errorPhrase` ("Sorry, I had a
problem…") for a turn the caller never asked for, and it rolls the instruction
back out of history so a retry does not stack a second copy behind it. A
caller's own failed turn still hears `errorPhrase`.

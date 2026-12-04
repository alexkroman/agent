---
"@alexkroman1/aai-runtime": minor
"@alexkroman1/aai": minor
---

`speech.announce()` now reports whether the news was actually told. It returns
an `AnnouncementHandle` (still `false` when the session cannot take the turn)
whose `done` settles `"told"`, `"failed"`, `"interrupted"` or `"dropped"`, so
code that hands work to an announcement can take it back and retry when the
turn's model call fails. A failed announcement is now quiet: the runtime no
longer speaks `errorPhrase` for a turn the caller never started, and rolls the
unanswered instruction back out of the model's history. Code that compared the
result `=== true` should test `!== false` instead.

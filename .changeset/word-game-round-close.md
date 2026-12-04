---
"@alexkroman1/aai-cli": patch
---

`word-game-agent` template: the round now closes when the dialog reaches `over`.
`over`'s `onEnter` stamps `endedAt` and folds the score into `best`, so the
scoreboard stops showing the word and the countdown as soon as time is up, and
no longer waits for the model to call `final_score`. The "Time's up!" line no
longer depends on `endedAt`, so the deadline's move cannot silence it.

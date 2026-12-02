---
"@alexkroman1/aai": patch
---

The default system prompt now says what to do when a tool hands work off to a
run that answers later: one short line in the caller's terms ("Checking your
calendar.", "Sending that to Sam."), never a bare "On it" and never "when it's
done" for a question. Before, "report results, never intentions" left that turn
with nothing to say, and apps scripted a one-size line that answered a question
as though it were an errand.

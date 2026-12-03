---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
---

Three fixes found by reviewing a production agent built on the SDK:

- **Long texts no longer fail through Textbelt.** The Textbelt channel (and so
  `text_me`, `stepTextOwner` and `sendToChannel`) now makes a model's typography
  plain (curly quotes, dashes, `…`, bullets, odd spaces) before sending, and
  caps a text that still needs Unicode at 450 characters instead of 1,000. A cut
  ends in an ASCII `...`. Before, one curly apostrophe (or the channel's own
  `…`) switched a whole text to UCS-2, and Textbelt refused a long UCS-2 text
  with "Invalid phone number or bad request".
- **A client's saved transcript can be erased and searched** (on
  `@alexkroman1/aai/experimental`):
  `stepEraseFromClientTranscript(clientId, { contains })` replaces each phrase
  with `[forgotten]` in every stored event of that client's sessions (transcript
  lines, tool arguments and results, state frames), so a "forget that" reaches
  the log the next session is replayed from.
  `stepSearchClientTranscript(clientId, query)` returns the matching committed
  lines, newest first. `stubClientTranscriptEraser` fakes the eraser in a spec.
  Backed by a new optional `SessionStateBackend.rewriteEvents` on the memory and
  Postgres backends (an in-place update, no schema change); the platform backend
  keeps no client log and answers `supported: false`.
- **`composio().readOnlyTools` no longer strands the model on a parked result.**
  When Composio saves a large result to its workbench, which the read-only cut
  drops, the result now comes back with a note telling the model to ask for less
  instead of reaching for a tool it does not have.

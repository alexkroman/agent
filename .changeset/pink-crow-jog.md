---
"@alexkroman1/aai": minor
"@alexkroman1/aai-ui": minor
"@alexkroman1/aai-runtime": minor
"aai-server": patch
---

Testing helpers that need no casts. `@alexkroman1/aai/testing` adds
`createRecordingSpeech()` (a whole `SessionSpeech` that records what was said),
`createTranscriptSession()` (a transcript session with `lastEventIndex` and
`tools` filled in), and `runSessionContext()` / `runSessionEnd()` (run an
agent's lifecycle hooks with inert defaults). `fireEvent` now completes a
partial context. `@alexkroman1/aai/testing/vitest` adds
`installStubFetchRoutes()`. The new `@alexkroman1/aai-ui/testing` subpath adds
`createTestSession()`, a sealed `BrowserSession` with no socket whose `Provider`
runs the real hooks over it. `useEvent` now reads `ClientEventMap`, the
declaration that already types `ctx.send`: a declared event's `data` is typed
with nothing restated, and a callback annotated with the wrong payload is a
compile error. `useEvent(event, schema, callback)` validates `data` at runtime
against any Standard Schema and types it as the schema's output.

The studio coding agent's copy of the authoring guide
(`aai-guest-studio/studio-prompts`) picks up the new testing and `useEvent`
sections; `aai-server` carries it to the guest image.

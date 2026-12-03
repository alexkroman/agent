---
"@alexkroman1/aai": minor
---

Add `announce(instruction)` to `SessionSpeech`: have the MODEL take an
unprompted, queued turn about something code learned outside a tool (a webhook
route, a page handing over a finished job, a timer), on
`RouteContext.speech(sid)`, an `events` handler's `ctx.speech` and a tool's
`ctx.speech`. It is the verb `workflows.start(…, { notify })` already used, now
public; returns `false` for an ended session, a blank instruction or an S2S
transport. `createRecordingSpeech()` records each as `announced`.

---
"@alexkroman1/aai": minor
"@alexkroman1/aai-cli": patch
---

`@alexkroman1/aai/step` now exports
`stepEndCall({ carrier: "twilio", callId })`. It hangs up a placed call: a call
still queued or ringing is canceled, and a call in progress is completed. It
resolves the status the call ended in. A call that is already over is left
alone, so the step is safe to retry and replay. Failures are `PlaceCallError`,
retryable for 429 and 5xx.

`stubPlaceCall` now records hang-ups in `hangUps`, and sets `hungUp` on the
call, so a spec can assert that a run hung up before it gave up.

The `outbound-call-agent` template hangs up when the ring budget runs out while
the phone still rings, and when the transcript window closes on a call that may
still be live.

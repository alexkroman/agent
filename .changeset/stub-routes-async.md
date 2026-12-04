---
"@alexkroman1/aai": minor
"aai-templates": patch
---

`stubGenerate` and `stubDelegate` routes may answer a promise, which holds that
call open until it settles, and both fakes report `peakInFlight` — the most
calls in flight at once, counted from the call to its settling. A spec can now
assert that a tool fans its runs out concurrently with
`expect(desk.peakInFlight).toBe(3)` instead of wrapping the fake's `delegate` in
a counter and casting it back to `DelegateFn`. A route function that throws now
rejects the call on `stubGenerate` too, as it already did on `stubDelegate`.

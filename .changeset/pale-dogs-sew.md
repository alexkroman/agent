---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
---

Breaking: `TypedDelegateResult` (what `ctx.delegate` and `stepDelegate` return
for a `schema` speaker) is now a union on `accepted`. `object` is guaranteed
only when `accepted` is `true`; a run whose every reply missed the schema comes
back `accepted: false` with no `object` and a `complaint`. Code that read
`result.object` without checking `accepted` stops compiling, because that read
threw a `TypeError` on exactly that run. `stubDelegate`/`stubStepDelegate` now
resolve a mis-shaped scripted reply `accepted: false` (as the real runner does)
instead of rejecting, so a spec can exercise that branch; both use the same
shape check.

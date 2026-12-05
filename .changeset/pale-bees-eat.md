---
"@alexkroman1/aai": patch
---

`runSessionContext(def, overrides)` now takes `clientTimeZone`, `clientLocation`
and `clientPhone`, recorded under the generated session id the way
`createToolContext` records them, so the hook's real
`sessionClientTimeZone`/`sessionClientLocation`/`sessionClientPhone` read them
back — no more mocking the SDK's readers to test a `sessionContext` (#1740).

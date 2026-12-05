---
---

Gates: `check:api-contracts` now fails on a documented signature that names an
unexported, non-`@internal` type, naming the type, where it is declared and the
signature that reaches it, before `docs:md` would.

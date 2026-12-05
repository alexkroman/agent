---
"@alexkroman1/aai-cli": patch
---

Template cleanups. Stale `syncState` wording now names
`sessionSlot(…, { sync: true })`. travel-concierge drops its `FrozenTripState`
alias. medication-safety-agent inlines its ownership-checked cache eviction, and
the authoring guide's TOOLS.md explains why a module-scope cache needs it.

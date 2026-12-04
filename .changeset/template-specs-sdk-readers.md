---
"@alexkroman1/aai-cli": patch
---

Six templates' specs now use the SDK's result readers instead of hand-written
copies. `emergency-dispatch-agent`, `hotel-reception-agent`,
`roadside-assistance-agent` and `tabletop-rpg-agent` drop their local `landed()`
helpers and `isToolFailure(…) throw` guards for `expectDialogOk` /
`expectToolOk`. `front-desk-agent`, `pizza-ordering-agent` and
`emergency-dispatch-agent` read repeated calls with `toolResultsIn` and
arguments with `toolArgsIn` instead of name-string filters, casts and non-null
assertions, and `pizza-ordering-agent` normalizes toppings with its own
`toppingKey`. Also fixes two stale comments: `front-desk-agent`'s
`agent({ personas })` (now `agent({ roster })`) and `tabletop-rpg-agent`'s claim
that scripted eval args skip schema validation.

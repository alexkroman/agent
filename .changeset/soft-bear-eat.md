---
"@alexkroman1/aai": patch
---

Type `stepDelegate`'s structured result: it is now overloaded like
`ctx.delegate` (`DelegateFn`), so a subagent declared through
`speaker({ schema })` answers with `object` typed as the schema's output instead
of needing a cast.

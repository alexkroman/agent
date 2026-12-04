---
"@alexkroman1/aai": patch
---

Type `Dialog.timeout()` against the dialog's own event union: `DialogTimeout` is
now generic (`DialogTimeout<E = { type: string }>`), so
`flow.send(ctx, flow.timeout(ctx)!.event)` type-checks with no cast.

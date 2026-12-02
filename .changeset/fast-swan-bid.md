---
"@alexkroman1/aai-ui": minor
"@alexkroman1/aai": minor
---

Breaking: `useEvent<T>(name, callback)` is gone. A type argument let a wrong
payload compile even for a name `ClientEventMap` declares. To assert an
undeclared event's payload, annotate the callback instead:
`useEvent("name", (data: T) => …)`. A `useEvent` schema check is now hardened. A
validator that throws or rejects drops that one event with a warning, instead of
crashing the tree or leaving an unhandled rejection. Async checks deliver in
arrival order and never after unmount or an `event` change. The warning fires
once per event name. `stubDelegate` now reports an unaccepted run with the
subagent's whole revision budget, as the runner does. `createTestSession()`'s
`apiUrl` is the `ws://…/websocket` URL a real session derives from its
`platformUrl`.

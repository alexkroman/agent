---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
---

Add the `session.stopped` session event
(`{ reason: "hangup" | "disconnect" | "ended" | "idle" }`, typed
`SessionStopReason`), emitted first in a session's stop and offered to declared
dialogs and `agent({ events })` handlers. A dialog transition on
`"@session.stopped"` is committed and flushed before the session's state is kept
for the resume window, so a `?sessionId=` resume finds the dialog where the stop
left it; a resume takeover emits nothing.
`fireEvent(agentDef, sessionEvent("session.stopped", { reason: "hangup" }), ctx)`
drives it in a spec. The `DialogSessionEventName` and dialog-bridge docs no
longer claim `session.timedOut` covers hang-ups, and `executive-inbox-agent` and
`travel-concierge-agent` now close their confirmation gates on a real hang-up.

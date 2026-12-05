---
"@alexkroman1/aai-ui": patch
---

`useToolCallStart` and `useToolResult` keep firing after a reconnect whose
`history.restored` carries fewer tool calls than the page had seen (for example
after a reset). A restore no longer renumbers tool calls from 1: a call the page
already holds keeps its `seq`, and any other call continues the session's
counter, so `ToolCallInfo.seq` stays unique and ascending for the session's
lifetime.

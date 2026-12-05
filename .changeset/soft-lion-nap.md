---
"@alexkroman1/aai": patch
---

The coding `bash` tool now follows its call's deadline and abort signal:
`runCapped` takes a `signal` that kills the process group the way its own
deadline does, `bash` clamps its limit to `ctx.deadlineAt` and says "killed at
the tool deadline" when that clamp cut it off. A host `ToolDef` can declare its
own per-call `timeoutMs` (carried into `ToolsetEntry.timeoutMs`, as `clientTool`
already was), and `bash` declares one covering its advertised 300s maximum — so
the coding-agent template drops its global `toolTimeoutMs`.

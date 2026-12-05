---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
"aai-server": minor
---

Add `agent({ workflowKey })`: one resolver for the key a session's runs are
filed and found under. A tool's keyless `ctx.workflows.start` (and the
`"session"` key literal) and the `workflow_status` / `workflow_progress` /
`workflow_cancel` builtins now both resolve it, falling back to the session id,
so a later phone call can find a run an earlier call started. Phone sessions now
expose the caller's number as `SessionCall.remoteNumber` (from the carrier's
signed webhook, carried as the reserved `aai_remote_number` stream parameter on
both the self-hosted and platform `/phone` webhooks), so
`workflowKey: (ctx) => sessionCall(ctx)?.remoteNumber` keys runs by caller. The
`research-handoff-agent` template now does exactly that.

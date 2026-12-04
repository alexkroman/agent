---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
---

An MCP server can now be opt-in per deployment, decided from the agent env: a
`url` resolver may answer `undefined`, meaning "not configured". The host skips
that server with one info line — no connect attempt, no `unavailable` warning,
and its `tokenEnv` is never checked — and reports it as `notConfigured: true` on
`McpServerStatus`. `stepMcp` treats it the same way rather than rejecting. The
new `McpServerUrl` type names the field. The `web-research-agent` template uses
it for its archive, and the agent guide now says that `process.env` at
`agent.ts` module scope is not the agent env on the platform.

---
"@alexkroman1/aai": patch
"@alexkroman1/aai-cli": patch
---

The deploy preflight no longer requires the `tokenEnv` of an MCP server whose
`url` is a resolver. Such a server may be opt-in (its resolver answers
`undefined` when unconfigured), so its token is checked at connect time only. A
server with a literal `url` is preflighted as before. `web-research-agent`'s
archive server declares its token with `tokenEnv` again.

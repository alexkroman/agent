---
"@alexkroman1/aai-cli": patch
---

`web-research-agent` template: the archive MCP server now resolves its URL and
token from the agent env the host passes (`url`/`headers` resolvers) instead of
reading `process.env` at module scope, which a deployed guest never populates.
Its citation eval now derives public-suffix-aware outlet labels (`bbc` for
`bbc.co.uk`) and matches them as whole words.

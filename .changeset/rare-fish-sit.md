---
"@alexkroman1/aai-runtime": minor
"aai-server": minor
"aai-studio-server": minor
---

Update dependencies. Tracing now runs on OpenTelemetry 3: install
`@opentelemetry/sdk-trace` (it replaces `@opentelemetry/sdk-trace-base`) at ^3,
with the other OTel peers at their 3.x / 0.301 lines. Formatting moves to Biome
2.6 and Prettier 3.10. Also fixes `isPrivateIp`: a malformed address could leave
the bogon screen's shared state poisoned, so the next check failed open.
Unparseable addresses are now refused.

---
"@alexkroman1/aai-runtime": patch
"aai-server": patch
---

createVmRunCode now runs a snippet with the guest run_code semantics: top-level
await, every console level captured, String-formatted arguments, trimmed output
capped at 100,000 characters, "Code ran successfully (no output)" (exported as
RUN_CODE_NO_OUTPUT) for a silent snippet, and a 5000 ms default timeout. The
guest and the Deno executor now share the same constants from the SDK.

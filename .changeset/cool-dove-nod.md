---
"@alexkroman1/aai": minor
---

tool({ requiresClient: true | "sentence" }) refuses a session with no client id before execute runs (a ToolRefusal with reason "no_client") and passes { clientId } as execute's typed third argument; adds the ToolClient type.

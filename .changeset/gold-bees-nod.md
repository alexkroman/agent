---
"@alexkroman1/aai-cli": patch
---

Templates: front-door-agent dedupes a redelivered ring by webhook-id and its
digest quotes only messages that were passed on; medication-safety-agent's
shared label cache no longer lets one session's abort answer another's lookup
null, evicts by ownership and is capped.

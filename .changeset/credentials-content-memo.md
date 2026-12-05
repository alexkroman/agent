---
"@alexkroman1/aai-runtime": patch
---

A `credentials` lookup no longer has to answer the same object to reuse provider
clients. Provider keys are now memoized on their content, in a bounded cache, so
a lookup that builds a fresh `{ keys }` on every call reuses the models built
for an unchanged key across sessions and workflow walks.

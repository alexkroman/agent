---
"@alexkroman1/aai": minor
"aai-server": minor
---

Workflow runs can carry readable metadata:
`ctx.workflows.start(def, input, { meta })` keeps a small flat record
(string/number/boolean/null values, at most 16 keys and 2 KB as JSON — anything
else makes `start` reject) with the run and returns it as `meta` on every run
snapshot (`get`, `find`, `recent`, `findByKey`, the workflow HTTP run routes and
`clientRunsRoutes` rows), so a tool that lists or cancels runs reads structured
data back instead of parsing its label. `find` and `recent` also accept
`statuses` (as `findByKey` does) to keep only runs in the named statuses. The
platform stores it in a new nullable `workflow_runs.meta` column and re-checks
it from the guest.

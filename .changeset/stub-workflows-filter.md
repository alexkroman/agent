---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
---

Workflow test clients and `runWorkflow` crash points now behave like the real
thing:

- `installStubWorkflows` filters each read the way the real client does:
  `get(runId, def?)` by id (an unknown id is `undefined`), `find`/`latest`/
  `live`/`cancelAll` by workflow and key, `recent` by workflow, `findByKey` by
  key. A snapshot built without a `key` still matches any key, and one without a
  workflow name still matches any workflow, so existing specs keep passing. **A
  spec whose `get(id)` relied on getting the first run for ANY id must now give
  that run the id it asks for.**
- `createRecordingWorkflows` answers `cancelAll(workflow, key)` (each id lands
  on `cancelled`, resolving the count it ended) and `findByKey(key, options)`
  instead of rejecting. `started(def)` returns `RecordedStart<Input>[]`, typed
  by the def's schema, and the new `startedInput(def)` returns the first start's
  typed input or throws naming what did start.
- `isRunOf(run, def)` (`@alexkroman1/aai/workflow-api`) is a type guard that
  matches a run to a declared workflow by its def and types its `output`, so a
  renamed workflow key is a compile error rather than a string check that
  silently stops matching.
- `runWorkflow`'s `crashAt` accepts a full journal key (`"reviseDraft#1"`) to
  crash that occurrence of a looped step; a bare name still means the first
  occurrence. A run that finishes without reaching its crash point now throws,
  naming the point and the step keys it reached.

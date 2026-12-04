---
"@alexkroman1/aai-cli": patch
---

Template specs use the SDK's test helpers instead of hand-written copies:
`expectDialogOk`/`expectToolOk` in place of local `landed()` and `isToolFailure`
throws, `toolArgsIn`/`toolResultsIn` in place of name filters, and
`installStubFetchRoutes`/`installStubWorld` in place of
`vi.stubGlobal("fetch")`/`vi.stubEnv`. No behaviour change.

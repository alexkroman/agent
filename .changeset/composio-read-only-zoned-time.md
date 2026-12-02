---
"@alexkroman1/aai": minor
---

Experimental (`@alexkroman1/aai/experimental`), moved in from an app that had
written them for itself:

- **A Composio read-only gate.** `composio()` clients gain `action(ctx, slug)`
  (the catalog entry, cached for six hours), `isReadAction(ctx, slug)` and
  `readOnlyTools(ctx, tools)`. `readOnlyTools` cuts a Composio MCP tool map down
  for a job nobody confirmed a change for: search and schemas pass,
  `COMPOSIO_MULTI_EXECUTE_TOOL` runs only when every action in the call is a
  read, and the workbench is dropped. The rule is `composioActionOnlyReads`: a
  `readOnlyHint` with no change hint, no web toolkit and no input naming a
  destination. It fails closed.
- **Time-zone conversions.** `isTimeZone`, `civilDateIn`, `clockTimeIn` and
  `zonedInstant` convert between an instant and the caller's `YYYY-MM-DD` /
  `HH:MM` in their IANA zone. They are DST-safe: a time the zone skips lands
  past the gap rather than an hour early.

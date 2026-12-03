---
"@alexkroman1/aai": minor
"@alexkroman1/aai-ui": minor
"@alexkroman1/aai-runtime": minor
---

The user's time zone is part of the session. `createBrowserSession` and `mountClient` now send the browser's IANA zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`) as `?tz=` on every connection attempt; the new `timeZone` option overrides it (a string or a per-attempt getter) or opts out (`false`). The server keeps it only if it is a zone it knows, canonicalized, per session, and a tool reads it with the new `sessionClientTimeZone(ctx)` (beside `sessionClientLocation`; `createToolContext({ clientTimeZone })` seeds it in specs). When a session has a zone, the system prompt gains one line rendered at session start from the runtime's clock — "It is now Wednesday, December 2, 2026 at 5:04 PM in the user's time zone (America/New_York)." — fixed for the session so the prompt cache holds; with no zone (a phone call, an opted-out page) the prompt is unchanged.

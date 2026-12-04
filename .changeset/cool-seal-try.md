---
"@alexkroman1/aai": minor
"aai-studio-server": patch
---

Type `webSearch` and `visitWebpage` (`@alexkroman1/aai/tools`) with their real results: `webSearch` answers `WebSearchHit[] | ToolFailure` (a top-level array of `{ title, url, description }`) and `visitWebpage` answers `WebPage | ToolFailure` (`{ url, content }`, plus `truncated`/`totalChars` when capped). Both types are exported from `@alexkroman1/aai/tools`. Breaking for types only: neither function takes a type parameter any more, so a caller passing one (e.g. `webSearch<{ results?: … }>`) must drop it, and reading `.results` off a search is now a compile error, as it was always `undefined` at run time. `fetchJson<T>` is unchanged. Fixes `research-planner-agent`, whose `search` tool answered "No results." for every successful search.

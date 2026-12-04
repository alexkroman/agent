---
"@alexkroman1/aai": patch
---

createCodingTools: edit_file's rewrite-to-write_file hint now counts misses per tool set and per absolute path, instead of in one process-wide map keyed by relative path. A miss in one workspace or conversation no longer escalates another's first miss; a successful delete_file, or any change to the file from outside the tools, starts the count over.

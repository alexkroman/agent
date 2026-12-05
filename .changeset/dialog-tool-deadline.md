---
"@alexkroman1/aai-runtime": patch
---

A dialog state's `timeout` is now armed when a gated tool's `send`/`sendFrom`
moves the dialog into it, with the window measured from the tool's send. Before,
a state entered through a tool started its window only when the previous state's
timer expired, and a state entered from one with no timer was never armed until
some session event moved the dialog.

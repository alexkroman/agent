---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
---

New test helper `expectToolFailure(result, { reason?, error? })` on `/testing`,
the inverse of `expectToolOk`. It throws unless the result is a tool failure.
Given `reason`, it requires a refusal with that reason and narrows to
`ToolRefusal`. `error` matches the failure text with a string or `RegExp`.
`isToolRefusal(value)` is exported from the root, beside `isToolFailure`.

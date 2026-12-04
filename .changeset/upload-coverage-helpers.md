---
"@alexkroman1/aai": minor
"aai-templates": patch
---

`@alexkroman1/aai/step` now exports `uploadCovers`, `uploadStoredBytes` and
`uploadMissingBytes`: pure helpers over an upload's `size`, `complete` and
`ranges` that answer whether a window is stored, how many bytes have landed, and
how far a window is from being stored. `stepReadUpload`'s clamp and the parts
uploader's resume use the same rule, so a readiness check written with
`uploadCovers` cannot disagree with the read. The `transcription-workflow`
template drops its own copies (`segmentStored`, `storedBytes`,
`bytesUntilStored`) in favour of them.

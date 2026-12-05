---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
"@alexkroman1/aai-cli": patch
---

`ClientTranscript` gains `supported: boolean`. It is `false` when the host keeps
no client log at all, so an empty `sessions` list no longer has to stand for
both "no conversations yet" and "nothing is kept". `stubClientTranscript`'s
reply leaves `supported` optional and defaults it to `true`
(`StubClientTranscriptReply`). A `createRouteContext` override of
`clientTranscript` must now return `supported`. `kitchen-coach-agent` says when
history isn't kept.

---
"@alexkroman1/aai-runtime": minor
---

`describeEval`'s `stubGenerate` also takes the testing package's
`StubGenerateScript` — `{ reply }` or `{ routes }` keyed by system prompt, with
function routes receiving a `StubGenerateCall` — and answers each scripted
`ctx.generate` call by its `system`, the way `stubGenerate()` does. A tool that
is several model roles (a grader per retrieved document, a rewriter, an
answerer) can now be scripted without predicting the call count or order. A
schema call's routed reply is checked against the call's schema, and an unrouted
system prompt rejects, naming it. The positional `StubScript` form is unchanged.

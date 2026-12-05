---
"@alexkroman1/aai": patch
"@alexkroman1/aai-runtime": patch
"@alexkroman1/aai-cli": patch
---

Every `tool.called` now gets exactly one `tool.completed`, on every transport.
The pipeline transport used to skip the completion for an invalid call and for a
call cut off by a barge-in.

`tool.completed` gains three optional fields. `toolName` names the tool.
`outcome` says how the call ended: `ok`, `failed`, `refused`, `invalid` or
`cancelled`. `truncated` is `true` when the result was cut to fit the frame.
They are optional because older servers and resumed logs omit them.

The S2S step-limit refusal now reports the same failure the model received, with
`outcome: "refused"`. Dialog and persona gate refusals are `refused` too.

New `toolOutcomeOf(event)` reads a completion: the outcome, the parsed value
with a dialog envelope removed, and the error text when the call did not
succeed. The `retail-orders-agent` template uses it in place of hand parsing.

---
"@alexkroman1/aai-runtime": patch
---

A scripted `describeEval` run's refused requests now name the tool that made
them. The announcement reads "get_weather tried wttr.in", and the failure
transcript lists each refused request with `from <tool>`. `EvalRequest` gains an
optional `tool` field for this.

A single case can now write `network: "real"` to reach the real network inside a
suite on the harness's default (fail-closed) network. A suite that declared its
own network refuses it, because its cases' `ctx.network` is typed as that
network.

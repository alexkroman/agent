---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
"@alexkroman1/aai-cli": minor
"aai-templates": minor
---

A scripted `describeEval` now refuses outbound requests nobody routed: a suite
that declares no `network` gets an empty `evalNetwork()`, each refused host is
announced against its case, and `network: "real"` restores live egress.
`stubFetchRoutes` and an eval network now also answer `fetchJson`,
`visitWebpage`, `webSearch` and the network builtins, behind the SSRF name
check. The quickstart template's `get_weather` uses `fetchJson`, and the
quickstart, medication-safety, research-planner and technical-support evals run
on faked networks or scripted models.

---
"@alexkroman1/aai-runtime": minor
"@alexkroman1/aai-cli": minor
---

Add an access gate to the self-hosted server. `createServerForRuntime`,
`createAgentServer`, `createHostServer`, `createProjectServer` and
`executeStart` take `gate: { identify, public?, handle?, anonymous? }` and
`expose: "all" | ServerRouteFamily[]`. Behind a gate every HTTP request and
WebSocket upgrade is parsed once and refused (400) when its path is not
canonical (an encoded `/`, `\` or `.`, a dot or empty segment), any
caller-supplied `?client=` is replaced by the identity `identify` returns (or
stripped on a `public` path), sign-in routes go to `handle`, anonymous callers
are redirected (with `next=` the page they asked for) or answered 401, and a
throw is that request's 500. Workflow webhook deliveries, and `/phone` when the
agent env holds a carrier secret, verify themselves and so are public behind a
gate; an unverified exposed `/phone` warns at boot. `expose` narrows a
deployable to the route families it lists — `["phone"]` for a carrier-only
server — and, behind a gate, defaults to every family but `workflows` and
`sessionEvents`. `executeStart` refuses `gate` together with `workers > 1`.

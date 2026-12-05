---
"@alexkroman1/aai-cli": patch
---

`aai build` and `aai dev` warn (never fail) when the project's own modules read
`process.env` at module scope, naming file:line and pointing at `ctx.env`, a
resolver's `env` or `stepEnv` — a deployed agent's env never reaches
`process.env`. `process.env.NODE_ENV` is exempt.

---
"@alexkroman1/aai-runtime": minor
---

Per-client provider credentials: createRuntime/createAgentServer take
credentials: (client) => { keys } | { refuse } | undefined, which requires a
gate. `{ keys }` replace the server's provider keys for that client's sessions
(STT, LLM, TTS, S2S, ctx.generate, ctx.delegate) and its runs' steps;
`{ refuse }` refuses its sessions with the reason; `undefined` uses the server's
own keys. Durable runs record the client that started them (StartOptions.client,
defaulting to the session's or gated route's client and inherited by child
runs); with credentials set, a run with no client reads no provider key. The
keys never reach ctx.env. cookieSignIn gains onSignOut.

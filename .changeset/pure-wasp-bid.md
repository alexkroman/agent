---
"@alexkroman1/aai-runtime": minor
---

Self-hosted `/phone` now verifies carrier signatures: with `TWILIO_AUTH_TOKEN`
(or `TELNYX_PUBLIC_KEY`) in the agent env, `createAgentServer` (so `aai start`
and `server.mjs`) refuses an unsigned or mis-signed call-answering webhook and
Twilio Media Streams handshake with 403. Signatures are checked against
`publicUrl` (set `PUBLIC_URL` behind a proxy), then the request's Host.
`AAI_PHONE_SIGNATURE=log` logs failures instead of refusing. New
`RuntimeServerOptions.telephonySignatures` turns the check on for
`createServerForRuntime`.

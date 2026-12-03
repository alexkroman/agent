---
"@alexkroman1/aai": minor
---

StartOptions.client names which signed-in client a durable run works for;
stepEnv, requireStepEnv and stepEnvContext read that client's provider keys in
place of the published ones when the host supplies per-client credentials.

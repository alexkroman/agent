---
"@alexkroman1/aai": minor
---

AssemblyAI STT now defaults to AssemblyAI-STT-3.7-Realtime-Agent
(`assemblyai-stt-3-7-realtime-agent`), AssemblyAI's recommended streaming model
for voice agents, instead of `universal-3-5-pro`. It joins the U3 Pro family, so
unset `languages` still sends `["en"]` and `formatTurns` is still not sent;
Universal-3.6 Pro and AssemblyAI-STT-3.7-Realtime join the family too. Pin
`assemblyAIStt({ model: "universal-3-5-pro" })` to keep the old model.

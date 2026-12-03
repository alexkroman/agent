---
"@alexkroman1/aai": patch
"@alexkroman1/aai-runtime": patch
---

Lower the default `minTurnSilenceMs` (`turnTaking.minSilenceMs`, AssemblyAI
`min_turn_silence`) from 250 to 50 ms, so a finished utterance commits ~200 ms
sooner. Agents that turn continuation off should still set 1600.

---
"@alexkroman1/aai-cli": patch
---

travel-concierge-agent: say the gate's `abandoned` state is reached on an idle
timeout only, and document the known gap — a real disconnect leaves the staged
change in place, and a resumed session can confirm it.

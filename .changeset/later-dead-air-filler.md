---
"@alexkroman1/aai": patch
"@alexkroman1/aai-runtime": patch
---

Speak the dead-air filler ("I'm checking on this.") later and less often: the
default `deadAirCoverMs` rises from 2400 to 3200 ms, the window a tool call arms
rises from 1200 to 2000 ms, and the opening filler now targets 6.0 s after the
caller's last word instead of 4.6 s.

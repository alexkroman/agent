---
"@alexkroman1/aai-ui": patch
---

Pin the page's audio session to `"play-and-record"` before the microphone opens
(the Audio Session API, Safari 17+). iOS Safari otherwise switches the session
as the mic opens and closes, which cuts and clicks the audio playing across the
switch. Elsewhere it does nothing.

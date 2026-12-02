---
"@alexkroman1/aai-ui": patch
---

The session state stays "speaking" until the reply's audio has finished playing
in the browser. Before this, "reply.completed" switched it to "listening" while
buffered audio was still audible, so the orb changed before the voice stopped.

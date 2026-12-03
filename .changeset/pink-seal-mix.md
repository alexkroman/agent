---
"@alexkroman1/aai-ui": patch
---

mountClient() and createBrowserSession() take `micProcessing`: echo
cancellation, noise suppression, auto gain and voice isolation for the
microphone, an object or a getter read each time the mic opens, laid over the
defaults one field at a time.

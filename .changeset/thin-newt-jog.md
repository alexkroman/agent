---
"@alexkroman1/aai-ui": minor
---

Play TTS on an AudioContext at the device's own rate (48 kHz on iPhone, 44.1 kHz
on some Macs, 16/24 kHz on Bluetooth headsets): the playback worklet converts
the 24 kHz stream itself with a 32-tap windowed-sinc filter instead of asking
the browser for a 24 kHz context. Playback also ramps every edge (turn start and
end, recovery from an underrun, interrupt) instead of cutting, removing the
small clicks. `PlaybackStats` sample counts are now at the playback context's
rate.

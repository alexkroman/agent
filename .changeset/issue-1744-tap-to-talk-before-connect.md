---
"@alexkroman1/aai-ui": minor
"aai-templates": patch
---

`useTapToTalk` takes `beforeConnect`, a promise a tap awaits before it dials.
Pass `browserLocation().request` so the call carries the location it asks for.
It is called inside the tap, a second tap while it is pending is ignored, and a
hang-up abandons the attempt. If it rejects, the rejection is logged and the
call still connects, because a missing location only means no `location` is
sent.

The hook also returns `look`: `"off"`, `"connecting"`, `"listening"`,
`"thinking"`, `"speaking"` or `"error"`, one value for a light ring or a status
line. The new `TapToTalkLook` type names it.

`pinAudioSession: true` pins the iOS audio session to `"play-and-record"` at
mount, so a start chime played before the mic opens is not cut off.

The home-assistant template's ring now shows `look` instead of deriving its six
states by hand.

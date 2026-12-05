# aai-templates

## 0.6.0

### Minor Changes

- af5ec08: A scripted `describeEval` now refuses outbound requests nobody routed: a suite
  that declares no `network` gets an empty `evalNetwork()`, each refused host is
  announced against its case, and `network: "real"` restores live egress.
  `stubFetchRoutes` and an eval network now also answer `fetchJson`,
  `visitWebpage`, `webSearch` and the network builtins, behind the SSRF name
  check. The quickstart template's `get_weather` uses `fetchJson`, and the
  quickstart, medication-safety, research-planner and technical-support evals run
  on faked networks or scripted models.

### Patch Changes

- 18a3880: `useTapToTalk` takes `beforeConnect`, a promise a tap awaits before it dials.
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
- 18a3880: A workflow eval now runs each `ctx.step` under the step's own retry policy, the
  same decision the replay engine makes. A thrown error is retried up to
  `maxAttempts`, a `FatalError` fails at once, and a `Retry-After` is waited out
  under `maxWaits` without spending an attempt. `stepInfo()` reports the real
  attempt, so a body is measured on its primary branch rather than always on its
  last-attempt one.
  
  `EvalWorkflowRun.steps` (type `EvalStepAttempts`) records each step's attempts
  and the failures it retried. `EvalWorkflowsOptions.retries: false` runs every
  step once, as before. `retryDelays` chooses whether a backoff is skipped
  (`"record"`) or really waited out (`"wait"`); `describeWorkflowEval` waits in a
  live run and skips in a scripted one.
  
  The workflow templates' eval headers drop the "no per-step retry" caveat, and
  `link-digest-workflow`'s eval no longer re-runs the whole workflow by hand on a
  malformed model reply.
- 18a3880: A `Dialog` now lists its states: `dialog.states` gives each state's path,
  whether it is a leaf or final, its effective instruction (its own or the deepest
  containing state's), and for a spec-form dialog the state's own declaration. It
  works for both the spec form and the machine form.
  
  A spec-form dialog that declares an instruction anywhere now throws at
  declaration if a non-final leaf state has no effective instruction, since a
  gated tool refused there gives the model no recovery text. Give the state an
  `instruction` (or give one to a state containing it), or mark it `final: true`.
  
  `expectDialogInstructed(dialog)` on `@alexkroman1/aai/testing` (and
  `@alexkroman1/aai-runtime/testing`) checks the same rule for either form, and
  also fails a dialog that declares no instruction at all.
  
  The emergency-dispatch and roadside-assistance templates audit their dialogs
  through `dialog.states` instead of walking the spec by hand.
- 9727c63: A LIVE `describeWorkflowEval` suite now publishes the real AssemblyAI speech
  synthesizer when it is given no `speech`, so a workflow whose step calls
  `stepSpeak` really speaks in a live eval (a wrong voice id now fails there). It
  is loaded lazily, keeping `ws` out of the `/eval/vitest` module graph. A suite's
  own `speech` and a case's `installStubSpeech` still replace it, and a SCRIPTED
  suite keeps the fail-by-name default. `spoken-summary-workflow`'s live case now
  checks for audible audio. Closes #1874.
- 01919cf: `stubGenerate` and `stubDelegate` routes may answer a promise, which holds that
  call open until it settles, and both fakes report `peakInFlight` — the most
  calls in flight at once, counted from the call to its settling. A spec can now
  assert that a tool fans its runs out concurrently with
  `expect(desk.peakInFlight).toBe(3)` instead of wrapping the fake's `delegate` in
  a counter and casting it back to `DelegateFn`. A route function that throws now
  rejects the call on `stubGenerate` too, as it already did on `stubDelegate`.
- e3d117d: `@alexkroman1/aai/step` now exports `uploadCovers`, `uploadStoredBytes` and
  `uploadMissingBytes`: pure helpers over an upload's `size`, `complete` and
  `ranges` that answer whether a window is stored, how many bytes have landed, and
  how far a window is from being stored. `stepReadUpload`'s clamp and the parts
  uploader's resume use the same rule, so a readiness check written with
  `uploadCovers` cannot disagree with the read. The `transcription-workflow`
  template drops its own copies (`segmentStored`, `storedBytes`,
  `bytesUntilStored`) in favour of them.

## 0.5.0

History before the `0.x` reset lives in git.

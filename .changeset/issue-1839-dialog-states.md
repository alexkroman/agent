---
"@alexkroman1/aai": minor
"@alexkroman1/aai-runtime": minor
"aai-templates": patch
---

A `Dialog` now lists its states: `dialog.states` gives each state's path,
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

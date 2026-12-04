---
"@alexkroman1/aai": patch
---

Add `scriptedRandom(draws)` to `@alexkroman1/aai/testing` (re-exported from
`@alexkroman1/aai-runtime/testing`): a `RandomSource` that yields chosen
`{ of, is }` outcomes (die faces, list indices) or floats in order, producing
the midpoint float `randomInt` floors back to the outcome. It throws when the
script runs out, when an outcome is out of range, and when a `randomInt(n)`
consumes a draw scripted for a different `of`; `.remaining` lets a spec assert
every draw was used. `tabletop-rpg-agent`'s spec uses it in place of its
hand-inverted `dice()` and `rolling()` helpers.

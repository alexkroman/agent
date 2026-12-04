---
"@alexkroman1/aai-cli": patch
---

Template tool and workflow schemas now refuse bad input instead of accepting it:

- `document-redline-workflow`: `brief` and `source.text` trim before they count
  (`brief` uses `MIN_BRIEF_CHARS`), so a whitespace-only brief or draft is a 400
  at `start()`, not a run that is created and then failed. The step guards stay
  as defense in depth.
- `pizza-ordering-agent`: `add_pizza` and `update_pizza` refuse an off-menu
  topping with the real topping list and leave the cart unchanged. The invented
  $1.00 fallback price is gone.
- `push-to-talk-agent`: `save_note` trims before it counts, so a blank note is
  refused instead of saved as "".
- `text-adventure-agent`: `game_state_score` takes only a whole, positive number
  of points.
- `kitchen-coach-agent`: `scale_amount`'s `say` makes the unit agree with the
  amount ("1 and a quarter cups", "half a cup", "three quarters of a teaspoon",
  "450 g"). The unit is now passed in the singular.

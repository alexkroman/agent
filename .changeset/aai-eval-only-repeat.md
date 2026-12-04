---
"@alexkroman1/aai-cli": patch
---

`aai eval` takes `--only <pattern>` (run only the cases whose name contains it,
case-insensitively) and `--repeat <n>` (run each case n times and report the
spread), so iterating on a few failing cases no longer means bypassing the CLI.
They set `AAI_EVAL_ONLY` and `AAI_EVAL_REPEAT` for the eval run, which
`describeEval` already honours; a `--repeat` that is not a whole number from 1
to 100 fails as `bad_repeat` before anything runs.

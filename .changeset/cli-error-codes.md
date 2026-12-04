---
"@alexkroman1/aai-cli": patch
---

Every `--json` failure now reports a `code` from one catalogue
(`CLI_ERROR_CODES` in `_output.ts`, which `fail()` and `CliError` are typed
against). User-facing errors that used to surface as a hint-less
`command_failed` now carry their own code and a recovery hint: `no_agent`,
`no_deployment` (now the same code on every path), `project_exists` from
`aai init`, `nothing_to_push`, `invalid_dir`, `invalid_project_config`,
`untrusted_server`, `unknown_template`, `templates_missing`, `invalid_agent`,
`invalid_json` and `not_built`.

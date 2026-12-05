---
"@alexkroman1/aai-runtime": minor
"@alexkroman1/aai-cli": minor
---

Self-hosted runtime tables are now private by default, and can live in their own
schema.

- **Every `aai_*` table the runtime creates gets row-level security, with no
  policies.** Previously they sat in `public` with no RLS, so on Supabase the
  anon key could read and write session transcripts and workflow runs through
  PostgREST. The table owner, which is the role the runtime connects as, is
  unaffected. A table owned by another role (one your own migration created) is
  left alone. **If you granted these tables to a role that does not own them,
  that role now sees no rows**; add a policy for it.
- **`AAI_DB_SCHEMA=<name>`**, set beside `DATABASE_URL`, puts the tables in that
  schema. The boot creates the schema if it is missing, and every connection the
  runtime opens pins its `search_path` to it. `public` stays the default:
  setting the variable on a deployment that already has data starts from empty
  tables until you move the old ones (`alter table … set schema`). An invalid
  name stops the boot instead of falling back to `public`.
- `ensureSessionStateSchema` and `ensureWorkflowJournalSchema` take an optional
  `schema`, and `createPostgresDb` takes an optional `searchPath`.

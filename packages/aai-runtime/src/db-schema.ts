// Copyright 2026 the AAI authors. MIT license.
/**
 * WHERE in a self-hosted `DATABASE_URL` this runtime keeps its own `aai_*`
 * tables, and the row-level security every one of them is created with.
 *
 * ## Why this exists
 *
 * The runtime used to create its tables (session state, the run journal, the
 * key index, upload records) in whatever schema the connection's `search_path`
 * named first — `public`, on every stock database — with no row-level
 * security. On Supabase that is the schema PostgREST serves, and `public`
 * carries default privileges granting `anon` and `authenticated` every table
 * the `postgres` role creates, so anyone holding the project's anon key could
 * read, write and truncate a deployment's session transcripts and runs over
 * HTTP. An app had to ship its own migration looping over `aai\_%` to enable
 * RLS, which covered only the tables that existed when it ran.
 *
 * Two fixes, independent of each other:
 *
 * - **Every `create table` the runtime issues is followed by
 *   {@link rowLevelSecurityDdl}** for that table — derived from the statement
 *   list by {@link withRowLevelSecurity}, so a table added to a DDL list later
 *   is covered without anybody remembering to. RLS with NO policies denies
 *   every role except the table's owner, superusers and `BYPASSRLS` roles
 *   (Postgres: "table owners normally bypass row security as well"; only
 *   `FORCE ROW LEVEL SECURITY` subjects the owner), and the runtime connects as
 *   the role that created the tables, so it is unaffected.
 * - **`AAI_DB_SCHEMA` moves the tables out of `public`** ({@link DB_SCHEMA_ENV}):
 *   the boot DDL creates the schema and its tables there, and every pool the
 *   runtime opens on `DATABASE_URL` pins `search_path` to it, so the runtime's
 *   unqualified SQL resolves there and only there.
 *
 * **`public` stays the default.** Moving an existing deployment's tables would
 * orphan its sessions and runs on upgrade: the new schema would be empty and
 * the old rows unreachable. An operator opts in, on a fresh database or after
 * moving the tables themselves (`alter table … set schema`).
 *
 * @module
 */

/**
 * The environment variable naming the schema, read from the same env as
 * `DATABASE_URL` (a project's `.env`, or the `env` handed to
 * `createAgentServer`).
 *
 * @internal
 */
export const DB_SCHEMA_ENV = "AAI_DB_SCHEMA";

/**
 * What a schema name may be: a lowercase, unquoted Postgres identifier.
 *
 * Narrower than Postgres allows, on purpose. The name is spliced into DDL and
 * into a connection's startup `search_path`, and the two must agree on case;
 * an unquoted lowercase identifier is the one spelling both read the same, and
 * the rule leaves no character that needs escaping anywhere it lands. 63 is
 * `NAMEDATALEN - 1`.
 */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Validate a schema name, answering `undefined` for "the default".
 *
 * Unset, blank and `public` all mean the default — no schema created, no
 * `search_path` pinned — so `AAI_DB_SCHEMA=public` behaves exactly as it did
 * before the variable existed. Anything else must be a {@link SCHEMA_NAME}, and
 * a name that is not one THROWS: a typo must not fall back to `public`, which
 * is the exposure this variable exists to avoid.
 *
 * @internal
 */
export function validateDbSchema(schema: string | undefined): string | undefined {
  const name = schema?.trim();
  if (!name || name === "public") return undefined;
  if (!SCHEMA_NAME.test(name)) {
    throw new Error(
      `${DB_SCHEMA_ENV}=${JSON.stringify(schema)} is not a usable schema name: use lowercase ` +
        "letters, digits and underscores, starting with a letter or underscore (at most 63).",
    );
  }
  return name;
}

/**
 * The schema an env asks for — {@link validateDbSchema} over
 * {@link DB_SCHEMA_ENV}.
 *
 * @internal
 */
export function resolveDbSchema(
  env: Readonly<Record<string, string | undefined>> | undefined,
): string | undefined {
  return validateDbSchema(env?.[DB_SCHEMA_ENV]);
}

/**
 * `name` qualified by `schema`, or bare without one.
 *
 * @internal
 */
export function qualifyTable(name: string, schema?: string): string {
  return schema ? `"${schema}".${name}` : name;
}

/**
 * Create `schema` if it is missing — and ONLY if it is missing.
 *
 * Not `create schema if not exists`: Postgres checks the database-level
 * `CREATE` privilege before it looks for the schema, so that statement fails
 * for a role that may not create schemas even when an operator already made
 * this one for it. The catalog read first lets such a role boot.
 *
 * @internal
 */
export function createSchemaDdl(schema: string): string {
  return `do $$ begin
  if not exists (select 1 from pg_namespace where nspname = '${schema}') then
    create schema "${schema}";
  end if;
end $$`;
}

/**
 * Enable row-level security on `table` (already qualified, or resolved by
 * `search_path`), with no policies: only its owner and roles that bypass RLS
 * can then touch it.
 *
 * Guarded twice, so it is safe on every boot:
 *
 * - **Only when it is not already enabled.** `alter table … enable row level
 *   security` takes an `ACCESS EXCLUSIVE` lock, and the lazily-created tables
 *   run this on the live pool at a process's first use — an unconditional
 *   alter would queue behind every open transaction on the table.
 * - **Only when this role OWNS the table** (`pg_has_role(relowner, 'USAGE')`,
 *   which is what `alter table` itself checks). A deployment whose tables a
 *   migration created under another role keeps booting instead of failing on
 *   "must be owner", and keeps the access that migration chose.
 *
 * @internal
 */
export function rowLevelSecurityDdl(table: string): string {
  const literal = table.replaceAll("'", "''");
  return `do $$ begin
  if exists (
    select 1 from pg_class
    where oid = to_regclass('${literal}')
      and not relrowsecurity
      and pg_has_role(relowner, 'USAGE')
  ) then
    alter table ${table} enable row level security;
  end if;
end $$`;
}

/** The table a `create table if not exists <name> (` statement names, if it is one. */
const CREATE_TABLE = /^\s*create table if not exists\s+((?:"[^"]+"\.)?[a-z_][a-z0-9_]*)\s*\(/i;

/**
 * `statements`, with the {@link rowLevelSecurityDdl} for every table they
 * create appended after the last one.
 *
 * DERIVED from the statements rather than listed beside them, which is the
 * point: a table added to a DDL list is covered by the same edit that adds it.
 * After the whole batch rather than after each create, so an `alter` that adds
 * a column still runs before anything locks the table.
 *
 * @internal
 */
export function withRowLevelSecurity(statements: readonly string[]): string[] {
  const tables = statements.flatMap((statement) => {
    const table = CREATE_TABLE.exec(statement)?.[1];
    return table === undefined ? [] : [table];
  });
  return [...statements, ...tables.map(rowLevelSecurityDdl)];
}

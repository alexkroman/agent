// Copyright 2026 the AAI authors. MIT license.
/**
 * The schema knob and the row-level security every runtime table is created
 * with — the decidable half. That Postgres really denies a non-owner and
 * really lets the owner through is a claim about a catalog, and lives in
 * `server/db-schema.scenario.test.ts` over a real database.
 */

import { describe, expect, test } from "vitest";
import {
  createSchemaDdl,
  DB_SCHEMA_ENV,
  qualifyTable,
  resolveDbSchema,
  rowLevelSecurityDdl,
  validateDbSchema,
  withRowLevelSecurity,
} from "./db-schema.ts";
import { sessionStateDdl } from "./session-state/backends/postgres.ts";
import { workflowJournalDdl } from "./workflow/journal/schema.ts";

/** Every table a `create table if not exists` in `statements` names. */
function createdTables(statements: readonly string[]): string[] {
  return statements.flatMap((s) => {
    const match = /create table if not exists\s+(\S+)\s*\(/i.exec(s);
    return match?.[1] === undefined ? [] : [match[1]];
  });
}

/** Every table an RLS statement in `statements` enables it on. */
function securedTables(statements: readonly string[]): string[] {
  return statements.flatMap((s) => {
    const match = /alter table (\S+) enable row level security/.exec(s);
    return match?.[1] === undefined ? [] : [match[1]];
  });
}

describe("validateDbSchema", () => {
  test("unset, blank and `public` all mean the default", () => {
    expect(validateDbSchema(undefined)).toBeUndefined();
    expect(validateDbSchema("")).toBeUndefined();
    expect(validateDbSchema("   ")).toBeUndefined();
    expect(validateDbSchema("public")).toBeUndefined();
  });

  test("a lowercase identifier is taken, trimmed", () => {
    expect(validateDbSchema("aai")).toBe("aai");
    expect(validateDbSchema(" aai_private ")).toBe("aai_private");
    expect(validateDbSchema("_x9")).toBe("_x9");
  });

  test.each(["Aai", "9aai", "aai-private", 'aai"; drop table x; --', "aai.x", "a".repeat(64)])(
    "%j is REFUSED, naming the variable, rather than falling back to public",
    (name) => {
      expect(() => validateDbSchema(name)).toThrow(DB_SCHEMA_ENV);
    },
  );

  test("63 characters is the longest name Postgres keeps", () => {
    expect(validateDbSchema("a".repeat(63))).toBe("a".repeat(63));
  });

  test("resolveDbSchema reads the variable off an env", () => {
    expect(resolveDbSchema({ [DB_SCHEMA_ENV]: "aai" })).toBe("aai");
    expect(resolveDbSchema({ DATABASE_URL: "postgres://x" })).toBeUndefined();
    expect(resolveDbSchema(undefined)).toBeUndefined();
  });
});

describe("the DDL pieces", () => {
  test("qualifyTable quotes the schema and leaves a bare name bare", () => {
    expect(qualifyTable("aai_x", "aai")).toBe('"aai".aai_x');
    expect(qualifyTable("aai_x")).toBe("aai_x");
  });

  test("the schema is created only when the catalog lacks it", () => {
    const ddl = createSchemaDdl("aai");
    // A role that may not CREATE on the database must still boot against a
    // schema an operator made for it, so the plain `if not exists` form —
    // which checks the privilege first — is not what is issued.
    expect(ddl).toContain("from pg_namespace where nspname = 'aai'");
    expect(ddl).toContain('create schema "aai"');
    expect(ddl).not.toMatch(/create schema if not exists/);
  });

  test("RLS is enabled only by the OWNER and only when it is not on yet", () => {
    const ddl = rowLevelSecurityDdl('"aai".aai_x');
    expect(ddl).toContain(`to_regclass('"aai".aai_x')`);
    expect(ddl).toContain("not relrowsecurity");
    expect(ddl).toContain("pg_has_role(relowner, 'USAGE')");
    expect(ddl).toContain('alter table "aai".aai_x enable row level security');
    // No policy is created: none means only the owner (and BYPASSRLS) reads.
    expect(ddl).not.toMatch(/create policy/i);
    // FORCE would subject the owner too, and the runtime IS the owner.
    expect(ddl).not.toMatch(/force row level security/i);
  });

  test("withRowLevelSecurity covers every table the statements create, after all of them", () => {
    const statements = [
      "create table if not exists a (x int)",
      "alter table a add column if not exists y int",
      'create table if not exists "s".b (x int)',
      "create index if not exists b_x on b (x)",
    ];
    const secured = withRowLevelSecurity(statements);
    expect(secured.slice(0, statements.length)).toEqual(statements);
    expect(securedTables(secured)).toEqual(["a", '"s".b']);
  });
});

/**
 * The property the issue asked for: a table added to a DDL list later is
 * covered by the same edit. Derived, so this holds for any table either list
 * grows — the floors stop a parser that matched nothing from agreeing with an
 * empty list.
 */
describe.each([
  ["session state", sessionStateDdl, 3],
  ["workflow journal", workflowJournalDdl, 7],
] as const)("%s DDL", (_name, ddl, floor) => {
  test("every table it creates gets row-level security, unqualified", () => {
    const statements = ddl();
    const created = createdTables(statements);
    expect(created.length).toBeGreaterThanOrEqual(floor);
    expect(securedTables(statements)).toEqual(created);
    // No schema asked for, none created: an existing deployment's tables stay
    // exactly where they are.
    expect(statements.join("\n")).not.toMatch(/create schema/);
  });

  test("with a schema, the schema comes FIRST and every table is in it, secured", () => {
    const statements = ddl("aai");
    expect(statements[0]).toBe(createSchemaDdl("aai"));
    const created = createdTables(statements);
    expect(created.length).toBeGreaterThanOrEqual(floor);
    for (const table of created) expect(table).toMatch(/^"aai"\.aai_/);
    expect(securedTables(statements)).toEqual(created);
  });

  test("`rowLevelSecurity: false` leaves it off, for a caller granting a non-owner", () => {
    expect(securedTables(ddl(undefined, { rowLevelSecurity: false }))).toEqual([]);
  });
});

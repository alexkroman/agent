// Copyright 2026 the AAI authors. MIT license.
/**
 * Retention: a run's progress rows go WITH the run.
 *
 * `aai_platform.sweep_terminal_workflow_runs` deletes a terminal run's children
 * table by table — there is no cascade from `workflow_runs` to lean on — so a
 * child table it does not name is kept forever. The function is redefined by
 * whole-body `create or replace`, so the definition that ships is the LAST one in
 * migration order, and a later redefinition copied from an older body would
 * silently drop these arms. Static, because the scenario tier's throwaway
 * database builds the tables and not the functions.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

const dir = path.resolve(import.meta.dirname, "../../../../supabase/migrations");

function latestSweepBody(): string {
  const opener = "create or replace function aai_platform.sweep_terminal_workflow_runs(";
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  let body = "";
  for (const file of files) {
    const sql = readFileSync(path.join(dir, file), "utf-8").replace(/--.*$/gm, "");
    const at = sql.lastIndexOf(opener);
    if (at === -1) continue;
    const end = sql.indexOf("$fn$;", at);
    body = sql.slice(at, end === -1 ? undefined : end);
  }
  return body;
}

test("the shipped run sweep deletes both progress tables with the run", () => {
  const body = latestSweepBody();
  // A floor, so an opener that stopped matching cannot pass vacuously.
  expect(body).toContain("delete from aai_platform.workflow_runs");
  for (const table of ["workflow_progress", "workflow_progress_tails"]) {
    expect.soft(body, table).toMatch(new RegExp(`delete from aai_platform\\.${table}\\b`));
  }
});

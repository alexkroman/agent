// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />
/**
 * Guards the Claude Code hooks in `.claude/settings.json`.
 *
 * Claude Code hands a hook its tool call as JSON on STDIN; it sets no
 * `$TOOL_INPUT` variable. Hooks that matched on `$TOOL_INPUT` tested an empty
 * string and never fired — the pnpm-lock.yaml block, the check:local reminder
 * and the missing-changeset warning all reported nothing while checking
 * nothing. So this spec fails on any `$TOOL_INPUT` in the settings, and on a
 * hook command that names a `.claude/hooks/` script that does not exist (a
 * missing script is a hook that errors and is ignored).
 */

import { describe, expect, test } from "vitest";
import { sole } from "./_gate-support.ts";

const settings =
  sole(
    import.meta.glob<string>("../../../.claude/settings.json", {
      query: "?raw",
      import: "default",
      eager: true,
    }),
  ) ?? "";

const hookScripts = Object.keys(
  import.meta.glob("../../../.claude/hooks/*.sh", { query: "?raw", import: "default" }),
).map((key) => key.slice(key.lastIndexOf("/") + 1));

type HookEntry = { matcher?: string; hooks?: { command?: string }[] };

/** Every hook command in a settings document, whatever event it is under. */
function hookCommands(text: string): string[] {
  const parsed = JSON.parse(text) as { hooks?: Record<string, HookEntry[]> };
  return Object.values(parsed.hooks ?? {}).flatMap((entries) =>
    entries.flatMap((entry) => (entry.hooks ?? []).map((hook) => hook.command ?? "")),
  );
}

/** Commands that read the never-set `$TOOL_INPUT` variable. */
const readsToolInputVar = (commands: string[]) =>
  commands.filter((command) => /\$\{?TOOL_INPUT\b/.test(command));

/** `.claude/hooks/<name>.sh` scripts a command names that are not in `present`. */
const missingScripts = (commands: string[], present: string[]) =>
  commands.flatMap((command) =>
    [...command.matchAll(/\.claude\/hooks\/([\w.-]+\.sh)/g)]
      .map((m) => m[1] ?? "")
      .filter((name) => !present.includes(name)),
  );

describe("claude-hooks gate", () => {
  test("reads the real settings and hook scripts", () => {
    expect(settings).toContain('"hooks"');
    expect(hookScripts).toContain("guard-lockfile.sh");
    expect(hookCommands(settings).length).toBeGreaterThan(0);
  });

  test("no hook reads $TOOL_INPUT", () => {
    expect(readsToolInputVar(hookCommands(settings))).toEqual([]);
  });

  test("every .claude/hooks script a hook names exists", () => {
    expect(missingScripts(hookCommands(settings), hookScripts)).toEqual([]);
  });

  test("the pnpm-lock.yaml guard covers both Edit and Write", () => {
    const parsed = JSON.parse(settings) as { hooks: { PreToolUse: HookEntry[] } };
    const guarded = parsed.hooks.PreToolUse.filter((entry) =>
      (entry.hooks ?? []).some((hook) => hook.command?.includes("guard-lockfile.sh")),
    ).flatMap((entry) => (entry.matcher ?? "").split("|"));
    expect(guarded).toEqual(expect.arrayContaining(["Edit", "Write"]));
  });

  test("the checks catch what they are for and spare their twins", () => {
    const sample = (command: string) =>
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ command }] }] } });
    // The shape that shipped, and the braced spelling of it.
    expect(readsToolInputVar(hookCommands(sample(`echo "$TOOL_INPUT" | grep -q x`)))).toHaveLength(
      1,
    );
    expect(
      readsToolInputVar(hookCommands(sample(["echo $", "{TOOL_INPUT}"].join("")))),
    ).toHaveLength(1);
    expect(readsToolInputVar(hookCommands(sample("jq -r .tool_input.command")))).toEqual([]);

    const named = hookCommands(sample("$CLAUDE_PROJECT_DIR/.claude/hooks/nope.sh"));
    expect(missingScripts(named, hookScripts)).toEqual(["nope.sh"]);
    const real = hookCommands(sample("$CLAUDE_PROJECT_DIR/.claude/hooks/guard-lockfile.sh"));
    expect(missingScripts(real, hookScripts)).toEqual([]);
  });
});

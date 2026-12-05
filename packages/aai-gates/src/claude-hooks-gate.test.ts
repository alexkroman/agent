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
 *
 * It also fails on a SessionStart hook that runs `pnpm`, `npx`, `node` or
 * `turbo` without going through `session-deps.sh` (#2000): sibling
 * SessionStart hooks do not see the Node `session-start.sh` provisions, so a
 * direct call quietly runs on the image's older Node — filed five times. It
 * fails on a SECOND SessionStart hook too: Claude Code runs an event's matching
 * hooks in parallel, so provisioning, install and build as sibling hooks raced
 * and the build quietly left no `dist` (#2026); `session-setup.sh` runs them in
 * order from one hook. And a
 * Bash hook must classify its command through `claude-hook-command.mjs`, never
 * grep the raw string, which fired on text that only MENTIONED `git commit`
 * (#2017).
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

/**
 * SessionStart hook commands, counted across every entry. More than one runs in
 * PARALLEL, which is the race `session-setup.sh` exists to remove.
 */
function sessionStartCommands(text: string): string[] {
  const parsed = JSON.parse(text) as { hooks?: { SessionStart?: HookEntry[] } };
  return (parsed.hooks?.SessionStart ?? []).flatMap((entry) =>
    (entry.hooks ?? []).map((hook) => hook.command ?? ""),
  );
}

/** SessionStart commands that run a Node tool without going through `session-deps.sh`. */
function bypassesSessionDeps(text: string): string[] {
  const parsed = JSON.parse(text) as { hooks?: { SessionStart?: HookEntry[] } };
  return (parsed.hooks?.SessionStart ?? [])
    .flatMap((entry) => (entry.hooks ?? []).map((hook) => hook.command ?? ""))
    .filter((command) => !command.includes(".claude/hooks/session-start.sh"))
    .filter((command) => /(^|[\s;&|(])(pnpm|npx|node|turbo)(\s|$)/.test(command))
    .filter((command) => !command.includes(".claude/hooks/session-deps.sh"));
}

const hookSources = import.meta.glob<string>("../../../.claude/hooks/*.sh", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** Hook scripts that grep a raw `git commit`/`git push`/`pulls` pattern instead of classifying. */
const grepsRawCommand = (sources: Record<string, string>) =>
  Object.entries(sources)
    .filter(([, source]) => /grep[^\n]*(commit|push|\/pulls)/.test(source))
    .map(([key]) => key.slice(key.lastIndexOf("/") + 1));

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

  test("every SessionStart hook runs Node tools through session-deps.sh", () => {
    expect(bypassesSessionDeps(settings)).toEqual([]);
    const sample = (command: string) =>
      JSON.stringify({ hooks: { SessionStart: [{ matcher: "", hooks: [{ command }] }] } });
    // The shape that shipped, beside its routed twin and the provisioner itself.
    expect(bypassesSessionDeps(sample("[ a != b ] || npx lefthook install --force"))).toHaveLength(
      1,
    );
    expect(bypassesSessionDeps(sample("pnpm install --frozen-lockfile"))).toHaveLength(1);
    expect(
      bypassesSessionDeps(sample("$CLAUDE_PROJECT_DIR/.claude/hooks/session-deps.sh lefthook")),
    ).toEqual([]);
    expect(
      bypassesSessionDeps(sample("$CLAUDE_PROJECT_DIR/.claude/hooks/session-start.sh")),
    ).toEqual([]);
  });

  test("SessionStart is one hook, so its steps run in order", () => {
    expect(sessionStartCommands(settings)).toEqual([
      "$CLAUDE_PROJECT_DIR/.claude/hooks/session-setup.sh",
    ]);
    // The shape that raced (#2026): sibling hooks, which Claude Code runs at once.
    const siblings = JSON.stringify({
      hooks: {
        SessionStart: [
          {
            matcher: "",
            hooks: [{ command: "a/session-start.sh" }, { command: "a/session-deps.sh build" }],
          },
        ],
      },
    });
    expect(sessionStartCommands(siblings)).toHaveLength(2);
  });

  test("session-setup.sh runs provisioning, install and build in that order", () => {
    const setup = hookSources["../../../.claude/hooks/session-setup.sh"] ?? "";
    const at = (needle: string) => setup.indexOf(needle);
    expect(at('session-start.sh"')).toBeGreaterThan(0);
    expect(at('session-deps.sh" install')).toBeGreaterThan(at('session-start.sh"'));
    expect(at('session-deps.sh" build')).toBeGreaterThan(at('session-deps.sh" install'));
  });

  test("no hook script greps the raw command for git or PR calls", () => {
    expect(Object.keys(hookSources).length).toBeGreaterThan(0);
    expect(grepsRawCommand(hookSources)).toEqual([]);
    expect(
      grepsRawCommand({ "x/old.sh": `echo "$command" | grep -qE 'git (push|commit)'` }),
    ).toEqual(["old.sh"]);
    expect(grepsRawCommand({ "x/new.sh": `grep -q '^packages/'` })).toEqual([]);
  });
});

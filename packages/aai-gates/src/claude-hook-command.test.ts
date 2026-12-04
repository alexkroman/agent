// Copyright 2026 the AAI authors. MIT license.
/// <reference types="vite/client" />
/**
 * The Claude Code hooks decide what a Bash call RUNS through
 * `scripts/_hook-command.mjs` (pure, imported here as a real value). They used
 * to grep the raw command, so text that only MENTIONED `git commit` or a
 * `gh api …/pulls` write fired the reminders (#2017): each positive case below
 * sits beside the quoted twin that must not fire.
 */

import { describe, expect, test } from "vitest";
import { sole } from "./_gate-support.ts";

type Kinds = { commit: boolean; push: boolean; createsPr: boolean };

const { classifyCommand, simpleCommands } =
  sole(
    import.meta.glob<{
      classifyCommand: (command: string) => Kinds;
      simpleCommands: (command: string) => string[][];
    }>("../../../scripts/_hook-command.mjs", { eager: true }),
  ) ?? {};

const kinds = (command: string) => classifyCommand?.(command);
const none: Kinds = { commit: false, push: false, createsPr: false };

describe("simpleCommands", () => {
  test("splits on the shell's separators and strips quotes and assignments", () => {
    expect(simpleCommands?.(`cd /x && FOO=1 git commit -m "a; b" | cat; ls\nnode -v`)).toEqual([
      ["cd", "/x"],
      ["git", "commit", "-m", "a; b"],
      ["cat"],
      ["ls"],
      ["node", "-v"],
    ]);
  });
});

describe("classifyCommand", () => {
  test("a git commit or push anywhere in the command fires", () => {
    expect(kinds("git commit -m x")).toEqual({ ...none, commit: true });
    expect(kinds("cd /repo && git add . && git commit -m 'x'")).toEqual({ ...none, commit: true });
    expect(kinds("git -C /repo push -u origin b")).toEqual({ ...none, push: true });
    expect(kinds("git commit -m x && git push")).toEqual({ ...none, commit: true, push: true });
  });

  test("a command that only MENTIONS git commit or push does not", () => {
    expect(kinds(`echo "git commit"`)).toEqual(none);
    expect(kinds(`gh api repos/o/r/issues -f body='run git push first'`)).toEqual(none);
    expect(kinds("git log --grep=commit")).toEqual(none);
    expect(kinds("grep -rn 'git push' docs")).toEqual(none);
  });

  test("a gh api write to repos/o/r/pulls opens a PR", () => {
    expect(kinds("gh api repos/o/r/pulls -f title=t -f head=b")).toEqual({
      ...none,
      createsPr: true,
    });
    expect(kinds("gh api -X POST /repos/o/r/pulls --input body.json")).toEqual({
      ...none,
      createsPr: true,
    });
  });

  test("a heredoc body is text: an apostrophe in it hides no later command", () => {
    // The shape that opened this matcher's own PR and fired no reminder.
    const heredoc = "cat > /tmp/b.md <<'EOF'\nit's a body; git commit\nEOF\n";
    expect(kinds(`${heredoc}gh api repos/o/r/pulls -f title=t -F body=@/tmp/b.md`)).toEqual({
      ...none,
      createsPr: true,
    });
    expect(kinds(heredoc)).toEqual(none);
    expect(kinds("cat <<-EOF\n\tgit push\n\tEOF\ngit commit -m x")).toEqual({
      ...none,
      commit: true,
    });
  });

  test("a read, a deeper path, or an echo of the call does not", () => {
    expect(kinds("gh api repos/o/r/pulls")).toEqual(none);
    expect(kinds("gh api -X GET repos/o/r/pulls -f state=open")).toEqual(none);
    expect(kinds("gh api repos/o/r/pulls/7/comments -f body=x")).toEqual(none);
    expect(kinds(`echo 'gh api repos/o/r/pulls -f title=t'`)).toEqual(none);
  });
});

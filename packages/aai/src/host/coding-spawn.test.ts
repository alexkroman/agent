// Copyright 2026 the AAI authors. MIT license.
/**
 * The capped runner, driven against a FAKE child process.
 *
 * Its three properties — a kept TAIL rather than a kept head, a killed child
 * that RESOLVES so the caller decides the shape, and a spawn failure that
 * rejects — are properties of how the child is handled rather than of any
 * command, so they are asserted here, in memory, where a test can emit 500
 * bytes against a 20-byte cap or an ENOENT on demand. Same shape and same
 * argument as `ffmpeg.test.ts` beside it.
 *
 * What needs a REAL process is whether the whole thing composes — the `bash`
 * tool over it, an exit code, a deadline that really fires — and that is
 * `coding-spawn.scenario.test.ts`.
 */

import { describe, expect, onTestFinished, test, vi } from "vitest";
import {
  cappedProcess,
  EXIT_DRAIN_MS,
  KILL_GRACE_MS,
  keepTail,
  outputWithKillNote,
  runCapped,
} from "./coding-spawn.ts";

/**
 * A child the test drives: two output emitters and the events `runCapped`
 * listens for — the structural `CappedChild`, handed in through the module's
 * `cappedProcess.spawn` seam, so it needs no cast.
 */
function installChild() {
  const data = new Map<string, (chunk: Buffer) => void>();
  const events = new Map<string, (...args: unknown[]) => void>();
  const kills: string[] = [];
  const destroyed: string[] = [];
  const stream = (name: string) => ({
    on(event: string, cb: (chunk: Buffer) => void) {
      if (event === "data") data.set(name, cb);
      return this;
    },
    destroy() {
      destroyed.push(name);
    },
  });
  // No `pid`: the runner then signals the child itself rather than a process
  // group, which is the only half a fake can observe.
  const child = {
    stdout: stream("stdout"),
    stderr: stream("stderr"),
    on<A extends unknown[]>(event: string, cb: (...args: A) => void) {
      // The test names the event and supplies its payload.
      events.set(event, (...args) => cb(...(args as A)));
      return child;
    },
    kill(signal: string) {
      kills.push(signal);
      return true;
    },
  };
  const spawn = vi.spyOn(cappedProcess, "spawn").mockImplementation(() => child);
  return {
    /** The latest spawn, as `{ cmd, args, options }`. */
    get call() {
      const last = spawn.mock.lastCall;
      return last && { cmd: last[0], args: last[1], options: last[2] };
    },
    kills,
    destroyed,
    emit: (name: "stdout" | "stderr", text: string) => data.get(name)?.(Buffer.from(text)),
    exit: (exitCode: number | null, signal: string | null = null) =>
      events.get("exit")?.(exitCode, signal),
    close: (exitCode: number | null, signal: string | null = null) =>
      events.get("close")?.(exitCode, signal),
    fail: (err: Error) => events.get("error")?.(err),
  };
}

describe("runCapped", () => {
  test("passes the caller's cwd, env and deadline through to the child", async () => {
    const child = installChild();
    const run = runCapped("bash", ["-c", "true"], {
      cwd: "/work",
      env: { PATH: "/usr/bin" },
      timeoutMs: 5000,
      cap: 100,
    });
    child.close(0);
    await run;
    expect(child.call).toMatchObject({
      cmd: "bash",
      args: ["-c", "true"],
      options: {
        cwd: "/work",
        env: { PATH: "/usr/bin" },
        // Its own process group on POSIX, so the deadline can reach
        // grandchildren — see `runCapped`'s doc.
        detached: process.platform !== "win32",
        // Never a pipe: an open stdin the parent never writes lets a child
        // like a bare `cat` block until the deadline instead of seeing EOF.
        stdio: ["ignore", "pipe", "pipe"],
      },
    });
    // The deadline is the runner's own timer, not Node's one-shot `timeout:`.
    expect(Object.hasOwn(child.call?.options ?? {}, "timeout")).toBe(false);
  });

  test("omits `env` entirely when the caller named none, rather than passing undefined", async () => {
    const child = installChild();
    const run = runCapped("bash", [], { cwd: "/work", timeoutMs: 10, cap: 10 });
    child.close(0);
    await run;
    // The child then inherits this process's environment, which is what the
    // option's default documents — `env: undefined` would hand it an empty one.
    expect(Object.hasOwn(child.call?.options ?? {}, "env")).toBe(false);
  });

  test("keeps the TAIL of each stream — the end is where a failure explains itself", async () => {
    const child = installChild();
    const run = runCapped("bash", [], { cwd: "/work", timeoutMs: 10, cap: 8 });
    child.emit("stdout", "0123456789");
    child.emit("stdout", "abcdef");
    child.emit("stderr", "boom, and then some more of it");
    child.close(0);
    const result = await run;
    // Capped on every append, so an earlier elision mark is itself part of
    // what the next cap counts — a tail is `cap` characters of output plus the
    // mark, never fewer than `cap`.
    expect(result.stdout).toBe("…89abcdef");
    expect(result.stderr).toBe("…re of it");
  });

  test("combineStreams interleaves stderr into stdout in ARRIVAL order", async () => {
    const child = installChild();
    const run = runCapped("bash", [], {
      cwd: "/work",
      timeoutMs: 10,
      cap: 100,
      combineStreams: true,
    });
    child.emit("stdout", "one\n");
    child.emit("stderr", "two\n");
    child.emit("stdout", "three\n");
    child.close(0);
    const result = await run;
    expect(result.stdout).toBe("one\ntwo\nthree\n");
    expect(result.stderr).toBe("");
  });

  test("a killed child RESOLVES with its signal", async () => {
    const child = installChild();
    const run = runCapped("bash", [], { cwd: "/work", timeoutMs: 10, cap: 100 });
    child.emit("stdout", "partial");
    child.close(null, "SIGTERM");
    // Resolving rather than rejecting is the decision: `bash` annotates the
    // kill onto its output where an npm install reports a failure, and both
    // read the same result.
    await expect(run).resolves.toMatchObject({
      exitCode: null,
      signal: "SIGTERM",
      stdout: "partial",
    });
  });

  test("the deadline sends SIGTERM, then SIGKILL after the grace period", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const child = installChild();
    const run = runCapped("bash", [], { cwd: "/work", timeoutMs: 100, cap: 100 });
    vi.advanceTimersByTime(100);
    expect(child.kills).toEqual(["SIGTERM"]);
    vi.advanceTimersByTime(KILL_GRACE_MS);
    expect(child.kills).toEqual(["SIGTERM", "SIGKILL"]);
    child.close(null, "SIGKILL");
    await expect(run).resolves.toMatchObject({ timedOut: true, signal: "SIGKILL" });
  });

  /**
   * A child that TRAPS SIGTERM and exits cleanly reports `signal: null` and
   * `exitCode: 0`, and it was still cut off — which is why `timedOut` is its
   * own field rather than read off `signal`.
   */
  test("a child that exits cleanly after the deadline is still reported as timed out", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const child = installChild();
    const run = runCapped("bash", [], { cwd: "/work", timeoutMs: 100, cap: 100 });
    vi.advanceTimersByTime(100);
    child.close(0, null);
    const result = await run;
    expect(result).toMatchObject({ exitCode: 0, signal: null, timedOut: true });
    expect(outputWithKillNote(result, 100)).toContain("[killed by SIGTERM after 100ms]");
  });

  test("an abort kills the child the way the deadline does, without claiming the deadline", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const child = installChild();
    const controller = new AbortController();
    const run = runCapped("bash", [], {
      cwd: "/work",
      timeoutMs: 60_000,
      cap: 100,
      signal: controller.signal,
    });
    controller.abort();
    expect(child.kills).toEqual(["SIGTERM"]);
    vi.advanceTimersByTime(KILL_GRACE_MS);
    expect(child.kills).toEqual(["SIGTERM", "SIGKILL"]);
    child.close(null, "SIGKILL");
    // `timedOut` stays the fact about this runner's own deadline; the caller
    // holding the signal knows it aborted.
    await expect(run).resolves.toMatchObject({ timedOut: false, signal: "SIGKILL" });
  });

  test("an already-aborted signal spawns nothing", async () => {
    const spawn = vi.spyOn(cappedProcess, "spawn");
    const result = await runCapped("bash", [], {
      cwd: "/work",
      timeoutMs: 1000,
      cap: 100,
      signal: AbortSignal.abort(),
    });
    expect(spawn).not.toHaveBeenCalled();
    expect(result).toEqual({
      exitCode: null,
      signal: null,
      timedOut: false,
      stdout: "",
      stderr: "",
    });
  });

  test("settles shortly after EXIT when something else still holds the pipes", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const child = installChild();
    const run = runCapped("bash", [], { cwd: "/work", timeoutMs: 60_000, cap: 100 });
    child.emit("stdout", "started\n");
    child.exit(0);
    vi.advanceTimersByTime(EXIT_DRAIN_MS);
    await expect(run).resolves.toMatchObject({ exitCode: 0, stdout: "started\n" });
    // No `close` ever came: the runner stopped reading pipes a background
    // job still holds, and killed nothing — `&` asked for it to keep running.
    expect(child.destroyed).toEqual(["stdout", "stderr"]);
    expect(child.kills).toEqual([]);
  });

  test("rejects only when the process could not be spawned at all", async () => {
    const child = installChild();
    const run = runCapped("nope", [], { cwd: "/work", timeoutMs: 10, cap: 10 });
    child.fail(new Error("spawn nope ENOENT"));
    await expect(run).rejects.toThrow(/ENOENT/);
  });
});

describe("keepTail", () => {
  test("marks the elision, so a truncated capture cannot read as the whole", () => {
    expect(keepTail("abcdef", 3)).toBe("…def");
    expect(keepTail("abc", 3)).toBe("abc");
    expect(keepTail("", 3)).toBe("");
  });
});

describe("outputWithKillNote", () => {
  const result = {
    exitCode: null,
    signal: null,
    timedOut: false,
    stdout: "out",
    stderr: "",
  } as const;

  test("annotates a kill, because a killed command otherwise reads as a quiet one", () => {
    expect(outputWithKillNote({ ...result, signal: "SIGKILL", timedOut: true }, 250)).toBe(
      "out\n[killed by SIGKILL after 250ms]",
    );
  });

  test("names a kill that was NOT the deadline without claiming it was", () => {
    expect(outputWithKillNote({ ...result, signal: "SIGKILL" }, 250)).toBe(
      "out\n[killed by SIGKILL]",
    );
  });

  test("leaves an ordinary result alone", () => {
    expect(outputWithKillNote(result, 250)).toBe("out");
  });
});

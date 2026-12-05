// Copyright 2026 the AAI authors. MIT license.
/**
 * Which tool's `execute` the current async context is running inside.
 *
 * `executeToolCall` runs every tool body under {@link runInToolScope}, so a
 * reader further down the same async chain — the eval network logging a
 * request — can say WHICH tool made it: "get_weather tried wttr.in", rather
 * than a bare host the author then has to trace back to a tool by hand.
 *
 * An `AsyncLocalStorage` rather than a module-level variable, because a turn
 * runs its tool calls concurrently: a variable set on entry names whichever
 * call started last, not the one whose request this is.
 *
 * @module
 */

import { AsyncLocalStorage } from "node:async_hooks";

const storage = new AsyncLocalStorage<string>();

/** Run `fn` as the body of the tool `name`. @internal */
export function runInToolScope<T>(name: string, fn: () => T): T {
  return storage.run(name, fn);
}

/** The tool whose body the caller is running inside, if any. @internal */
export function currentToolName(): string | undefined {
  return storage.getStore();
}

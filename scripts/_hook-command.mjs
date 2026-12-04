// Copyright 2026 the AAI authors. MIT license.
/**
 * What a Bash tool call RUNS, for the Claude Code hooks in `.claude/hooks/`.
 *
 * The hooks used to grep the raw command string, so a command that only
 * MENTIONED `git commit` or a `gh api …/pulls` write (an `echo` of a test
 * payload, a commit message, a heredoc) fired them too (#2017). This splits a
 * command into its simple commands — on `&&`, `||`, `;`, `|`, `&` and newlines,
 * outside quotes — and matches each one's PROGRAM and arguments, so text
 * inside a quoted argument is never read as a command.
 *
 * It is a matcher for reminders, not a shell parser: subshells, `$(…)` and
 * heredoc bodies are read as words. A missed exotic spelling costs a reminder;
 * a false match costs the reader's trust in every reminder, which is the
 * failure this module exists to remove.
 *
 * Imports nothing, so `aai-gates` imports it as a real value
 * (`claude-hook-command.test.ts`).
 */

/**
 * Split `command` into simple commands, each an array of words with quotes
 * removed. Leading `VAR=value` assignments are dropped, so a word list starts
 * with its program.
 *
 * @param {string} rawCommand
 * @returns {string[][]}
 */
export function simpleCommands(rawCommand) {
  const command = withoutHeredocBodies(rawCommand);
  /** @type {string[][]} */
  const commands = [];
  const state = { words: /** @type {string[]} */ ([]), word: "", inWord: false };
  const endWord = () => {
    if (state.inWord) state.words.push(state.word);
    state.word = "";
    state.inWord = false;
  };
  const endCommand = () => {
    endWord();
    const words = state.words;
    while (words.length > 0 && ASSIGNMENT.test(words[0] ?? "")) words.shift();
    if (words.length > 0) commands.push(words);
    state.words = [];
  };
  const append = (text) => {
    state.word += text;
    state.inWord = true;
  };

  let i = 0;
  while (i < command.length) {
    i = readChar(command, i, { append, endWord, endCommand });
  }
  endCommand();
  return commands;
}

/**
 * `command` with every heredoc BODY removed (the `<<EOF` operator line stays).
 * A body is text, not commands, and an apostrophe in it (`it's`) otherwise
 * opens a quote that swallows every command after the heredoc — which hid
 * the very `gh api …/pulls` call that opened this module's PR.
 *
 * @param {string} command
 * @returns {string}
 */
function withoutHeredocBodies(command) {
  const lines = command.split("\n");
  /** @type {string[]} */
  const kept = [];
  /** @type {{ word: string, strip: boolean }[]} */
  let pending = [];
  for (const line of lines) {
    const open = pending[0];
    if (open !== undefined) {
      if ((open.strip ? line.replace(/^\t+/, "") : line) === open.word) pending = pending.slice(1);
      continue;
    }
    kept.push(line);
    for (const m of line.matchAll(/<<(-?)\s*(['"]?)([A-Za-z_][\w-]*)\2/g)) {
      pending.push({ word: m[3] ?? "", strip: m[1] === "-" });
    }
  }
  return kept.join("\n");
}

/**
 * Consume the character (or quoted run, or escape) at `i`, and answer the next
 * index.
 *
 * @param {string} command
 * @param {number} i
 * @param {{ append: (text: string) => void, endWord: () => void, endCommand: () => void }} sink
 * @returns {number}
 */
function readChar(command, i, sink) {
  const ch = command[i] ?? "";
  if (ch === "'" || ch === '"') {
    const [text, next] = readQuoted(command, i + 1, ch);
    sink.append(text);
    return next;
  }
  if (ch === "\\") {
    // A backslash-newline is a line continuation, not a separator.
    const escaped = command[i + 1] ?? "";
    if (escaped !== "\n") sink.append(escaped);
    return i + 2;
  }
  if (SEPARATORS.has(ch)) sink.endCommand();
  else if (ch === " " || ch === "\t") sink.endWord();
  else sink.append(ch);
  return i + 1;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SEPARATORS = new Set([";", "|", "&", "\n", "(", ")"]);

/**
 * The text of a quoted word starting at `start` (just past the opening
 * `quote`), and the index just past its closing quote.
 *
 * @param {string} command
 * @param {number} start
 * @param {string} quote
 * @returns {[string, number]}
 */
function readQuoted(command, start, quote) {
  let text = "";
  let i = start;
  while (i < command.length && command[i] !== quote) {
    if (command[i] === "\\" && quote === '"' && i + 1 < command.length) i++;
    text += command[i];
    i++;
  }
  return [text, i + 1];
}

/** `git`'s global options that take a separate value (`git -C dir commit`). */
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);

/**
 * The git subcommand a simple command runs, or `null` when it is not `git`.
 *
 * @param {string[]} words
 * @returns {string | null}
 */
export function gitSubcommand(words) {
  if (words[0] !== "git") return null;
  for (let i = 1; i < words.length; i++) {
    const w = words[i] ?? "";
    if (GIT_OPTIONS_WITH_VALUE.has(w)) {
      i++;
      continue;
    }
    if (w.startsWith("-")) continue;
    return w;
  }
  return null;
}

/** The flags that make `gh api` send a request body, and so default it to POST. */
const GH_BODY_FLAGS = new Set(["-f", "-F", "--field", "--raw-field", "--input"]);

/**
 * Whether a simple command CREATES a pull request through `gh api`: a write to
 * exactly `repos/<owner>/<repo>/pulls`, the way cloud sessions open one. A
 * GET, or any deeper path (`…/pulls/7/comments`), is not.
 *
 * @param {string[]} words
 * @returns {boolean}
 */
export function createsPullRequest(words) {
  if (words[0] !== "gh" || words[1] !== "api") return false;
  /** @type {string | null} */
  let method = null;
  let hasBody = false;
  let hitsPulls = false;
  for (let i = 2; i < words.length; i++) {
    const w = words[i] ?? "";
    const flagMethod = methodOf(w, words[i + 1]);
    if (flagMethod !== null) {
      method = flagMethod.method;
      i += flagMethod.consumed;
    } else if (GH_BODY_FLAGS.has(w)) {
      hasBody = true;
      i++;
    } else if (PULLS_PATH.test(w)) {
      hitsPulls = true;
    }
  }
  return hitsPulls && (method === null ? hasBody : method === "POST");
}

const PULLS_PATH = /^\/?repos\/[^/\s]+\/[^/\s]+\/pulls\/?(\?.*)?$/;

/**
 * The HTTP method a `gh api` word sets (`-X POST`, `-XPOST`, `--method POST`,
 * `--method=POST`), and how many FOLLOWING words it consumed; `null` otherwise.
 *
 * @param {string} word
 * @param {string | undefined} next
 * @returns {{ method: string, consumed: number } | null}
 */
function methodOf(word, next) {
  if (word === "-X" || word === "--method")
    return { method: (next ?? "").toUpperCase(), consumed: 1 };
  if (word.startsWith("-X") && word.length > 2)
    return { method: word.slice(2).toUpperCase(), consumed: 0 };
  if (word.startsWith("--method=")) {
    return { method: word.slice("--method=".length).toUpperCase(), consumed: 0 };
  }
  return null;
}

/**
 * What a hook needs to know about one Bash command: does it commit, push, or
 * open a pull request?
 *
 * @param {string} command
 * @returns {{ commit: boolean, push: boolean, createsPr: boolean }}
 */
export function classifyCommand(command) {
  const commands = simpleCommands(command);
  const subcommands = commands.map(gitSubcommand);
  return {
    commit: subcommands.includes("commit"),
    push: subcommands.includes("push"),
    createsPr: commands.some(createsPullRequest),
  };
}

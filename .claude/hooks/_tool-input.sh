#!/bin/bash
# Shared by the PreToolUse/PostToolUse hooks: Claude Code passes a hook the tool call as
# JSON on STDIN (there is no $TOOL_INPUT variable). `tool_input_field <name>` prints
# `.tool_input.<name>` of that JSON when it is a string, and nothing otherwise. Read with
# node rather than jq: node is what this repo already requires, jq is not guaranteed.

tool_input_field() {
  node -e '
    let raw = "";
    process.stdin.on("data", (chunk) => (raw += chunk));
    process.stdin.on("end", () => {
      try {
        const value = JSON.parse(raw)?.tool_input?.[process.argv[1]];
        if (typeof value === "string") process.stdout.write(value);
      } catch {}
    });
  ' "$1"
}

# Print a hook's JSON answer that adds `$1` to Claude's context for event `$2`.
add_context() {
  node -e '
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: { hookEventName: process.argv[2], additionalContext: process.argv[1] },
    }));
  ' "$1" "$2"
}

// Copyright 2025 the AAI authors. MIT license.
/**
 * Capability contract: `tool`.
 *
 * Writing a tool: the `tool()` helper, the context its `execute` receives, and
 * the failure shape a tool returns for something the model should recover from
 * — its guard, its constructor, and the `orFail`/`failable` pair that forwards
 * one out of a chain of lookups. All four are here rather than on `utils`
 * because the `T | ToolFailure` union IS what writing a tool is.
 *
 * `ToolErrorHandler` is the fifth member of that group and belongs to the same
 * union from the other side: it is what `ToolDef.onError` takes, so it is how an
 * author says which THROWS are recoverable — turning one into the same
 * `ToolFailure` a returned refusal would have been. It is contracted here rather
 * than on `dialog`, though `DialogToolDef.onError` takes it too: the type is
 * declared beside `ToolDef` and a dialog tool is a tool with a position, so one
 * capability owns the handler and `dialog` owns the def that also accepts one.
 *
 * The six `ToolMessage*` names are here for the same reason `ToolErrorHandler`
 * is: `ToolDef.messages` takes them, so they are how an author says what the
 * agent SAYS while a tool runs and what it says instead of the model when the
 * tool lands. `dialog` owns the def that also accepts one, not the vocabulary.
 *
 * `clientTool` is a tool whose execute is the connected page (`useClientTool` in
 * `aai-ui`); it returns an ordinary `ToolDef`, so it belongs with `tool()`.
 *
 * Re-exported from `@alexkroman1/aai`. This file is not shipped and nothing
 * imports it — it exists so `pnpm check:api-contracts` can extract a report
 * for this capability alone, hash it, and hold it to a committed epoch. See
 * `scripts/api-contracts.mjs`.
 */

export {
  type ClientToolDef,
  clientTool,
  type DefaultToolResult,
  failable,
  // `requireEnv`'s throw, and the `onError` that makes only it fatal.
  fatalOnMissingEnv,
  type InferSchemaOutput,
  type InferToolInput,
  type InferToolOutput,
  isToolFailure,
  // The guard for `ToolRefusal`, so a reader branches on `reason`.
  isToolRefusal,
  type Message,
  MissingEnvError,
  orFail,
  requireEnv,
  // `tool({ requiresClient })`: what `execute`'s third argument carries.
  type ToolClient,
  type ToolCompletionMessage,
  type ToolConditionOperator,
  type ToolContext,
  type ToolDef,
  type ToolDelayedMessage,
  // `tool({ effect })`: a declared write; rides on the wire `ToolSchema`.
  type ToolEffect,
  type ToolErrorHandler,
  type ToolFailure,
  type ToolInputSchema,
  type ToolMap,
  type ToolMessageCondition,
  type ToolMessages,
  type ToolMessagesInput,
  type ToolRefusal,
  type ToolRefusalReason,
  type ToolStartMessage,
  // `tool({ ui })`: how a page labels the tool; rides on the wire `ToolSchema`.
  type ToolUi,
  tool,
  toolFailure,
  toolRefusal,
} from "../../index.ts";

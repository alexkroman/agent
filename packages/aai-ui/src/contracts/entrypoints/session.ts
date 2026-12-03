// Copyright 2026 the AAI authors. MIT license.
/**
 * Capability contract: `session`.
 *
 * The live call as a client sees it: the framework-agnostic core, the snapshot
 * a component renders from, the context hooks that read it, the caller's
 * in-progress turn, the errors that come with holding a microphone open, and
 * who the client is (`session.identity`, `browserClientId`, the two id hooks).
 *
 * Re-exported from `@alexkroman1/aai-ui`. This file is not shipped and nothing
 * imports it — it exists so `pnpm check:api-contracts` can extract a report
 * for this capability alone, hash it, and hold it to a committed epoch. See
 * `scripts/api-contracts.mjs`.
 */

export {
  AGENT_STATE_LABELS,
  type AgentCustomEvent,
  type AgentState,
  type BrowserSession,
  browserClientId,
  type browserSessionBrand,
  type ChatMessage,
  type ConversationItem,
  createBrowserSession,
  type MicProcessing,
  type SendTextOptions,
  type Session,
  type SessionActions,
  type SessionError,
  type SessionErrorCode,
  type SessionIdentity,
  type SessionSnapshot,
  type ToolCallOutcome,
  type UseConversationResult,
  type UseSessionControlsResult,
  type UseUserTranscriptResult,
  useClientId,
  useConversation,
  useSession,
  useSessionActions,
  useSessionControls,
  useSessionError,
  useSessionId,
  useSessionSelector,
  useSessionStatus,
  useUserTranscript,
  type VoiceSessionOptions,
  type WebSocketConstructor,
} from "../../index.ts";

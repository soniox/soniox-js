/**
 * @soniox/node
 *
 * Official Soniox SDK for Node.js
 */

// Constants
export * from './constants.js';

// Client
export { SonioxNodeClient } from './client.js';

// HTTP module
export * from './http/index.js';

// Concurrency Limits API
export { SonioxConcurrencyLimitsAPI } from './async/concurrency-limits.js';

// Files API
export { FileListResult, SonioxFile } from './async/files.js';

// STT API
export {
  segmentTranscript,
  SonioxTranscript,
  SonioxTranscription,
  SonioxTranslationJob,
  TranscriptionListResult,
} from './async/stt.js';

// Translation helper
export { translateFromTranscript } from './async/translation.js';

// TTS API
export { SonioxTtsApi } from './async/tts.js';

// Voices API
export { SonioxVoicesAPI, VoiceListResult, SonioxVoice } from './async/voices.js';

// Interactions API
export {
  SonioxInteractionsAPI,
  SonioxInteraction,
  InteractionListResult,
  InteractionTranscriptResult,
  toClientGrant,
} from './async/interactions.js';

// Interaction webhook tools
export {
  InteractionWebhookTools,
  InteractionToolError,
  signWebhookToolToken,
  verifyWebhookToolToken,
} from './webhooks/index.js';
export type {
  WebhookRequestHeaders,
  InteractionWebhookToolContext,
  InteractionWebhookToolDefinition,
  InteractionWebhookToolsOptions,
  InteractionWebhookToolsRequest,
  InteractionWebhookToolsResponse,
} from './webhooks/index.js';

// Usage Logs API
export { SonioxUsageLogsAPI, UsageLogListResult } from './async/usage-logs.js';

// Real-time API
export {
  SonioxRealtimeApi,
  connectConversation,
  RealtimeSttSession,
  RealtimeTtsConnection,
  RealtimeTtsStream,
  InteractionSession,
  Conversation,
  connectTargetFromGrant,
  ConversationAppStateError,
  PacedAudioSink,
  ReportedAudioSink,
  defineFunctionTool,
  defineToolHandlers,
  mergeUiTools,
  UiToolsError,
  INSTRUCTIONS_AND_TOOLS_LIMIT,
  omnioActTool,
  omnioFillTool,
  omnioLookTool,
  omnioShowTool,
  omnioUiTools,
  toolHandlersFor,
  conversationPhase,
  isConversationActive,
  isConversationStopping,
  canStartConversation,
  MAX_AUDIO_MESSAGE_BYTES,
  INTERACTION_CLIENT_MESSAGE_TYPES,
  INTERACTION_SERVER_MESSAGE_TYPES,
  isInteractionServerError,
  resolveInteractionWsUrl,
  segmentRealtimeTokens,
  RealtimeSegmentBuffer,
  RealtimeUtteranceBuffer,
  RealtimeError,
  AuthError,
  BadRequestError,
  QuotaError,
  ConnectionError,
  NetworkError,
  AbortError,
  StateError,
} from './realtime/index.js';
export type {
  ConnectConversationListeners,
  ConnectConversationOptions,
  ConnectConversationStart,
} from './realtime/index.js';

// Public types
export * from './types/public/index.js';

// Interactions WebSocket messages, REST bodies and their building blocks
export type * from './types/public/interactions-wire.js';

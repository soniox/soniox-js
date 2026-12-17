/**
 * @soniox/node — API Reference
 *
 * @packageDocumentation
 */

// Main client
export { SonioxNodeClient } from './client.js';

// Async API classes (accessed via client properties)
export { SonioxConcurrencyLimitsAPI } from './async/concurrency-limits.js';
export { SonioxFilesAPI, FileListResult, SonioxFile } from './async/files.js';
export {
  SonioxSttApi,
  SonioxTranscript,
  SonioxTranscription,
  SonioxTranslationJob,
  TranscriptionListResult,
} from './async/stt.js';
export { SonioxTtsApi } from './async/tts.js';
export { SonioxVoicesAPI, VoiceListResult, SonioxVoice } from './async/voices.js';
export { SonioxModelsAPI } from './async/models.js';
export { SonioxWebhooksAPI } from './async/webhooks.js';
export { SonioxAuthAPI } from './async/auth.js';
export { SonioxUsageLogsAPI, UsageLogListResult } from './async/usage-logs.js';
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

// Translation helper
export { translateFromTranscript } from './async/translation.js';

// Real-time API
export {
  SonioxRealtimeApi,
  connectConversation,
  connectTargetFromGrant,
  defineFunctionTool,
  defineToolHandlers,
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
  RealtimeSttSession,
  RealtimeTtsConnection,
  RealtimeTtsStream,
  InteractionSession,
  Conversation,
  ConversationAppStateError,
  PacedAudioSink,
  ReportedAudioSink,
  MAX_AUDIO_MESSAGE_BYTES,
  INTERACTION_CLIENT_MESSAGE_TYPES,
  INTERACTION_SERVER_MESSAGE_TYPES,
  isInteractionServerError,
  resolveInteractionWsUrl,
  RealtimeSegmentBuffer,
  RealtimeUtteranceBuffer,
} from './realtime/index.js';
export type {
  ConnectConversationListeners,
  ConnectConversationOptions,
  ConnectConversationStart,
  TtsFactory,
} from './realtime/index.js';

// Errors — HTTP
export { SonioxError, SonioxHttpError } from './http/errors.js';

// Errors — Real-time
export {
  RealtimeError,
  AuthError,
  BadRequestError,
  QuotaError,
  ConnectionError,
  NetworkError,
  AbortError,
  StateError,
} from './realtime/index.js';

// Public types — Errors
export type {
  SonioxErrorCode,
  HttpErrorCode,
  RealtimeErrorCode,
  HttpMethod,
  HttpErrorDetails,
  HttpValidationError,
} from './types/public/index.js';

// Public types — Client & HTTP
export type {
  SonioxNodeClientOptions,
  RealtimeOptions,
  HttpClient,
  HttpRequest,
  HttpResponse,
  HttpRequestBody,
  HttpResponseType,
  QueryParams,
} from './types/public/index.js';

// Public types — Concurrency Limits
export type {
  ConcurrencyCurrentValues,
  ConcurrencyLimitsResponse,
  ConcurrencyLimitValues,
  ConcurrencyScopeValues,
  ConcurrentStreamKind,
  ConcurrentStreamsHistoryEntry,
  ConcurrentStreamsHistoryPeriodSec,
  ConcurrentStreamsHistoryResponse,
  GetConcurrentStreamsHistoryOptions,
} from './types/public/index.js';

// Public types — Interactions
export type {
  AgentAudioFormat,
  AgentAudioReporter,
  AgentAudioSink,
  CreateInteractionGrantPayload,
  InteractionClientGrant,
  PacedAudioSinkOptions,
  ReportedAudioSinkOptions,
  ConversationAppStateContent,
  ConversationAppStateErrorReason,
  ConversationAppStateManager,
  ConversationAppStateOptions,
  ConversationAppStateRow,
  ConversationAppStateView,
  ConversationConnectTarget,
  ConversationEvents,
  ConversationOptions,
  ConversationEndInfo,
  ConversationLogEntry,
  ConversationLoggedAudioMessage,
  ConversationLogOptions,
  ConversationLogStore,
  ConversationPlaybackChoice,
  ConversationSnapshot,
  ConversationStopOptions,
  ConversationStopWhenQuietOptions,
  ConversationPhase,
  ConversationStatus,
  ConversationTranscriptItem,
  ConversationTranscriptAgentOutput,
  ConversationTranscriptEvent,
  ConversationTranscriptInterruption,
  ConversationTranscriptItemBase,
  ConversationTranscriptToolCall,
  ConversationTranscriptToolResult,
  ConversationTranscriptUserInput,
  ConversationToolCallContext,
  ConversationToolHandler,
  ConversationToolHandlers,
  InferJsonSchema,
  ToolHandlersFor,
  TypedFunctionTool,
  DeleteInteractionOptions,
  GetInteractionTranscriptOptions,
  InteractionAppState,
  InteractionIdentifier,
  InteractionIteratedMessage,
  InteractionJoinGrant,
  InteractionRequestOptions,
  ResumeInteractionOptions,
  InteractionServerError,
  InteractionServerMessageOf,
  InteractionSessionError,
  InteractionSessionEvents,
  InteractionSessionOptions,
  InteractionConnectionHealth,
  InteractionTransport,
  InteractionWebRtcOptions,
  InteractionSessionState,
  InteractionStart,
  InteractionToolResultOutcome,
  InteractionUnknownMessage,
  ListInteractionsOptions,
  SonioxInteractionData,
} from './types/public/index.js';

// Public types — Files
export type {
  SonioxFileData,
  FilesCountResponse,
  ListFilesOptions,
  ListFilesResponse,
  FileIdentifier,
  UploadFileInput,
  UploadFileOptions,
  DeleteAllFilesOptions,
} from './types/public/index.js';

// Public types — Transcriptions
export type {
  TranscriptionStatus,
  SonioxTranscriptionData,
  CreateTranscriptionOptions,
  TranscribeOptions,
  TranscribeFromUrl,
  TranscribeFromFile,
  TranscribeFromFileId,
  TranscribeFromUrlOptions,
  TranscribeFromFileOptions,
  TranscribeFromFileIdOptions,
  TranscribeBaseOptions,
  WaitOptions,
  TranscriptResponse,
  TranscriptToken,
  TranscriptSegment,
  SegmentTranscriptOptions,
  TranscriptionContext,
  ContextGeneralEntry,
  ContextTranslationTerm,
  TranslationConfig,
  OneWayTranslationConfig,
  TwoWayTranslationConfig,
  ListTranscriptionsOptions,
  ListTranscriptionsResponse,
  TranscriptionIdentifier,
  TranscriptionsCountResponse,
  CleanupTarget,
  SegmentGroupKey,
  DeleteAllTranscriptionsOptions,
  ISonioxTranscript,
  ISonioxTranscription,
} from './types/public/index.js';

// Public types — Translation helper
export type {
  TranslateOptions,
  TranslateMode,
  TranslateAudioSource,
  TranslateBaseOptions,
  TranslateFromTranscriptMode,
  ISonioxTranslationJob,
  SonioxTranslation,
  OneWayTranslation,
  TwoWayTranslation,
  TranslationSegment,
} from './types/public/index.js';

// Public types — Voices
export type {
  SonioxVoiceData,
  VoiceModelStatus,
  VoiceModelStatusEntry,
  VoiceIdentifier,
  CreateVoiceInput,
  CreateVoiceOptions,
  ListVoicesOptions,
  ListVoicesResponse,
  VoicesCountResponse,
  RecomputeVoiceOptions,
  DeleteAllVoicesOptions,
} from './types/public/index.js';

// Public types — Models
export type {
  SonioxModel,
  SonioxLanguage,
  SonioxTranscriptionMode,
  SonioxTranslationTarget,
} from './types/public/index.js';

// Public types — Auth
export type {
  TemporaryApiKeyRequest,
  TemporaryApiKeyResponse,
  TemporaryApiKeyUsageType,
} from './types/public/index.js';

// Public types — Usage Logs
export type {
  GetUsageSummaryOptions,
  ListUsageLogsOptions,
  ListUsageLogsResponse,
  SonioxUsageLog,
  UsageLogsSort,
  UsageSummaryEntry,
  UsageSummaryResponse,
} from './types/public/index.js';

// Public types — Webhooks
export type {
  WebhookEvent,
  WebhookEventStatus,
  WebhookAuthConfig,
  WebhookHandlerResult,
  WebhookHandlerResultWithFetch,
  HandleWebhookOptions,
  WebhookHeaders,
  ExpressLikeRequest,
  FastifyLikeRequest,
  HonoLikeContext,
  NestJSLikeRequest,
} from './types/public/index.js';

// Public types — Real-time
export type {
  SttSessionConfig,
  SttSessionOptions,
  SttSessionState,
  SttSessionEvents,
  RealtimeToken,
  RealtimeResult,
  RealtimeSegment,
  RealtimeUtterance,
  RealtimeEvent,
  AudioFormat,
  AudioData,
  SendStreamOptions,
  RealtimeSegmentOptions,
  RealtimeSegmentBufferOptions,
  RealtimeUtteranceBufferOptions,
  RealtimeClientOptions,
} from './types/public/index.js';

// Public types — TTS
export type {
  GenerateSpeechOptions,
  TtsAudioFormat,
  TtsConnectionEvents,
  TtsConnectionOptions,
  TtsEvent,
  TtsLanguage,
  TtsModel,
  TtsStreamConfig,
  TtsStreamEvents,
  TtsStreamInput,
  TtsStreamState,
  TtsTimestamps,
  TtsVoice,
  TtsVoiceGender,
} from './types/public/index.js';

// Interactions WebSocket messages, REST bodies and their building blocks
export type * from './types/public/interactions-wire.js';

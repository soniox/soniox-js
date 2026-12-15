/**
 * @soniox/core
 *
 * Shared internals for @soniox/node and @soniox/client.
 */

// Base error
export { SonioxError } from './errors.js';

// HTTP error class + helpers (shared between @soniox/node and @soniox/client)
export {
  SonioxHttpError,
  createAbortError,
  createHttpError,
  createNetworkError,
  createParseError,
  createTimeoutError,
  isAbortError,
  isNotFoundError,
  isSonioxError,
  isSonioxHttpError,
} from './http-errors.js';

// Connection config + region resolution
export { resolveConnectionConfig } from './connection.js';
export type { SonioxRegion, SonioxConnectionConfig, ResolvedConnectionConfig, ConfigContext } from './connection.js';

// Segment utility
export { segmentTokens } from './segments.js';

// Real-time STT module
export {
  RealtimeSttSession,
  segmentRealtimeTokens,
  RealtimeSegmentBuffer,
  RealtimeUtteranceBuffer,
  TypedEmitter,
  AsyncEventQueue,
  RealtimeError,
  AuthError,
  BadRequestError,
  QuotaError,
  ConnectionError,
  NetworkError,
  AbortError,
  StateError,
  mapErrorResponse,
  isRetriableError,
} from './realtime/index.js';

// Real-time TTS module
export { RealtimeTtsConnection, RealtimeTtsStream } from './realtime/index.js';

// Real-time Interactions module
export {
  InteractionSession,
  MAX_AUDIO_MESSAGE_BYTES,
  isInteractionServerError,
  resolveInteractionWsUrl,
} from './realtime/index.js';
export {
  ConversationAppStateError,
  Conversation,
  connectTargetFromGrant,
  InteractionToolError,
  defineFunctionTool,
  defineToolHandlers,
  omnioFillTool,
  closestOptions,
  matchCase,
  noOptionMessage,
  onlyWordMatch,
  spell,
  toolHandlersFor,
  PacedAudioSink,
  ReportedAudioSink,
  resolveInteractionPlayback,
  conversationPhase,
  isConversationActive,
  isConversationStopping,
  canStartConversation,
  ConversationRegions,
  followUtterances,
  omnioShowTool,
  OmnioForm,
  defineForm,
  bindState,
  omnioActTool,
  omnioLookTool,
  omnioUiTools,
  OmnioActions,
  INSTRUCTIONS_AND_TOOLS_LIMIT,
  UiToolsError,
  mergeUiTools,
  toolChars,
} from './realtime/index.js';
export type {
  OmnioFieldPlace,
  OmnioGroupPlace,
  OmnioStateMap,
  OmnioStateStore,
  OmnioChangeSource,
  OmnioFieldCheck,
  OmnioFieldDef,
  OmnioFieldOption,
  OmnioFieldType,
  OmnioFillEvent,
  OmnioFillResult,
  OmnioFormBinding,
  OmnioFormHost,
  OmnioFormOptions,
  OmnioFormSchema,
  OmnioFormLook,
  OmnioFormState,
  OmnioFormValues,
  OmnioGroupDef,
  OmnioRepeatDef,
  OmnioAction,
  OmnioActionDef,
  OmnioActionSource,
  OmnioConfirm,
  OmnioConfirmRequest,
  OmnioActionsHost,
  MergeUiToolsOptions,
  ConversationShowReport,
} from './realtime/index.js';
export type {
  ConversationRegionActions,
  ConversationRegionInput,
  ConversationNavigation,
  ConversationRoute,
  ConversationRegionsHost,
  ConversationRegionsOptions,
  ConversationViewPointer,
  ConversationViewItem,
  ConversationViewState,
} from './realtime/index.js';
export { INTERACTION_CLIENT_MESSAGE_TYPES, INTERACTION_SERVER_MESSAGE_TYPES } from './types/interactions.generated.js';

// REST TTS client (browser-safe)
export { TtsRestClient } from './tts-rest.js';

// STT Types
export type {
  RealtimeErrorCode,
  SonioxErrorCode,
  HttpErrorCode,
  HttpErrorDetails,
  HttpMethod,
  HttpValidationError,
  AudioData,
  AudioFormat,
  RealtimeEvent,
  RealtimeResult,
  RealtimeSegment,
  RealtimeSegmentBufferOptions,
  RealtimeSegmentOptions,
  RealtimeStreamFrame,
  RealtimeToken,
  RealtimeUtterance,
  RealtimeUtteranceBufferOptions,
  SegmentGroupKey,
  SendStreamOptions,
  StateChangeReason,
  SttSessionConfig,
  SttSessionEvents,
  SttSessionOptions,
  SttSessionState,
  TranscriptionContext,
  TranslationConfig,
  ContextGeneralEntry,
  ContextTranslationTerm,
  OneWayTranslationConfig,
  TwoWayTranslationConfig,
} from './types/index.js';

// TTS Types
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
} from './types/index.js';

// Interactions Types
export type {
  AgentAudioFormat,
  AgentAudioReporter,
  AgentAudioSink,
  PacedAudioSinkOptions,
  ReportedAudioSinkOptions,
  InteractionAppState,
  ConversationAppStateContent,
  ConversationAppStateErrorReason,
  ConversationAppStateManager,
  ConversationAppStateOptions,
  ConversationAppStateRow,
  ConversationAppStateView,
  InteractionClientGrant,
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
  InteractionIteratedMessage,
  InteractionJoinGrant,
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
} from './types/index.js';

// Interactions WebSocket messages, REST bodies and their building blocks
export type * from './types/interactions-wire.js';

// Interactions REST query parameters: internal, for the SDK's own options types
export type {
  DeleteInteractionQuery,
  GetInteractionTranscriptQuery,
  ListInteractionsQuery,
} from './types/interactions-query.generated.js';

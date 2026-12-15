/**
 * @soniox/client
 *
 * Official Soniox SDK for client-side applications
 */

// Client
export { SonioxClient } from './client.js';
export type { SonioxClientOptions, SttOptions, ClientTtsFactory } from './client.js';

// Recording
export { Recording } from './recording.js';
export type {
  RecordingState,
  RecordingEvents,
  RecordOptions,
  ReconnectOptions,
  ReconnectingEvent,
} from './recording.js';

// Auth
export { resolveApiKey } from './auth.js';
export type { ApiKeyConfig } from './auth.js';

// Audio sources
export type { AudioSource, AudioSourceHandlers } from './audio/types.js';
export { MicrophoneSource } from './audio/microphone.js';
export type { MicrophoneSourceOptions } from './audio/microphone.js';
export { acquireMicrophoneStream } from './audio/media-stream.js';

// Interactions conversation (browser)
export { BrowserConversation } from './conversation.js';
export type {
  BrowserConversationAutoResume,
  BrowserConversationEvents,
  BrowserConversationGetGrant,
  BrowserConversationGrantContext,
  BrowserConversationMicrophoneAudioInfo,
  BrowserConversationMicrophone,
  BrowserConversationPlayedAudioInfo,
  BrowserConversationOptions,
  BrowserConversationSnapshot,
  BrowserConversationResumeOptions,
  BrowserConversationStartOptions,
} from './conversation.js';

// Forms that Omnio fills
export { ConversationForm } from './forms/form.js';

// The text that the user selects, for Omnio
export { ConversationSelection } from './selection.js';
export type { ConversationSelectionInfo, ConversationSelectionOptions } from './selection.js';
export type { ConversationRegionHandle, ConversationRegionHighlight, ConversationRegionOptions } from './regions.js';
export type {
  ConversationFormDeclaredField,
  ConversationFormField,
  ConversationFormFieldOverride,
  ConversationFormFillResult,
  ConversationFormOption,
  ConversationFormOptions,
  ConversationFormTimings,
  ConversationFormValue,
} from './forms/form.js';

// Interactions controller (from @soniox/core)
export type {
  OmnioAction,
  OmnioActionDef,
  OmnioActionSource,
  OmnioConfirm,
  OmnioConfirmRequest,
  OmnioChangeSource,
  OmnioFieldPlace,
  OmnioGroupPlace,
  OmnioStateMap,
  OmnioStateStore,
  OmnioFieldCheck,
  OmnioFieldDef,
  OmnioFieldOption,
  OmnioFieldType,
  OmnioFillEvent,
  OmnioFillResult,
  OmnioFormBinding,
  OmnioFormOptions,
  OmnioFormSchema,
  OmnioFormLook,
  OmnioFormState,
  OmnioFormValues,
  OmnioGroupDef,
  OmnioRepeatDef,
  ConversationShowReport,
} from '@soniox/core';
export {
  Conversation,
  ConversationRegions,
  connectTargetFromGrant,
  ConversationAppStateError,
  InteractionToolError,
  defineFunctionTool,
  defineToolHandlers,
  OmnioForm,
  OmnioActions,
  defineForm,
  bindState,
  omnioFillTool,
  omnioActTool,
  omnioLookTool,
  omnioUiTools,
  omnioShowTool,
  toolHandlersFor,
  PacedAudioSink,
  ReportedAudioSink,
  conversationPhase,
  isConversationActive,
  isConversationStopping,
  canStartConversation,
} from '@soniox/core';
export type {
  ConversationAppStateContent,
  ConversationAppStateErrorReason,
  ConversationAppStateManager,
  ConversationAppStateOptions,
  ConversationAppStateRow,
  ConversationAppStateView,
  ConversationRegionActions,
  ConversationRegionInput,
  ConversationNavigation,
  ConversationRoute,
  ConversationRegionsOptions,
  ConversationViewPointer,
  ConversationViewItem,
  ConversationViewState,
  InteractionClientGrant,
  ConversationConnectTarget,
  ConversationEvents,
  ConversationOptions,
  ConversationEndInfo,
  ConversationLogEntry,
  ConversationLoggedAudioMessage,
  ConversationLogOptions,
  ConversationLogStore,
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
  PacedAudioSinkOptions,
  ReportedAudioSinkOptions,
} from '@soniox/core';

// Interactions audio (browser)
export { createInteractionAudioContext, resumeAudioContext, estimateOutputLatency } from './audio/interaction-audio.js';
export type { ResumeAudioContextOptions, ResumeAudioContextResult } from './audio/interaction-audio.js';
export { PcmMicrophoneSource } from './audio/pcm-microphone.js';
export type { PcmMicrophoneOptions, PcmMicrophoneHandlers } from './audio/pcm-microphone.js';
export { AgentAudioPlayer } from './audio/agent-player.js';
export type { AgentAudioPlayerOptions, AgentAudioPlayerFormat } from './audio/agent-player.js';
export type { AgentAudioSink, AgentAudioReporter, AgentAudioFormat } from '@soniox/core';

// Audio errors
export { AudioPermissionError, AudioDeviceError, AudioUnavailableError } from './audio/errors.js';

// Permissions
export type { PermissionResolver, PermissionResult, PermissionStatus, PermissionType } from './permissions/types.js';
export { BrowserPermissionResolver } from './permissions/browser.js';

// Connection config + region resolution (from @soniox/core)
export { resolveConnectionConfig } from '@soniox/core';
export type { SonioxRegion, SonioxConnectionConfig, ResolvedConnectionConfig, ConfigContext } from '@soniox/core';

// Realtime STT session (from @soniox/core)
export { RealtimeSttSession } from '@soniox/core';
export { segmentRealtimeTokens } from '@soniox/core';
export { RealtimeSegmentBuffer } from '@soniox/core';
export { RealtimeUtteranceBuffer } from '@soniox/core';

// Realtime TTS classes (from @soniox/core)
export { RealtimeTtsConnection, RealtimeTtsStream } from '@soniox/core';

// Interactions session (from @soniox/core)
export {
  InteractionSession,
  MAX_AUDIO_MESSAGE_BYTES,
  INTERACTION_CLIENT_MESSAGE_TYPES,
  INTERACTION_SERVER_MESSAGE_TYPES,
  isInteractionServerError,
  resolveInteractionWsUrl,
} from '@soniox/core';

// Realtime emitter utility (from @soniox/core)
export { TypedEmitter } from '@soniox/core';

// Errors (from @soniox/core)
export {
  SonioxError,
  SonioxHttpError,
  RealtimeError,
  AuthError,
  BadRequestError,
  QuotaError,
  ConnectionError,
  NetworkError,
  AbortError,
  StateError,
  isAbortError,
  isNotFoundError,
  isRetriableError,
  isSonioxError,
  isSonioxHttpError,
} from '@soniox/core';

// HTTP error types (from @soniox/core)
export type { HttpErrorCode, HttpErrorDetails, HttpMethod, HttpValidationError } from '@soniox/core';

// Types (from @soniox/core)
export type {
  SttSessionConfig,
  SttSessionState,
  SttSessionEvents,
  SttSessionOptions,
  RealtimeToken,
  RealtimeResult,
  RealtimeSegment,
  RealtimeEvent,
  RealtimeSegmentOptions,
  RealtimeSegmentBufferOptions,
  RealtimeUtterance,
  RealtimeUtteranceBufferOptions,
  AudioFormat,
  AudioData,
  SendStreamOptions,
  StateChangeReason,
  TranscriptionContext,
  TranslationConfig,
  SegmentGroupKey,
  RealtimeErrorCode,
  SonioxErrorCode,
  ContextGeneralEntry,
  ContextTranslationTerm,
  OneWayTranslationConfig,
  TwoWayTranslationConfig,
} from '@soniox/core';

// TTS types (from @soniox/core)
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
} from '@soniox/core';

// Interactions session types (from @soniox/core)
export type {
  InteractionAppState,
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
} from '@soniox/core';

// Interactions WebSocket messages, REST bodies and their building blocks
export type * from '@soniox/core/interactions-wire';

// Audio error types (client-specific)
export type { AudioErrorCode } from './audio/errors.js';

/**
 * @soniox/client — API Reference
 *
 * @packageDocumentation
 */

// Main client
export { SonioxClient } from './client.js';

// Recording
export { Recording } from './recording.js';

// Auth
export { resolveApiKey } from './auth.js';

// Audio sources
export { MicrophoneSource } from './audio/microphone.js';
export { acquireMicrophoneStream } from './audio/media-stream.js';

// Interactions conversation (browser)
export { BrowserConversation } from './conversation.js';

// Forms that Omnio fills
export { ConversationForm } from './forms/form.js';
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
export type { DomFillTimings } from './forms/dom.js';

// The text that the user selects, for Omnio
export { ConversationSelection } from './selection.js';
export type { ConversationSelectionInfo, ConversationSelectionOptions } from './selection.js';

// The regions of the page, for Omnio
export type { ConversationRegionHandle, ConversationRegionHighlight, ConversationRegionOptions } from './regions.js';

// Interactions controller (from @soniox/core)
export {
  Conversation,
  ConversationRegions,
  ConversationAppStateError,
  InteractionToolError,
  PacedAudioSink,
  ReportedAudioSink,
  connectTargetFromGrant,
  defineFunctionTool,
  defineToolHandlers,
  omnioFillTool,
  omnioShowTool,
  toolHandlersFor,
  conversationPhase,
  isConversationActive,
  isConversationStopping,
  canStartConversation,
} from '@soniox/core';

// Interactions audio (browser)
export { createInteractionAudioContext, resumeAudioContext, estimateOutputLatency } from './audio/interaction-audio.js';
export { PcmMicrophoneSource } from './audio/pcm-microphone.js';
export { AgentAudioPlayer } from './audio/agent-player.js';

// Audio errors
export { AudioPermissionError, AudioDeviceError, AudioUnavailableError } from './audio/errors.js';

// Permissions
export { BrowserPermissionResolver } from './permissions/browser.js';

// TTS classes (from @soniox/core)
export { RealtimeTtsConnection, RealtimeTtsStream, TtsRestClient } from '@soniox/core';

// Errors (from @soniox/core)
export {
  SonioxError,
  SonioxHttpError,
  RealtimeError,
  AuthError,
  BadRequestError,
  NetworkError,
  ConnectionError,
  AbortError,
  StateError,
} from '@soniox/core';

// Public types — Client
export type { SonioxClientOptions, SttOptions, ClientTtsFactory } from './client.js';

// Public types — Recording
export type {
  RecordingState,
  RecordingEvents,
  RecordOptions,
  ReconnectOptions,
  ReconnectingEvent,
} from './recording.js';

// Public types — Auth
export type { ApiKeyConfig } from './auth.js';

// Public types — Audio
export type { AudioSource, AudioSourceHandlers } from './audio/types.js';
export type { MicrophoneSourceOptions } from './audio/microphone.js';
export type { ResumeAudioContextOptions, ResumeAudioContextResult } from './audio/interaction-audio.js';
export type { PcmMicrophoneOptions, PcmMicrophoneHandlers } from './audio/pcm-microphone.js';
export type { AgentAudioPlayerOptions, AgentAudioPlayerFormat } from './audio/agent-player.js';
export type { AgentAudioSink, AgentAudioReporter, AgentAudioFormat } from '@soniox/core';

// Public types — Audio errors
export type { AudioErrorCode } from './audio/errors.js';

// Public types — Permissions
export type { PermissionResolver, PermissionResult, PermissionStatus, PermissionType } from './permissions/types.js';

// Public types — TTS
export type {
  GenerateSpeechOptions,
  TtsAudioFormat,
  TtsConnectionEvents,
  TtsConnectionOptions,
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

// Public types — STT
export { RealtimeSttSession } from '@soniox/core';

// Interactions session
export {
  InteractionSession,
  MAX_AUDIO_MESSAGE_BYTES,
  INTERACTION_CLIENT_MESSAGE_TYPES,
  INTERACTION_SERVER_MESSAGE_TYPES,
  isInteractionServerError,
  resolveInteractionWsUrl,
} from '@soniox/core';

// Public types — Interactions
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

// Public types — Interactions conversation and controller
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
  OmnioConfirm,
  OmnioConfirmRequest,
  ToolHandlersFor,
  TypedFunctionTool,
  PacedAudioSinkOptions,
  ReportedAudioSinkOptions,
} from '@soniox/core';

// Interactions WebSocket messages, REST bodies and their building blocks
export type * from '@soniox/core/interactions-wire';

// Public types — HTTP errors
export type {
  RealtimeErrorCode,
  SonioxErrorCode,
  HttpErrorCode,
  HttpErrorDetails,
  HttpMethod,
  HttpValidationError,
} from '@soniox/core';

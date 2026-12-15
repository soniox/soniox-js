'use client';

/**
 * @soniox/react
 *
 * Official Soniox React SDK
 */

// Components
export { SonioxProvider } from './context.js';
export { ConversationProvider } from './conversation-context.js';

// Hooks
export { useRecording } from './use-recording.js';
export { useTts } from './use-tts.js';
export { useSoniox } from './use-soniox.js';
export { useMicrophonePermission } from './use-microphone-permission.js';
export { useAudioLevel } from './use-audio-level.js';
export { useConversation } from './use-conversation.js';
export {
  useConversationAppState,
  useConversationAppStateView,
  useConversationLog,
  useConversationSnapshot,
} from './use-conversation-state.js';
export { useConversationContext, toBrowserConversation } from './conversation-context.js';
export { useConversationForm } from './use-conversation-form.js';
export { useOmnioForm, useOmnioAction } from './use-omnio-form.js';
export type { UseOmnioFormOptions, UseOmnioFormReturn, OmnioFieldProps } from './use-omnio-form.js';
export { useConversationSelection } from './use-conversation-selection.js';
export {
  OmnioRegion,
  useOmnioRegion,
  useOmnioPlace,
  useOmnioNavigation,
  useConversationView,
} from './use-omnio-region.js';

// Interaction helpers (from @soniox/client)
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
} from '@soniox/client';
export {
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
  InteractionToolError,
  conversationPhase,
  isConversationActive,
  isConversationStopping,
  canStartConversation,
} from '@soniox/client';

// Headless components
export { AudioLevel } from './audio-level.js';

// Types
export type { SonioxProviderProps, SonioxProviderConfigProps, SonioxProviderClientProps } from './context.js';
export type { UseRecordingConfig, UseRecordingReturn, RecordingSnapshot, TokenGroup } from './types/public/index.js';
export type { UseTtsConfig, UseTtsReturn } from './use-tts.js';
export type { TtsSnapshot, TtsState } from './tts-store.js';
export type { TtsTimestamps } from '@soniox/client';
export type { MicrophonePermissionState } from './use-microphone-permission.js';
export type { UseAudioLevelOptions, UseAudioLevelReturn } from './use-audio-level.js';
export type { AudioLevelProps } from './audio-level.js';
export type {
  UseConversationConfig,
  UseConversationEventOptions,
  UseConversationReturn,
  UseConversationResumeOptions,
  UseConversationStartOptions,
  UseConversationView,
} from './use-conversation.js';
export type { ConversationProviderProps, ConversationHandle } from './conversation-context.js';
export type { UseConversationSelectionOptions } from './use-conversation-selection.js';
export type { ConversationSelectionInfo } from '@soniox/client';
export type { OmnioRegionProps, UseOmnioRegionOptions } from './use-omnio-region.js';
export type {
  ConversationRegionActions,
  ConversationRegionHandle,
  ConversationRegionOptions,
  ConversationNavigation,
  ConversationRoute,
  ConversationViewPointer,
  ConversationViewItem,
  ConversationViewState,
} from '@soniox/client';
export type {
  BrowserConversation,
  BrowserConversationGetGrant,
  BrowserConversationGrantContext,
  BrowserConversationMicrophone,
  BrowserConversationSnapshot,
  ConversationAppStateContent,
  ConversationAppStateRow,
  ConversationAppStateView,
  InteractionClientGrant,
  ConversationEndInfo,
  ConversationLogEntry,
  ConversationLogOptions,
  ConversationPhase,
  ConversationStatus,
  ConversationStopOptions,
  ConversationStopWhenQuietOptions,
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
} from '@soniox/client';

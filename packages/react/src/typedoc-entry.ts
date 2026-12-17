/**
 * @soniox/react — API Reference
 *
 * @packageDocumentation
 */

// Components
export { SonioxProvider } from './context.js';
export { AudioLevel } from './audio-level.js';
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
export { useConversationSelection } from './use-conversation-selection.js';
export {
  OmnioRegion,
  useOmnioRegion,
  useOmnioPlace,
  useOmnioNavigation,
  useConversationView,
} from './use-omnio-region.js';

// Utilities
export { checkAudioSupport } from './support.js';
export {
  defineFunctionTool,
  defineToolHandlers,
  omnioFillTool,
  omnioShowTool,
  toolHandlersFor,
  InteractionToolError,
  conversationPhase,
  isConversationActive,
  isConversationStopping,
  canStartConversation,
} from '@soniox/client';

// Public types — Provider
export type { SonioxProviderProps, SonioxProviderConfigProps, SonioxProviderClientProps } from './context.js';

// Public types — useRecording
export type { UseRecordingConfig, UseRecordingReturn } from './use-recording.js';
export type { RecordingSnapshot, TokenGroup } from './store.js';

// Public types — useMicrophonePermission
export type {
  MicrophonePermissionState,
  MicPermissionStatus,
  UseMicrophonePermissionOptions,
} from './use-microphone-permission.js';

// Public types — useAudioLevel / AudioLevel
export type { UseAudioLevelOptions, UseAudioLevelReturn } from './use-audio-level.js';
export type { AudioLevelProps } from './audio-level.js';

// Public types — Support
export type { UnsupportedReason, AudioSupportResult } from './support.js';

// Public types — useTts
export type { UseTtsConfig, UseTtsReturn } from './use-tts.js';
export type { TtsTimestamps, InferJsonSchema } from '@soniox/client';
export type { TtsSnapshot, TtsState } from './tts-store.js';

// Public types — useConversation
export type {
  UseConversationConfig,
  UseConversationEventOptions,
  UseConversationReturn,
  UseConversationResumeOptions,
  UseConversationStartOptions,
  UseConversationView,
} from './use-conversation.js';
export type { ConversationProviderProps, ConversationHandle } from './conversation-context.js';

// Public types — useConversationSelection
export type { UseConversationSelectionOptions } from './use-conversation-selection.js';

// Public types — regions of the screen
export type { OmnioRegionProps, UseOmnioRegionOptions } from './use-omnio-region.js';

import type {
  CreateInteractionPayload,
  DeleteInteractionQuery,
  GetInteractionTranscriptQuery,
  InteractionResponse,
  InteractionSummary,
  ListInteractionsQuery,
} from '@soniox/core';

// Re-export the hand-written Interactions types from @soniox/core. The generated
// ones come through interactions-wire.ts.
export type {
  AgentAudioFormat,
  AgentAudioReporter,
  AgentAudioSink,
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
  InteractionAppState,
  InteractionClientGrant,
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

/**
 * The id of an interaction, or an object that carries the id in
 * `interaction_id`, such as a `SonioxInteraction` or the response of creating
 * an interaction.
 */
export type InteractionIdentifier = string | { readonly interaction_id: string };

/**
 * The raw data of one stored interaction.
 *
 * The data holds `config` when the application read the interaction with
 * `get()`. The items of a list do not hold it.
 */
export type SonioxInteractionData = InteractionSummary & Partial<Pick<InteractionResponse, 'config'>>;

/** The options of one REST request. */
export type InteractionRequestOptions = {
  /** A signal that cancels the request. */
  signal?: AbortSignal | undefined;
};

/** The options of listing interactions. */
export type ListInteractionsOptions = InteractionRequestOptions & ListInteractionsQuery;

/** The options of reading the transcript of an interaction. */
export type GetInteractionTranscriptOptions = InteractionRequestOptions & GetInteractionTranscriptQuery;

/** The options of deleting an interaction. */
export type DeleteInteractionOptions = InteractionRequestOptions & DeleteInteractionQuery;

/**
 * The payload of `createGrant()`, with the same fields as the payload of
 * creating an interaction.
 *
 * The audio fields are optional. For an audio format that the payload leaves
 * out, `createGrant()` sets the format that the browser helpers record and
 * play: `pcm_s16le` at 16,000 Hz for the input, and `pcm_s16le` at 24,000 Hz
 * for the output. The `model` and `voice` fields are required: the SDK does not
 * choose them.
 *
 * @see {@link https://docs.soniox.com/api-reference/interactions/create_interaction | Create an interaction}
 */
export type CreateInteractionGrantPayload = CreateInteractionPayload & {
  /**
   * The UI tools that the page sent with its grant request: `ui_tools` of the context of `get_grant` in
   * `@soniox/client`: the four UI tools. `createGrant()` checks them with `mergeUiTools()` (only `function` tools, only
   * the four names, or those that `allow_ui` names, no clash with `tools`, within the limit of the API) and appends them
   * to `tools`. The page sends no other tools: define your own tools in `tools`.
   */
  ui_tools?: unknown;
  /**
   * Which of the four UI tools the backend accepts, such as `['omnio_look', 'omnio_show']` for a page that Omnio only
   * looks at.
   *
   * @defaultValue all four: `omnio_look`, `omnio_show`, `omnio_fill` and `omnio_act`
   */
  allow_ui?: readonly string[] | undefined;
};

/** The options of resuming an interaction, with `resume()` or `resumeGrant()`. */
export type ResumeInteractionOptions = InteractionRequestOptions & {
  /**
   * The longest time, in milliseconds, to wait for the interaction to end.
   *
   * Right after a client disconnects, the interaction can still be ending, and the API responds with the
   * status 409 and the error type `interaction_in_progress`. With this option, the SDK sends the request again
   * after a short wait, from 200 milliseconds up to 1 second, until the API accepts it or the time runs out.
   * The SDK does not retry any other error. When the time runs out, the method throws the last
   * `interaction_in_progress` error. Without this option, or with `0`, the SDK sends the request once.
   */
  wait_for_end_ms?: number | undefined;
};

/** The options of `resumeGrant()`. */
export type ResumeInteractionGrantOptions = ResumeInteractionOptions;

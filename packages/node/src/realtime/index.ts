import { InteractionSession, RealtimeSttSession, RealtimeTtsConnection } from '@soniox/core';
import type {
  Conversation,
  InteractionCreateMessage,
  InteractionJoinGrant,
  InteractionResumeMessage,
  InteractionSessionOptions,
  RealtimeTtsStream,
  TtsStreamInput,
} from '@soniox/core';

import type { RealtimeClientOptions, SttSessionConfig, SttSessionOptions } from '../types/public/realtime.js';

import { connectConversation } from './connect-conversation.js';
import type { ConnectConversationOptions, ConnectConversationStart } from './connect-conversation.js';

/**
 * Callable TTS factory with `.multiStream()` for multi-stream connections.
 */
export interface TtsFactory {
  /**
   * Create a single-stream TTS connection.
   * Opens a WebSocket, starts one stream, and returns a ready-to-use stream
   * that owns its connection (closing the stream closes the connection).
   *
   * @example
   * ```typescript
   * const stream = await client.realtime.tts({
   *   model: 'tts-rt-v2',
   *   voice: 'Adrian',
   *   language: 'en',
   *   audio_format: 'wav',
   * });
   * stream.sendText("Hello world");
   * stream.finish();
   * for await (const chunk of stream) { process(chunk); }
   * ```
   */
  (input?: TtsStreamInput): Promise<RealtimeTtsStream>;

  /**
   * Create a multi-stream TTS connection.
   * Opens a single WebSocket that can host up to 5 concurrent streams.
   *
   * @example
   * ```typescript
   * const conn = await client.realtime.tts.multiStream();
   * const s1 = await conn.stream({
   *   model: 'tts-rt-v2',
   *   voice: 'Adrian',
   *   language: 'en',
   *   audio_format: 'wav',
   * });
   * // Use any voice returned by client.tts.listModels()
   * const s2 = await conn.stream({
   *   model: 'tts-rt-v2',
   *   voice: someOtherVoice,
   *   language: 'en',
   *   audio_format: 'wav',
   * });
   * ```
   */
  multiStream(): Promise<RealtimeTtsConnection>;
}

/**
 * Real-time API factory for creating STT sessions and TTS connections.
 *
 * @example STT
 * ```typescript
 * const session = client.realtime.stt({ model: 'stt-rt-v6' });
 * await session.connect();
 * ```
 *
 * @example TTS (single stream)
 * ```typescript
 * const stream = await client.realtime.tts({
 *   model: 'tts-rt-v2',
 *   voice: 'Adrian',
 *   language: 'en',
 *   audio_format: 'wav',
 * });
 * stream.sendText("Hello");
 * stream.finish();
 * for await (const chunk of stream) { ... }
 * ```
 *
 * @example TTS (multi-stream)
 * ```typescript
 * const conn = await client.realtime.tts.multiStream();
 * const stream = await conn.stream({
 *   model: 'tts-rt-v2',
 *   voice: 'Adrian',
 *   language: 'en',
 *   audio_format: 'wav',
 * });
 * ```
 */
export class SonioxRealtimeApi {
  private readonly options: RealtimeClientOptions;

  readonly tts: TtsFactory;

  constructor(options: RealtimeClientOptions) {
    this.options = options;

    const ttsCall = (input?: TtsStreamInput): Promise<RealtimeTtsStream> => {
      return this.createSingleTtsStream(input ?? {});
    };
    ttsCall.multiStream = (): Promise<RealtimeTtsConnection> => {
      return this.createTtsConnection();
    };
    this.tts = ttsCall;
  }

  /**
   * Create a new Speech-to-Text session.
   *
   * `config` is shallow-merged on top of `stt_defaults` from the client
   * options; caller-provided fields override the defaults.
   */
  stt(config: SttSessionConfig, options?: SttSessionOptions): RealtimeSttSession {
    const mergedOptions: SttSessionOptions = {
      // Node's WebSocket accepts headers, so keep the key out of the subprotocol.
      auth_transport: 'headers',
      ...this.options.default_session_options,
      ...options,
    };
    const mergedConfig: SttSessionConfig = {
      ...this.options.stt_defaults,
      ...config,
    };
    return new RealtimeSttSession(this.options.api_key, this.options.ws_base_url, mergedConfig, mergedOptions);
  }

  /**
   * Create or resume an interaction over the WebSocket, with the project API key:
   * the raw session, one connection with no tool runner, app state or playback
   * reports. For a whole conversation, use {@link SonioxRealtimeApi.connectConversation}.
   * The session sends `start` first, once the connection opens.
   *
   * @example
   * ```typescript
   * const session = client.realtime.interactionSession({
   *   type: 'create',
   *   model: 'omnio-v1',
   *   voice: 'Emma',
   *   instructions: 'You answer the phone for Northwind Couriers.',
   *   input_audio_format: 'mulaw',
   *   input_sample_rate: 8000,
   *   output_audio_format: 'mulaw',
   *   output_sample_rate: 8000,
   * });
   * session.on('agent_output_audio', (audio) => phoneLine.play(audio));
   * await session.connect();
   * ```
   */
  interactionSession(
    start: InteractionCreateMessage | InteractionResumeMessage,
    options?: InteractionSessionOptions
  ): InteractionSession {
    return new InteractionSession(this.options.api_key, this.options.interactions_ws_url, start, {
      // Node's WebSocket accepts headers, so keep the key out of the subprotocol.
      auth_transport: 'headers',
      ...options,
    });
  }

  /**
   * Join an interaction created over REST, with the `ws_url` and `temp_api_key`
   * that `client.interactions.create()` or `.resume()` returned: the raw
   * session, for a server that takes the connection itself. For a whole
   * conversation, use {@link SonioxRealtimeApi.connectConversation}, which joins a grant too.
   *
   * The `ws_url` must be absolute (`ws:`, `wss:`, or `http(s):`, which becomes
   * `ws(s):`). Resolve a relative one first with `resolveInteractionWsUrl(ws_url, base)`.
   *
   * @throws {TypeError} If `ws_url` is relative
   */
  joinInteractionSession(grant: InteractionJoinGrant, options?: InteractionSessionOptions): InteractionSession {
    return InteractionSession.join(grant, { auth_transport: 'headers', ...options });
  }

  /**
   * Run a conversation with Omnio on the server: the standalone
   * {@link connectConversation}, with this client's API key and Interactions
   * WebSocket URL for `create` and `resume`. Joining a grant needs no API key:
   * the standalone function does that without a client.
   *
   * Pass listeners in `options.on` for `ready` and the messages that arrive
   * with it: they are attached before the connection opens.
   *
   * @param start A `create` or `resume` message, or the grant of an interaction created over REST (its `ws_url` absolute, as for {@link SonioxRealtimeApi.joinInteractionSession})
   * @param options Conversation options, the required `playback`, listeners in `on`; `session_options` apply to the WebSocket session
   * @throws {TypeError} If a grant's `ws_url` is relative
   * @throws The session's error, if the connection fails before it is ready
   *
   * @example
   * ```typescript
   * const conversation = await client.realtime.connectConversation(
   *   {
   *     type: 'create',
   *     model: 'omnio-v1',
   *     voice: 'Emma',
   *     instructions: 'You answer the phone for Northwind Couriers.',
   *     input_audio_format: 'mulaw',
   *     input_sample_rate: 8000,
   *     output_audio_format: 'mulaw',
   *     output_sample_rate: 8000,
   *     tools: [hangUpTool],
   *   },
   *   {
   *     playback: new PacedAudioSink({ write: (audio) => call.play(audio), clear: () => call.clear() }),
   *     tool_handlers: { hang_up: (_args, call) => { call.stopAfterPlayback(); return 'ok'; } },
   *     on: { ended: () => call.hangUp() },
   *   }
   * );
   * call.onAudio((chunk) => conversation.sendAudio(chunk));
   * ```
   */
  connectConversation(
    start: ConnectConversationStart,
    options: Omit<ConnectConversationOptions, 'api_key' | 'interactions_ws_url' | 'region'>
  ): Promise<Conversation> {
    return connectConversation(start, {
      ...options,
      api_key: this.options.api_key,
      interactions_ws_url: this.options.interactions_ws_url,
    });
  }

  private async createSingleTtsStream(input: TtsStreamInput): Promise<RealtimeTtsStream> {
    const connection = new RealtimeTtsConnection(
      this.options.api_key,
      this.options.tts_ws_url,
      this.options.tts_defaults ?? {},
      // Node's WebSocket accepts headers, so keep the key out of the subprotocol.
      { auth_transport: 'headers', ...this.options.tts_connection_options }
    );
    return connection._openStream(input, true);
  }

  private async createTtsConnection(): Promise<RealtimeTtsConnection> {
    const connection = new RealtimeTtsConnection(
      this.options.api_key,
      this.options.tts_ws_url,
      this.options.tts_defaults ?? {},
      // Node's WebSocket accepts headers, so keep the key out of the subprotocol.
      { auth_transport: 'headers', ...this.options.tts_connection_options }
    );
    await connection.connect();
    return connection;
  }
}

export { connectConversation } from './connect-conversation.js';
export type {
  ConnectConversationListeners,
  ConnectConversationOptions,
  ConnectConversationStart,
} from './connect-conversation.js';

// Re-export STT session class
export { RealtimeSttSession } from '@soniox/core';

// Re-export TTS classes
export { RealtimeTtsConnection, RealtimeTtsStream } from '@soniox/core';

// Re-export the interaction session
export {
  InteractionSession,
  MAX_AUDIO_MESSAGE_BYTES,
  INTERACTION_CLIENT_MESSAGE_TYPES,
  INTERACTION_SERVER_MESSAGE_TYPES,
  isInteractionServerError,
  resolveInteractionWsUrl,
} from '@soniox/core';

// Re-export the interaction controller and its parts
export {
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
} from '@soniox/core';

// Re-export helpers
export { segmentRealtimeTokens } from '@soniox/core';
export { RealtimeSegmentBuffer } from '@soniox/core';
export { RealtimeUtteranceBuffer } from '@soniox/core';

// Re-export errors
export {
  RealtimeError,
  AuthError,
  BadRequestError,
  QuotaError,
  ConnectionError,
  NetworkError,
  AbortError,
  StateError,
} from '@soniox/core';

/**
 * Types of the Soniox Interactions API.
 *
 * The generated files hold the WebSocket messages, the REST bodies and
 * responses, and the configuration types that they share:
 * `interactions.generated.ts` comes from the AsyncAPI document, and
 * `interactions-rest.generated.ts` from the OpenAPI document. This file adds
 * the types of the session API of the SDK.
 */

import type { AbortError, ConnectionError, RealtimeError } from '../realtime/errors.js';

import type { CreateInteractionResponse } from './interactions-rest.generated.js';
import type {
  InteractionClientMessage,
  InteractionClientToolResultMessage,
  InteractionCreateMessage,
  InteractionErrorMessage,
  InteractionResumeMessage,
  InteractionServerMessage,
} from './interactions.generated.js';
import type { AuthTransport } from './realtime.js';

export type * from './interactions-wire.js';

/**
 * The state of the application, by name.
 *
 * Each value is text of at most 4,000 bytes, or `null` for a part of the
 * application that no longer exists. The application sets the state of a new
 * interaction with
 * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#initial_state | initial_state},
 * and changes it with
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#state | state} messages.
 *
 * @see {@link https://docs.soniox.com/omnio/state | State}
 */
export type InteractionAppState = NonNullable<InteractionCreateMessage['initial_state']>;

/**
 * The connection details that a client needs to join an interaction that the
 * backend created over REST.
 *
 * The grant holds no project API key, and the backend can hand it to a browser.
 * An interaction created with the `webrtc`
 * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#transport | transport}
 * also has a `webrtc_url` and `ice_servers`, for a session with the `webrtc`
 * option.
 */
export type InteractionJoinGrant = Pick<CreateInteractionResponse, 'ws_url' | 'temp_api_key'> &
  Partial<Pick<CreateInteractionResponse, 'webrtc_url' | 'ice_servers'>>;

/**
 * The transport that carries a session: a WebSocket, or a WebRTC peer
 * connection with the audio on audio tracks and the messages on a data channel.
 *
 * @see {@link https://docs.soniox.com/omnio/webrtc | WebRTC}
 */
export type InteractionTransport = 'websocket' | 'webrtc';

/**
 * The health of a connection that is ready, on either transport.
 *
 * - `ok`: the connection works, as far as the SDK knows.
 * - `interrupted`: the connection seems not to reach the server. It can recover, and is then `ok` again.
 */
export type InteractionConnectionHealth = 'ok' | 'interrupted';

/**
 * The WebRTC options of a session that joins an interaction created with the
 * `webrtc` transport.
 *
 * The session connects a peer connection to the `webrtc_url` of the grant,
 * through the TURN servers in `ice_servers`. The user's audio travels on the
 * audio track of the peer connection, and Omnio's speech arrives on the remote
 * audio track. Soniox handles playback of Omnio's speech, and reports the
 * playback position in `playback_position` messages: the session sends no
 * audio messages and no `position` messages.
 *
 * @see {@link https://docs.soniox.com/omnio/webrtc | WebRTC}
 */
export type InteractionWebRtcOptions = {
  /**
   * The track with the user's audio, such as the audio track of a
   * `getUserMedia` stream. The application can set the track later with
   * `InteractionSession.setAudioTrack()`. Without a track, the session sends
   * no audio.
   */
  audio_track?: MediaStreamTrack | null | undefined;
  /**
   * The function that receives the remote audio track with Omnio's speech.
   *
   * In a browser, the application should play the stream with an `<audio>`
   * element: the browser cancels the echo of audio that plays from a WebRTC
   * track through a media element, and not through Web Audio.
   */
  on_audio_track?: ((track: MediaStreamTrack, stream: MediaStream | null) => void) | undefined;
  /**
   * The behavior when the peer connection fails before its data channel
   * opens, for example on a network that blocks the TURN servers.
   *
   * - `'websocket'` joins the interaction over its `ws_url` with the same key.
   *   The session then emits `transport_change`, and carries the audio as on
   *   any WebSocket, in the audio formats of the WebRTC transport.
   * - `'none'` fails the session with a {@link ConnectionError}.
   *
   * @defaultValue 'websocket'
   */
  fallback?: 'websocket' | 'none' | undefined;
  /**
   * The longest time, in milliseconds, that the session waits for the data
   * channel to open, counted from the call of `connect()`. When the time
   * passes first, the peer connection counts as failed.
   *
   * @defaultValue 10000
   */
  connect_timeout_ms?: number | undefined;
  /**
   * The function that creates the peer connection, for a runtime without a
   * global `RTCPeerConnection`, such as Node with a WebRTC package. Without
   * it, the session uses the global `RTCPeerConnection`. When neither exists,
   * the session joins over the WebSocket, as for `fallback: 'websocket'`, or
   * fails with `fallback: 'none'`.
   */
  peer_connection?: ((configuration: RTCConfiguration) => RTCPeerConnection) | undefined;
  /** The `fetch` function for the SDP offers. Without it, the session uses the global `fetch`. */
  fetch?: typeof fetch | undefined;
};

// =============================================================================
// WebSocket messages
// =============================================================================

/** The server message of one `type`. */
export type InteractionServerMessageOf<T extends InteractionServerMessage['type']> = Extract<
  InteractionServerMessage,
  { type: T }
>;

/** A server message of a type that this version of the SDK does not know. */
export type InteractionUnknownMessage = { type: string } & Record<string, unknown>;

/** `Omit` applied to each member of a union, so that the members stay distinct. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * The outcome of a tool call, which the application passes to
 * `InteractionSession.sendToolResult()`.
 *
 * The outcome holds either `result` or `error`, never both. The application
 * can leave out the other field, or set it to `null`.
 *
 * @see {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_result | tool_result}
 */
export type InteractionToolResultOutcome = DistributiveOmit<InteractionClientToolResultMessage, 'type' | 'call_id'>;

// =============================================================================
// Session
// =============================================================================

/**
 * The way a session obtains its interaction, which also determines the key
 * that the session connects with.
 *
 * - With `{ type: 'join' }`, the session opens the `ws_url` of an interaction that the backend created over REST, with its `temp_api_key`. The session sends no first message.
 * - With a {@link https://docs.soniox.com/api-reference/interactions/websocket-api#create | create} or {@link https://docs.soniox.com/api-reference/interactions/websocket-api#resume | resume} message, the session opens the Interactions endpoint with a project API key, and sends the message as the first message on the connection.
 */
export type InteractionStart = { type: 'join' } | InteractionCreateMessage | InteractionResumeMessage;

/** The options of a session. The session does not send them to the server. */
export type InteractionSessionOptions = {
  /**
   * The way the session passes the API key on the WebSocket handshake.
   *
   * @defaultValue 'protocol-list'
   */
  auth_transport?: AuthTransport | undefined;
  /**
   * A signal that cancels the session.
   *
   * When the signal aborts, the session moves to the `cancelled` state,
   * rejects the pending promises of `connect()` and `stop()` with an
   * {@link AbortError}, and emits the error as an `error` event. If the signal
   * has already aborted when the application calls `connect()`, the promise
   * rejects with an `AbortError`, and the session stays in the `idle` state.
   */
  signal?: AbortSignal | undefined;
  /**
   * The longest time, in milliseconds, that the session waits for
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready},
   * counted from the call of `connect()`.
   *
   * If the time passes first, the session moves to the `error` state, and
   * rejects the promise of `connect()` with a {@link ConnectionError}. The
   * timeout limits only the wait of this session, unlike
   * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#connect_timeout_ms | connect_timeout_ms}.
   * The session uses the default for a value that is not a positive number.
   *
   * @defaultValue 20000
   */
  ready_timeout_ms?: number | undefined;
  /**
   * The WebRTC options. When the session joins a grant with a `webrtc_url`
   * and `ice_servers`, the session connects over WebRTC with these options.
   * Without the option, or for a grant without a `webrtc_url`, the session
   * opens the `ws_url`.
   *
   * The session ignores the option when it creates or resumes an interaction
   * with a project API key.
   */
  webrtc?: InteractionWebRtcOptions | undefined;
};

/**
 * The lifecycle state of a session.
 *
 * - `idle` is the initial state. In this state, the session has not opened the connection.
 * - In the `connecting` state, the session has opened the connection, and waits for `interaction_ready`.
 * - In the `ready` state, the interaction is running, and the session sends and receives messages.
 * - In the `ending` state, the application has called `stop()`, and the session waits for `interaction_ended`.
 * - `ended` is a terminal state. The session moves to it when the server sends `interaction_ended`.
 * - `error` is a terminal state. The session moves to it when the server sends an `error` message, the connection fails, or the server does not send `interaction_ready` within `ready_timeout_ms`.
 * - `cancelled` is a terminal state. The session moves to it when the application closes the session, or aborts its signal.
 *
 * | From | Trigger | Guard | To | Effect |
 * | --- | --- | --- | --- | --- |
 * | `idle` | The application calls `connect()`. | The signal has not aborted. | `connecting` | The session opens the connection. With a `create` or `resume` start, the session sends that message after the connection opens. |
 * | `connecting` | The server sends `interaction_ready`. | | `ready` | The session resolves the promise of `connect()`, and emits `interaction_ready`. |
 * | `connecting` | The server sends `interaction_ended`. | | `ended` | The session rejects the promise of `connect()` with a `ConnectionError`, and emits `interaction_ended`. |
 * | `connecting` | `ready_timeout_ms` passes. | | `error` | The session rejects the promise of `connect()` with a `ConnectionError`, and emits `error`. |
 * | `ready` | The application calls `stop()`. | | `ending` | The session sends `stop`. |
 * | `ready`, `ending` | The server sends `interaction_ended`. | | `ended` | The session resolves the promise of `stop()` with the message, and emits `interaction_ended`. |
 * | `connecting`, `ready`, `ending` | The server sends `error`, the connection closes or fails, or a send fails. | | `error` | The session rejects the pending promises of `connect()` and `stop()` with the error, and emits `error`. |
 * | any non-terminal state | The application calls `close()`. | | `cancelled` | The session rejects the pending promises of `connect()` and `stop()` with a `StateError`. |
 * | any non-terminal state | The signal aborts. | | `cancelled` | The session rejects the pending promises of `connect()` and `stop()` with an `AbortError`, and emits `error`. |
 *
 * The session emits `state_change` on every transition, and closes the
 * connection when it moves to a terminal state. In the `ended` state, the
 * async iterator of the session ends. In the `error` and `cancelled` states,
 * the iterator throws the error.
 *
 * The session ignores every trigger that the table does not list. After the
 * session moves to a terminal state, `connect()` rejects with a `StateError`,
 * `stop()` returns the promise of an earlier call or rejects with a
 * `StateError`, and the send methods return `false`.
 */
export type InteractionSessionState = 'idle' | 'connecting' | 'ready' | 'ending' | 'ended' | 'error' | 'cancelled';

/**
 * A server {@link https://docs.soniox.com/api-reference/interactions/websocket-api#error | error}
 * message, as a {@link RealtimeError}.
 *
 * The session maps the `error_code` of the message to the type of the error:
 * 401 to an `AuthError`, 400 to a `BadRequestError`, 402 and 429 to a
 * `QuotaError`, and 408, 500 and 503 to a `NetworkError`. Any other code gives
 * a plain `RealtimeError`. The `raw` property holds the message: the
 * application can branch on `raw.error_type`, and should quote
 * `raw.request_id` in support requests.
 *
 * @see {@link https://docs.soniox.com/omnio/error-handling | Error handling}
 */
export type InteractionServerError = RealtimeError<InteractionErrorMessage>;

/**
 * An error that a session reports through its `error` event.
 *
 * The session reports the failure that ends it: an
 * {@link InteractionServerError}, a {@link ConnectionError} or an
 * {@link AbortError}. The session also reports an error that a listener of
 * another event throws, as the listener threw it, so the event can carry any
 * `Error`. The application can tell the errors of the server apart with
 * `isInteractionServerError()`.
 */
export type InteractionSessionError = InteractionServerError | ConnectionError | AbortError | Error;

/**
 * The handlers of the server messages that a session emits under their own
 * `type`: every known type except `error` and `agent_output_audio`.
 */
export type InteractionServerMessageHandlers = {
  [K in Exclude<InteractionServerMessage['type'], 'error' | 'agent_output_audio'>]: (
    message: InteractionServerMessageOf<K>
  ) => void;
};

/** The events of a session whose names no server message type can take. */
export type InteractionSessionOnlyEvents = {
  /**
   * The session emits this event when it changes its transport, which
   * happens only when a WebRTC peer connection fails before its data channel
   * opens, and the session falls back to the WebSocket. The event carries the
   * error of the peer connection.
   */
  transport_change: (update: { transport: InteractionTransport; cause: Error }) => void;
  /**
   * The session emits this event when its connection is interrupted, and when
   * the connection works again. A connection that does not recover fails the
   * session with an `error` event, without this event.
   *
   * On the WebRTC transport, the connection is interrupted when the peer
   * connection is `disconnected` or `failed`, and works again when the peer
   * connection is `connected` and no ICE restart is running. A session on
   * the WebSocket transport does not notice an interruption by itself. A
   * `BrowserConversation` watches its session for both.
   */
  connection_health_change: (update: { health: InteractionConnectionHealth }) => void;
  /**
   * The session emits this event for every server message of a type that this
   * version of the SDK does not know. The session emits no other event for
   * such a message.
   */
  unknown: (message: InteractionUnknownMessage) => void;
  /** The session emits this event on every transition of its state. */
  state_change: (update: { old_state: InteractionSessionState; new_state: InteractionSessionState }) => void;
  /**
   * The session emits this event for every server message of a known type, as
   * received, before any other event for the message.
   *
   * The event includes the `error` message, and the `agent_output_audio`
   * message with its base64 `audio`.
   */
  message: (message: InteractionServerMessage) => void;
  /**
   * The session emits this event for every JSON message that it sends,
   * including `create` and `resume`. The session does not emit the event for
   * audio.
   */
  sent: (message: InteractionClientMessage) => void;
};

/**
 * The events of a session.
 *
 * The session emits each server message under its `type`, with two
 * exceptions. For
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_audio | agent_output_audio},
 * the `agent_output_audio` event also passes the decoded audio. The session
 * reports an
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#error | error}
 * message through the `error` event, like every other failure.
 */
export type InteractionSessionEvents = InteractionServerMessageHandlers &
  InteractionSessionOnlyEvents & {
    /** The session emits this event for every `agent_output_audio` message, with the decoded audio. */
    agent_output_audio: (audio: Uint8Array, message: InteractionServerMessageOf<'agent_output_audio'>) => void;
    /**
     * The session emits this event when it fails, and when a listener of
     * another event throws.
     *
     * When the session fails, the error is an {@link InteractionServerError}
     * that the session created from an `error` message, a
     * {@link ConnectionError}, or an {@link AbortError}, and the session has
     * moved to the `error` or `cancelled` state. When a listener of another
     * event throws, the session reports the thrown error as it is, and keeps
     * running. Without a listener of this event, the session throws such an
     * error asynchronously.
     */
    error: (error: InteractionSessionError) => void;
  };

/**
 * The server messages that the async iterator of a session yields: every
 * message of a known type except `error`.
 *
 * The iterator throws the error of the session instead.
 */
export type InteractionIteratedMessage = Exclude<InteractionServerMessage, { type: 'error' }>;

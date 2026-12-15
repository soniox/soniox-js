import type { InteractionIceServer } from '../types/interactions-rest.generated.js';
import { INTERACTION_SERVER_MESSAGE_TYPES } from '../types/interactions.generated.js';
import type {
  InteractionClientMessage,
  InteractionClientToolResultMessage,
  InteractionEventMessage,
  InteractionIteratedMessage,
  InteractionJoinGrant,
  InteractionPositionMessage,
  InteractionServerError,
  InteractionServerMessage,
  InteractionServerMessageHandlers,
  InteractionServerMessageOf,
  InteractionSessionEvents,
  InteractionSessionOnlyEvents,
  InteractionSessionOptions,
  InteractionSessionState,
  InteractionStart,
  InteractionStateMessage,
  InteractionToolResultOutcome,
  InteractionConnectionHealth,
  InteractionTransport,
  InteractionUnknownMessage,
  InteractionUserTextMessage,
  InteractionWebRtcOptions,
} from '../types/interactions.js';
import type { AudioData, AuthTransport } from '../types/realtime.js';

import { AsyncEventQueue } from './async-queue.js';
import { decodeBase64ToUint8Array, toUint8Array } from './audio-codec.js';
import { handshakeAuthArg } from './auth.js';
import { TypedEmitter } from './emitter.js';
import { AbortError, ConnectionError, RealtimeError, StateError, mapErrorResponse } from './errors.js';
import { WebRtcLink, peerConnectionFactory } from './interaction/webrtc.js';

const DEFAULT_READY_TIMEOUT_MS = 20000;
const NORMAL_CLOSE_CODE = 1000;
/**
 * The longest wait, in milliseconds, for `interaction_ended` after an `error` message during a running interaction.
 * The server sends `error`, then `interaction_ended`, then closes the connection.
 */
const ERROR_END_GRACE_MS = 1000;

/**
 * The largest binary message, in bytes, that the server accepts.
 *
 * If the session sent a larger message, the server would end the interaction.
 * {@link InteractionSession.sendAudio} splits the audio into messages of at most this size.
 *
 * @see {@link https://docs.soniox.com/omnio/limits-and-quotas | Limits and quotas}
 */
export const MAX_AUDIO_MESSAGE_BYTES = 64 * 1024;

/**
 * The server message types that the SDK knows.
 *
 * The element type of the set excludes the names of the session-only events, so the code fails to compile when a
 * server message type takes the name of a session-only event.
 */
const KNOWN_SERVER_MESSAGE_TYPES: ReadonlySet<string> = new Set<
  Exclude<InteractionServerMessage['type'], keyof InteractionSessionOnlyEvents>
>(INTERACTION_SERVER_MESSAGE_TYPES);

function isKnownServerMessage(
  message: InteractionUnknownMessage
): message is InteractionUnknownMessage & InteractionServerMessage {
  return KNOWN_SERVER_MESSAGE_TYPES.has(message.type);
}

/**
 * Whether an error reports an {@link https://docs.soniox.com/api-reference/interactions/websocket-api#error | error} message of the server.
 *
 * The function returns `true` for a {@link RealtimeError} whose `raw` property holds a message with the `type`
 * `error` and a string `error_type`, and narrows the type of `raw` to that message. A session reports these errors
 * along with its other failures, such as a {@link ConnectionError} or an {@link AbortError}.
 *
 * @param error - The error to test, such as the argument of the `error` event of a session.
 */
export function isInteractionServerError(error: unknown): error is InteractionServerError {
  if (!(error instanceof RealtimeError)) return false;
  const raw = error.raw as { type?: unknown; error_type?: unknown } | null | undefined;
  return raw?.type === 'error' && typeof raw.error_type === 'string';
}

type Ready = InteractionServerMessageOf<'interaction_ready'>;
type Ended = InteractionServerMessageOf<'interaction_ended'>;
type Pending<T> = { resolve: (value: T) => void; reject: (error: Error) => void };
type WebRtcPlan = { url: string; ice_servers: readonly InteractionIceServer[]; options: InteractionWebRtcOptions };

/** The `href` of the global `location`, in a browser. */
function locationHref(): unknown {
  return (globalThis as { location?: { href?: unknown } }).location?.href;
}

/**
 * Resolves the `ws_url` of a grant to an absolute WebSocket URL.
 *
 * The function returns a URL that starts with `ws://` or `wss://` unchanged. The function resolves any other URL
 * against `base` if `base` is a non-empty string, and otherwise parses the URL as an absolute URL. The function then
 * replaces the scheme `http:` with `ws:`, and the scheme `https:` with `wss:`. A backend that proxies the connection
 * can therefore give a relative URL, or an `http:` or `https:` URL.
 *
 * @param wsUrl - The `ws_url` of the grant.
 * @param base - The URL to resolve a relative `wsUrl` against, such as `location.href`. The function ignores a value
 *   that is not a non-empty string.
 * @returns The absolute URL, with the scheme `ws:` or `wss:`.
 * @throws {TypeError} If the function cannot resolve `wsUrl` to an absolute URL, for example because `wsUrl` is
 *   relative and `base` is missing.
 * @throws {TypeError} If the resolved URL has a scheme other than `ws:`, `wss:`, `http:` or `https:`.
 */
export function resolveInteractionWsUrl(wsUrl: string, base?: unknown): string {
  if (/^wss?:\/\//i.test(wsUrl)) return wsUrl;
  let url: URL;
  try {
    url = typeof base === 'string' && base !== '' ? new URL(wsUrl, base) : new URL(wsUrl);
  } catch {
    throw new TypeError(
      `The interaction's ws_url "${wsUrl}" is not an absolute URL: outside a browser, give an absolute ws(s) URL`
    );
  }
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new TypeError(`The interaction's ws_url "${wsUrl}" is not a ws(s) or http(s) URL`);
  }
  return url.href;
}

/**
 * One interaction, over one connection.
 *
 * The session opens the connection, sends the user's audio and the messages of the application, and emits each
 * server message as an event named after the `type` of the message. The session also emits every server message
 * that it knows as a `message` event, and every JSON message that it sends as a `sent` event, for logging. The
 * session does not play Omnio's audio, batch the app state or run tool handlers: the application must do so itself,
 * or use a `Conversation`.
 *
 * The send methods throw a {@link StateError} while the session is in the `idle` or `connecting` state. In the
 * `ready` and `ending` states, the send methods send the message. In a terminal state, the send methods send nothing
 * and return `false`. The lifecycle of the session is described in {@link InteractionSessionState}.
 *
 * The server counts the `output_index` values per connection. In a resumed interaction, the count starts again
 * from 0.
 *
 * @example Join an interaction that the backend created over REST
 * ```typescript
 * const session = InteractionSession.join({ ws_url, temp_api_key });
 * session.on('agent_output_audio', (audio) => player.enqueue(audio));
 * session.on('tool_call', async (call) => {
 *   session.sendToolResult(call.call_id, { result: await run(call) });
 * });
 * const ready = await session.connect();
 * mic.on('chunk', (chunk) => session.sendAudio(chunk));
 * ```
 *
 * @example Create an interaction on the backend, with a project API key
 * ```typescript
 * const session = new InteractionSession(apiKey, interactionsWsUrl, {
 *   type: 'create',
 *   model: 'omnio-v1',
 *   voice: 'Emma',
 *   instructions: 'You answer the phone for Northwind Couriers.',
 * });
 * await session.connect();
 * ```
 */
export class InteractionSession
  extends TypedEmitter<InteractionSessionEvents>
  implements AsyncIterable<InteractionIteratedMessage>
{
  /**
   * Creates a session that joins an interaction created over REST.
   *
   * The grant must hold the `ws_url` and the `temp_api_key` from the response of the create or resume request. The
   * session authenticates with the `temp_api_key`, and sends no {@link https://docs.soniox.com/api-reference/interactions/websocket-api#create | create} or {@link https://docs.soniox.com/api-reference/interactions/websocket-api#resume | resume} message.
   *
   * The `ws_url` can be relative, or have the scheme `http:` or `https:`, for a backend that proxies the connection.
   * In a browser, the method resolves such a URL against `location.href` with {@link resolveInteractionWsUrl}.
   * Outside a browser, the `ws_url` must be absolute.
   *
   * With the `webrtc` option, and a grant that has a `webrtc_url` and `ice_servers`, the session connects over
   * WebRTC: see {@link InteractionWebRtcOptions}. The method resolves a relative `webrtc_url` against
   * `location.href`, as for the `ws_url`.
   *
   * @param grant - The `ws_url` and the `temp_api_key` of the interaction, and its `webrtc_url` and `ice_servers`
   *   for WebRTC.
   * @param options - The options of the session.
   * @returns A session in the `idle` state.
   * @throws {TypeError} If the method cannot resolve the `ws_url` or the `webrtc_url`, for example because the URL is
   *   relative and there is no `location` to resolve it against.
   * @see {@link https://docs.soniox.com/api-reference/interactions/create_interaction | Create an interaction}
   * @see {@link https://docs.soniox.com/omnio/webrtc | WebRTC}
   */
  static join(grant: InteractionJoinGrant, options?: InteractionSessionOptions): InteractionSession {
    const base = locationHref();
    const wsUrl = resolveInteractionWsUrl(grant.ws_url, base);
    const session = new InteractionSession(grant.temp_api_key, wsUrl, { type: 'join' }, options);
    if (options?.webrtc && grant.webrtc_url && grant.ice_servers) {
      let url: string;
      try {
        url =
          typeof base === 'string' && base !== ''
            ? new URL(grant.webrtc_url, base).href
            : new URL(grant.webrtc_url).href;
      } catch {
        throw new TypeError(
          `The interaction's webrtc_url "${grant.webrtc_url}" is not an absolute URL: outside a browser, give an absolute https URL`
        );
      }
      session.webrtcPlan = { url, ice_servers: grant.ice_servers, options: options.webrtc };
      session._transport = 'webrtc';
    }
    return session;
  }

  private readonly apiKey: string;
  private readonly wsUrl: string;
  private readonly start: InteractionStart;
  private readonly authTransport: AuthTransport | undefined;
  private readonly readyTimeoutMs: number;
  private readonly signal: AbortSignal | undefined;

  private ws: WebSocket | null = null;
  /** The bytes that the session has passed to the WebSocket. Text counts one byte per UTF-16 code unit. */
  private sentBytes = 0;
  private rtc: WebRtcLink | null = null;
  private webrtcPlan: WebRtcPlan | null = null;
  private _transport: InteractionTransport = 'websocket';
  private health: InteractionConnectionHealth = 'ok';
  private _state: InteractionSessionState = 'idle';
  private _ready: Ready | null = null;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  /** The server error of a running interaction, held until `interaction_ended` or the grace timeout. */
  private serverError: InteractionServerError | null = null;
  private serverErrorTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingConnect: Pending<Ready> | null = null;
  private pendingStop: Pending<Ended> | null = null;
  private stopPromise: Promise<Ended> | null = null;
  private abortHandler: (() => void) | null = null;

  /**
   * The ids of the tool calls for which the server has sent `tool_cancel` or `tool_result`. The session does not
   * send a tool result for these calls.
   */
  private readonly closedCalls = new Set<string>();

  private readonly queue = new AsyncEventQueue<InteractionIteratedMessage>();
  private iteratorAttached = false;

  /**
   * Creates a session in the `idle` state.
   *
   * The session does not open the connection until the application calls {@link InteractionSession.connect}. If
   * `options` holds a signal, the session listens to the signal from now on. When the signal aborts, the session
   * moves from any non-terminal state, `idle` included, to the `cancelled` state, and emits an `error` event with an
   * {@link AbortError}.
   *
   * @param apiKey - The `temp_api_key` of the interaction to join, or a project API key to create or resume an
   *   interaction.
   * @param wsUrl - The `ws_url` of the interaction to join, or the Interactions WebSocket URL to create or resume an
   *   interaction. The session uses the URL as it is.
   * @param start - `{ type: 'join' }` to join an interaction, or the {@link https://docs.soniox.com/api-reference/interactions/websocket-api#create | create} or {@link https://docs.soniox.com/api-reference/interactions/websocket-api#resume | resume} message
   *   that the session sends first.
   * @param options - The options of the session. If `ready_timeout_ms` is not a positive finite number, the session
   *   uses 20000 milliseconds.
   */
  constructor(apiKey: string, wsUrl: string, start: InteractionStart, options?: InteractionSessionOptions) {
    super();
    this.apiKey = apiKey;
    this.wsUrl = wsUrl;
    this.start = start;
    this.authTransport = options?.auth_transport;
    const readyMs = options?.ready_timeout_ms ?? DEFAULT_READY_TIMEOUT_MS;
    this.readyTimeoutMs = Number.isFinite(readyMs) && readyMs > 0 ? readyMs : DEFAULT_READY_TIMEOUT_MS;
    this.signal = options?.signal;

    if (this.signal) {
      this.abortHandler = () => this.fail(new AbortError(), 'cancelled');
      this.signal.addEventListener('abort', this.abortHandler);
    }
  }

  /** The lifecycle state of the session. See {@link InteractionSessionState}. */
  get state(): InteractionSessionState {
    return this._state;
  }

  /**
   * The transport of the session: `webrtc` for a session that joins with the `webrtc` option a grant that has a
   * `webrtc_url`, and `websocket` otherwise. The transport changes from `webrtc` to `websocket` when the session
   * falls back to the WebSocket, before the server sends `interaction_ready`, and stays the same after it.
   */
  get transport(): InteractionTransport {
    return this._transport;
  }

  /**
   * The WebRTC peer connection of the session, for statistics and diagnostics, or `null` for a session on the
   * WebSocket and in a terminal state. The application must not renegotiate the peer connection.
   */
  get peerConnection(): RTCPeerConnection | null {
    return this.rtc?.pc ?? null;
  }

  /**
   * The {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready} message, after the server has sent it, and `null` before. The message
   * holds the id of the interaction and its audio formats.
   */
  get ready(): Ready | null {
    return this._ready;
  }

  /** The id of the interaction, after the server has sent `interaction_ready`, and `null` before. */
  get interactionId(): string | null {
    return this._ready?.interaction_id ?? null;
  }

  /**
   * Opens the connection, and waits for the server to send {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready}.
   *
   * The session must be in the `idle` state, and the signal of the session must not be aborted. If a precondition
   * does not hold, the method rejects the promise, and the session keeps its state.
   *
   * The session moves to the `connecting` state, starts the ready timeout, and opens the connection with the API key.
   * When the connection opens, the session sends the {@link https://docs.soniox.com/api-reference/interactions/websocket-api#create | create} or {@link https://docs.soniox.com/api-reference/interactions/websocket-api#resume | resume} message of the start, if
   * the start has one. When the server sends `interaction_ready`, the session stops the timeout, moves to the
   * `ready` state, resolves the promise and emits the `interaction_ready` event. The `interaction_ready` listeners
   * run before the code that awaits the promise.
   *
   * On the WebRTC transport, the session connects the peer connection with the `webrtc_url` of the grant, and the
   * server sends `interaction_ready` on the data channel. When the peer connection fails before the data channel
   * opens, the session falls back to the `ws_url`, unless the `fallback` option is `'none'`. The ready timeout covers
   * both attempts.
   *
   * When the promise resolves, the session is in the `ready` state, and {@link InteractionSession.ready} holds the
   * message.
   *
   * When the promise rejects after the session has moved to the `connecting` state, the session is in a terminal
   * state, and the application must create a new session to connect again. The session is in the `ended` state if
   * the server sent {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended} first, in the `cancelled` state if the application called
   * {@link InteractionSession.close} or aborted the signal, and in the `error` state otherwise. The session emits an
   * `error` event for every rejection except the ones that `interaction_ended` and `close()` cause.
   *
   * @returns The `interaction_ready` message.
   * @throws {@link StateError} If the session is in a state other than `idle`, or if the application calls `close()`
   *   before the server sends `interaction_ready`.
   * @throws {@link AbortError} If the signal of the session is aborted before the server sends `interaction_ready`.
   * @throws {@link InteractionServerError} If the server sends an {@link https://docs.soniox.com/api-reference/interactions/websocket-api#error | error} message, for example an
   *   `AuthError` for a used or expired key.
   * @throws {@link ConnectionError} If the session cannot open the connection or send the start message, if the
   *   connection closes or fails, if the server sends `interaction_ended`, or if the ready timeout passes, before the
   *   server sends `interaction_ready`. The ready timeout is `ready_timeout_ms`, 20000 milliseconds by default.
   */
  connect(): Promise<Ready> {
    if (this._state !== 'idle') {
      return Promise.reject(new StateError(`Cannot connect: session is in "${this._state}" state`));
    }
    if (this.signal?.aborted) {
      return Promise.reject(new AbortError());
    }

    const ready = new Promise<Ready>((resolve, reject) => {
      this.pendingConnect = { resolve, reject };
    });
    this.setState('connecting');
    this.readyTimer = setTimeout(
      () => this.fail(new ConnectionError('Timed out waiting for interaction_ready')),
      this.readyTimeoutMs
    );

    const plan = this.webrtcPlan;
    if (plan) this.openWebRtc(plan);
    else this.openWebSocket();
    return ready;
  }

  /**
   * Sends the user's audio, as binary messages.
   *
   * The session must be in the `ready` or `ending` state. The audio must be in the {@link https://docs.soniox.com/api-reference/interactions/create_interaction#input_audio_format | input_audio_format} of
   * the interaction. The session splits the audio into messages of at most {@link MAX_AUDIO_MESSAGE_BYTES} bytes.
   * For empty audio, the session sends nothing and returns `true`. If the connection fails to take a message, the
   * session moves to the `error` state, emits an `error` event, and sends none of the remaining messages.
   *
   * On the WebRTC transport, the user's audio travels on the audio track, and the method sends nothing and returns
   * `false`. See {@link InteractionSession.setAudioTrack}.
   *
   * @param data - The audio.
   * @returns `true` if the session has passed every message to the connection. `false` if the session is in a
   *   terminal state, or if a send failed.
   * @throws {@link StateError} If the session is in the `idle` or `connecting` state.
   */
  sendAudio(data: AudioData): boolean {
    const bytes = toUint8Array(data);
    if (!this.canSend('audio')) return false;
    // The audio travels on the audio track.
    if (this._transport === 'webrtc') return false;
    for (let offset = 0; offset < bytes.byteLength; offset += MAX_AUDIO_MESSAGE_BYTES) {
      if (!this.sendRaw(bytes.subarray(offset, offset + MAX_AUDIO_MESSAGE_BYTES))) return false;
    }
    return true;
  }

  /**
   * Sends the audio of an async iterable, chunk by chunk, with {@link InteractionSession.sendAudio}.
   *
   * The promise resolves when the iterable ends, or when `sendAudio()` returns `false`. In the second case, the
   * method stops reading the iterable.
   *
   * @param source - The audio chunks.
   * @throws {@link StateError} If the iterable yields a chunk while the session is in the `idle` or `connecting` state.
   * @throws The error of the iterable, if the iterable throws.
   */
  async sendStream(source: AsyncIterable<AudioData>): Promise<void> {
    for await (const chunk of source) {
      if (!this.sendAudio(chunk)) break;
    }
  }

  /**
   * Sends text that the user typed, as a {@link https://docs.soniox.com/api-reference/interactions/websocket-api#user_text | user_text} message.
   *
   * The session must be in the `ready` or `ending` state. The server accepts the message only if the interaction has
   * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#typing_enabled | typing_enabled} set. The session sends the text unchanged.
   *
   * @param text - The text.
   * @returns `true` if the session has passed the message to the connection. `false` if the session is in a terminal
   *   state, or if the send failed.
   * @throws {@link StateError} If the session is in the `idle` or `connecting` state.
   */
  sendUserText(text: InteractionUserTextMessage['text']): boolean {
    return this.sendJson({ type: 'user_text', text });
  }

  /**
   * Sends an event, as an {@link https://docs.soniox.com/api-reference/interactions/websocket-api#event | event} message.
   *
   * The session must be in the `ready` or `ending` state. The server accepts a `user` event only if the interaction
   * has {@link https://docs.soniox.com/api-reference/interactions/create_interaction#user_events_enabled | user_events_enabled} set, and a `system` event only if the interaction has
   * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#system_events_enabled | system_events_enabled} set.
   *
   * @param source - The source of the event: `user` or `system`.
   * @param content - The content of the event, of at most 4,000 bytes of UTF-8 by default. The application should
   *   serialize structured data as JSON.
   * @param options.allow_interrupting_user - If `true`, Omnio considers the event immediately, even while the user is
   *   speaking. The session sends the field only if the application sets it.
   * @returns `true` if the session has passed the message to the connection. `false` if the session is in a terminal
   *   state, or if the send failed.
   * @throws {@link StateError} If the session is in the `idle` or `connecting` state.
   * @see {@link https://docs.soniox.com/omnio/events | Events}
   */
  sendEvent(
    source: InteractionEventMessage['source'],
    content: InteractionEventMessage['content'],
    options?: Pick<InteractionEventMessage, 'allow_interrupting_user'>
  ): boolean {
    return this.sendJson({
      type: 'event',
      source,
      content,
      ...(options?.allow_interrupting_user !== undefined && {
        allow_interrupting_user: options.allow_interrupting_user,
      }),
    });
  }

  /**
   * Sends the current state of one part of the application, as a {@link https://docs.soniox.com/api-reference/interactions/websocket-api#state | state} message.
   *
   * The session must be in the `ready` or `ending` state. The session sends the message immediately, and neither
   * batches nor validates the message. Omnio works with the latest content of each name, and does not start to speak
   * because of a `state` message.
   *
   * @param name - The name of the part of the application: 1 to 64 letters, digits, `_`, `.` or `-`. The server
   *   accepts at most 32 names per interaction.
   * @param content - The state, of at most 4,000 bytes of UTF-8, and not blank. `null` clears the name, for a part of
   *   the application that no longer exists.
   * @returns `true` if the session has passed the message to the connection. `false` if the session is in a terminal
   *   state, or if the send failed.
   * @throws {@link StateError} If the session is in the `idle` or `connecting` state.
   * @see {@link https://docs.soniox.com/omnio/state | State}
   */
  sendState(name: InteractionStateMessage['name'], content: InteractionStateMessage['content']): boolean {
    return this.sendJson({ type: 'state', name, content });
  }

  /**
   * Answers a {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_call | tool_call} with a {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_result | tool_result} message.
   *
   * The session must be in the `ready` or `ending` state. If the server has already sent {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_cancel | tool_cancel} or
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_result-1 | tool_result} for the call, the session sends nothing and returns `false`.
   *
   * @param callId - The `call_id` of the `tool_call`.
   * @param outcome - `{ result }` or `{ error }`.
   * @returns `true` if the session has passed the message to the connection. `false` if the server has closed the
   *   call, if the session is in a terminal state, or if the send failed.
   * @throws {@link StateError} If the session is in the `idle` or `connecting` state.
   * @see {@link https://docs.soniox.com/omnio/tools | Tools}
   */
  sendToolResult(
    callId: InteractionClientToolResultMessage['call_id'],
    outcome: InteractionToolResultOutcome
  ): boolean {
    if (this.closedCalls.has(callId)) return false;
    return this.sendJson({ type: 'tool_result', call_id: callId, ...outcome });
  }

  /**
   * Reports the part of one output of Omnio that the user has heard, as a {@link https://docs.soniox.com/api-reference/interactions/websocket-api#position | position} message.
   *
   * The session must be in the `ready` or `ending` state. The application should report the position about every
   * 250 milliseconds while the output plays. The application must report the position with `done` set to `true`
   * after the output has finished playing, and right after the application stops playing the output for an
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_cancel | agent_output_cancel}. The application can send the final reports after it calls
   * {@link InteractionSession.stop}, while the session is in the `ending` state.
   *
   * On the WebRTC transport, Soniox handles playback, and reports the playback position in
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#playback_position | playback_position}
   * messages. The method then sends nothing and returns `false`.
   *
   * @param outputIndex - The `output_index` of the output.
   * @param playedSeconds - The part of the output that the user has heard, in seconds from the start of the output.
   * @param done - `true` if the output has finished playing, or the application has stopped playing it.
   * @returns `true` if the session has passed the message to the connection. `false` if the session is in a terminal
   *   state, or if the send failed.
   * @throws {@link StateError} If the session is in the `idle` or `connecting` state.
   * @see {@link https://docs.soniox.com/omnio/playback-and-interruptions | Playback and interruptions}
   */
  reportPosition(
    outputIndex: InteractionPositionMessage['output_index'],
    playedSeconds: InteractionPositionMessage['played_s'],
    done: InteractionPositionMessage['done']
  ): boolean {
    if (this._transport === 'webrtc') {
      // Soniox handles playback, and the server ignores position reports.
      this.canSend('position');
      return false;
    }
    return this.sendJson({ type: 'position', output_index: outputIndex, played_s: playedSeconds, done });
  }

  /**
   * Stops Omnio's speech, with a {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop_agent_output | stop_agent_output} message.
   *
   * The session must be in the `ready` or `ending` state. The server stops the current output of Omnio and the
   * outputs that Omnio has queued after it. The interaction continues.
   *
   * @returns `true` if the session has passed the message to the connection. `false` if the session is in a terminal
   *   state, or if the send failed.
   * @throws {@link StateError} If the session is in the `idle` or `connecting` state.
   */
  stopAgentOutput(): boolean {
    return this.sendJson({ type: 'stop_agent_output' });
  }

  /**
   * Ends the interaction.
   *
   * The session must be in the `ready` state. If an earlier call of this method has moved the session to the
   * `ending` state, the method returns the promise of that call, in any state.
   *
   * The session moves to the `ending` state and sends {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop | stop}. The server then sends its remaining
   * messages, followed by {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended}. The session waits for `interaction_ended` without a time
   * limit; the application can call {@link InteractionSession.close} to stop waiting. The application must report
   * the final playback positions before it calls this method, because Omnio uses the reported positions to track
   * the part of each output that the user heard.
   *
   * When the promise resolves, the session is in the `ended` state, and the session has closed the connection.
   *
   * When the promise rejects, the session is in the `error` or `cancelled` state. The session has emitted an `error`
   * event, unless the application called `close()`. In every case the session is in a terminal state, and the
   * application must create a new session to continue the conversation.
   *
   * @returns The `interaction_ended` message.
   * @throws {@link StateError} If the session is in a state other than `ready` and no earlier call has moved it to
   *   the `ending` state, or if the application calls `close()` before the server sends `interaction_ended`.
   * @throws {@link ConnectionError} If the session cannot send `stop`, or if the connection closes or fails before
   *   the server sends `interaction_ended`.
   * @throws {@link InteractionServerError} If the server sends an {@link https://docs.soniox.com/api-reference/interactions/websocket-api#error | error} message before
   *   `interaction_ended`.
   * @throws {@link AbortError} If the signal of the session aborts before the server sends `interaction_ended`.
   */
  stop(): Promise<Ended> {
    if (this.stopPromise) return this.stopPromise;
    if (this._state !== 'ready') {
      return Promise.reject(new StateError(`Cannot stop: session is in "${this._state}" state`));
    }
    this.stopPromise = new Promise<Ended>((resolve, reject) => {
      this.pendingStop = { resolve, reject };
    });
    this.setState('ending');
    this.sendJson({ type: 'stop' });
    return this.stopPromise;
  }

  /**
   * Sets the track with the user's audio, on the WebRTC transport.
   *
   * The session sends the audio of the track from now on, and replaces the track of `audio_track` or of an earlier
   * call. With `null`, the session sends no audio. Before the session connects, the method sets the track that the
   * session connects with. On the WebSocket transport, the method does nothing: the application sends the audio with
   * {@link InteractionSession.sendAudio}.
   *
   * @param track - The track, or `null`.
   * @returns A promise that resolves when the peer connection sends the track.
   */
  setAudioTrack(track: MediaStreamTrack | null): Promise<void> {
    const plan = this.webrtcPlan;
    if (!plan || this._transport !== 'webrtc') return Promise.resolve();
    this.webrtcPlan = { ...plan, options: { ...plan.options, audio_track: track } };
    return this.rtc?.setAudioTrack(track) ?? Promise.resolve();
  }

  /**
   * Restarts ICE on the WebRTC transport, to move the connection to a new network path.
   *
   * The application should call the method when the device changes networks, for example on the `online` event of
   * the browser. The session also restarts ICE on its own when the connection fails, when the connection stays
   * disconnected for 2 seconds, and when the server sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#ice_restart | ice_restart}. The method
   * does nothing on the WebSocket transport, and before the data channel opens.
   *
   * @see {@link https://docs.soniox.com/omnio/webrtc#recover-from-a-network-change | Recover from a network change}
   */
  restartIce(): void {
    this.rtc?.restartIce();
  }

  /**
   * Closes the connection immediately, without sending {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop | stop}.
   *
   * If the session is in a terminal state, the method does nothing. Otherwise the session moves to the `cancelled`
   * state, rejects the pending promises of `connect()` and `stop()` with a {@link StateError}, makes the iterator
   * throw the same error, and closes the connection, if the connection is open. The session does not emit an `error`
   * event. If the session was in the `ready` or `ending` state, the server ends the interaction with the end reason
   * `client_disconnect`.
   */
  close(): void {
    if (this.isTerminal()) return;
    this.settle('cancelled', new StateError('Session closed'));
  }

  /**
   * The amount of data that the session has passed to the WebSocket, and the part of it that the WebSocket has not
   * passed to the network. Both are 0 on the WebRTC transport.
   *
   * @internal
   */
  get outgoing(): { sent_bytes: number; buffered_bytes: number } {
    return { sent_bytes: this.sentBytes, buffered_bytes: this.ws?.bufferedAmount ?? 0 };
  }

  /**
   * Emits `connection_health_change`, when the health changes. The method does nothing unless the session is in the
   * `ready` or `ending` state.
   *
   * @internal
   */
  reportHealth(health: InteractionConnectionHealth): void {
    if ((this._state !== 'ready' && this._state !== 'ending') || this.health === health) return;
    this.health = health;
    this.emit('connection_health_change', { health });
  }

  /**
   * Reports the connection as interrupted on the WebRTC transport, until it is connected after an ICE restart or a
   * change of its state. The method does nothing on the WebSocket transport.
   *
   * @internal
   */
  interruptWebRtc(): void {
    this.rtc?.interrupt();
  }

  /**
   * Returns an iterator over the server messages.
   *
   * The session queues messages for the iterator only after the application has called this method. The application
   * should therefore create the iterator before it calls `connect()`, to receive {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready}.
   * The iterator yields the server messages that the session knows, in the order the server sent them, except
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#error | error} messages. The iterator does not yield messages of unknown types; the session emits those only
   * as `unknown` events.
   *
   * After the server sends {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended}, the iterator yields the queued messages and
   * `interaction_ended`, and then ends. If the session moves to the `error` or `cancelled` state, the iterator drops
   * the queued messages and throws the error of the session, such as the error of an `error` message.
   *
   * When the application ends the iteration early, the session stops queueing messages and drops the queued ones.
   * All iterators of a session share one queue, so the application should use one iterator at a time.
   */
  [Symbol.asyncIterator](): AsyncIterator<InteractionIteratedMessage> {
    this.iteratorAttached = true;
    const inner = this.queue[Symbol.asyncIterator]();
    return {
      next: () => inner.next(),
      return: (value?: InteractionIteratedMessage) => {
        this.iteratorAttached = false;
        this.queue.clear();
        return inner.return?.(value) ?? Promise.resolve({ value: value as InteractionIteratedMessage, done: true });
      },
    };
  }

  // ---------------------------------------------------------------------------

  private openWebSocket(): void {
    let ws: WebSocket;
    try {
      // The lib typings only know the `protocols` form; `'headers'` relies on the
      // runtime accepting an options bag here, which the wrapping package vouches for.
      ws = new WebSocket(this.wsUrl, handshakeAuthArg(this.apiKey, this.authTransport) as string[]);
      ws.binaryType = 'arraybuffer';
    } catch (error) {
      this.fail(new ConnectionError('Failed to create WebSocket', error));
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      if (this.ws === ws && this.start.type !== 'join') {
        this.sendMessage(this.start);
      }
    });
    ws.addEventListener('message', (event: MessageEvent) => {
      if (this.ws === ws) this.handleMessage(event);
    });
    ws.addEventListener('close', () => {
      if (this.ws === ws) this.handleDrop('closed');
    });
    ws.addEventListener('error', () => {
      if (this.ws === ws) this.handleDrop('failed');
    });
  }

  private openWebRtc(plan: WebRtcPlan): void {
    const create = peerConnectionFactory(plan.options);
    if (!create) {
      this.webRtcUnavailable(
        plan,
        new ConnectionError('WebRTC is not available: this runtime has no RTCPeerConnection')
      );
      return;
    }
    let link: WebRtcLink | null = null;
    try {
      link = new WebRtcLink(
        { url: plan.url, ice_servers: plan.ice_servers, api_key: this.apiKey, options: plan.options },
        create,
        {
          open: () => {},
          message: (data) => {
            if (this.rtc === link) this.handleData(data);
          },
          track: (track, stream) => {
            if (this.rtc === link) plan.options.on_audio_track?.(track, stream);
          },
          unavailable: (error) => {
            if (this.rtc !== link) return;
            this.rtc = null;
            this.webRtcUnavailable(plan, error);
          },
          health: (health) => {
            if (this.rtc === link) this.reportHealth(health);
          },
          drop: (error) => {
            if (this.rtc === link) this.fail(error);
          },
        }
      );
    } catch (error) {
      this.webRtcUnavailable(plan, new ConnectionError('Failed to create the WebRTC connection', error));
      return;
    }
    this.rtc = link;
    void link.start();
  }

  /** Falls back to the WebSocket when the peer connection fails before the data channel opens, or fails. */
  private webRtcUnavailable(plan: WebRtcPlan, error: ConnectionError): void {
    if (this._state !== 'connecting') return;
    if (plan.options.fallback === 'none') {
      this.fail(error);
      return;
    }
    this._transport = 'websocket';
    this.emit('transport_change', { transport: 'websocket', cause: error });
    if (this._state === 'connecting') this.openWebSocket();
  }

  private handleMessage(event: MessageEvent): void {
    this.handleData(event.data);
  }

  private handleData(data: unknown): void {
    if (typeof data !== 'string') return;
    let message: InteractionUnknownMessage;
    try {
      message = JSON.parse(data) as InteractionUnknownMessage;
    } catch {
      return;
    }
    if (typeof message !== 'object' || message === null || typeof message.type !== 'string') return;

    if (!isKnownServerMessage(message)) {
      this.emit('unknown', message);
      return;
    }
    this.emit('message', message);

    switch (message.type) {
      case 'interaction_ready':
        if (this._state !== 'connecting') return;
        this._ready = message;
        this.clearReadyTimer();
        this.setState('ready');
        this.pendingConnect?.resolve(message);
        this.pendingConnect = null;
        this.deliver(message.type, message);
        return;

      case 'interaction_ended':
        if (this.serverError) {
          // The end that follows a server error: the session fails with the error, after the
          // `message` event has carried the end to the listeners.
          this.fail(this.serverError);
          return;
        }
        this.enqueue(message);
        this.settle('ended', new ConnectionError(`Interaction ended before it was ready: ${message.reason}`), message);
        this.emit('interaction_ended', message);
        return;

      case 'error': {
        const error = mapErrorResponse(message);
        if ((this._state !== 'ready' && this._state !== 'ending') || this.serverError) {
          this.fail(error);
          return;
        }
        // During a running interaction the server sends `interaction_ended` after `error`. The session waits
        // for it, for at most ERROR_END_GRACE_MS, so that listeners of `message` see the end reason.
        this.serverError = error;
        this.serverErrorTimer = setTimeout(() => this.fail(error), ERROR_END_GRACE_MS);
        return;
      }

      case 'agent_output_audio':
        this.emit('agent_output_audio', decodeBase64ToUint8Array(message.audio), message);
        this.enqueue(message);
        return;

      case 'tool_cancel':
      case 'tool_result':
        this.closedCalls.add(message.call_id);
        this.deliver(message.type, message);
        return;

      case 'ice_restart':
        this.rtc?.restartIce();
        this.deliver(message.type, message);
        return;

      default:
        this.deliver(message.type, message);
    }
  }

  /** Emits a message as the event of its type, and queues the message for the iterator. */
  private deliver<T extends keyof InteractionServerMessageHandlers>(
    type: T,
    message: InteractionServerMessageOf<T>
  ): void {
    // TypeScript cannot resolve the handler of a generic `T` to its parameters;
    // the signature of `deliver` ties `message` to `type` instead.
    (this.emit as (event: T, message: InteractionServerMessageOf<T>) => void)(type, message);
    this.enqueue(message);
  }

  /**
   * Queues a message for the iterator. The method queues nothing while no iterator is attached, because nothing
   * drains the queue of a session that the application uses only through listeners.
   */
  private enqueue(message: InteractionIteratedMessage): void {
    if (this.iteratorAttached) this.queue.push(message);
  }

  /**
   * Handles a connection that closed or failed before the server sent `interaction_ended` or `error`. The session
   * moves to the `error` state with a {@link ConnectionError}.
   */
  private handleDrop(how: 'closed' | 'failed'): void {
    if (this.serverError) {
      this.fail(this.serverError);
      return;
    }
    const when = this._state === 'connecting' ? 'before the interaction was ready' : 'unexpectedly';
    this.fail(new ConnectionError(`The connection ${how} ${when}`));
  }

  private canSend(what: string): boolean {
    if (this._state === 'idle' || this._state === 'connecting') {
      throw new StateError(`Cannot send ${what}: session is in "${this._state}" state`);
    }
    return !this.isTerminal();
  }

  private sendJson(message: Exclude<InteractionClientMessage, { type: 'create' | 'resume' }>): boolean {
    if (!this.canSend(message.type)) return false;
    return this.sendMessage(message);
  }

  private sendMessage(message: InteractionClientMessage): boolean {
    if (!this.sendRaw(JSON.stringify(message))) return false;
    this.emit('sent', message);
    return true;
  }

  private sendRaw(data: string | Uint8Array): boolean {
    const rtc = this.rtc;
    if (rtc) {
      if (typeof data !== 'string') return false;
      try {
        rtc.send(data);
        return true;
      } catch (error) {
        this.fail(new ConnectionError('WebRTC data channel send failed', error));
        return false;
      }
    }
    const ws = this.ws;
    if (!ws) return false;
    try {
      ws.send(data);
      this.sentBytes += typeof data === 'string' ? data.length : data.byteLength;
      return true;
    } catch (error) {
      this.fail(new ConnectionError('WebSocket send failed', error));
      return false;
    }
  }

  private fail(error: RealtimeError, finalState: 'error' | 'cancelled' = 'error'): void {
    if (this.isTerminal()) return;
    this.settle(finalState, error);
    this.emit('error', error);
  }

  /**
   * Moves the session to a terminal state, and releases the resources of the session.
   *
   * The method stops the ready timeout, stops listening to the abort signal, and moves the session to `finalState`.
   * The method then rejects the pending promise of `connect()` with `error`. If `ended` is given, the method resolves
   * the pending promise of `stop()` with `ended`; otherwise the method rejects that promise with `error`. The method
   * ends the iterator normally in the `ended` state, and with `error` in the other states. Last, the method closes
   * the connection with the code 1000.
   *
   * The method runs at most once per session. `fail()` and `close()` call it only in a non-terminal state, and the
   * message handler runs only while the connection is current, which ends here.
   *
   * @param finalState - The terminal state.
   * @param error - The error for the pending promises and the iterator. In the `ended` state, the error rejects only
   *   a pending `connect()`.
   * @param ended - The `interaction_ended` message, in the `ended` state.
   */
  private settle(finalState: 'ended' | 'error' | 'cancelled', error: Error, ended?: Ended): void {
    this.clearReadyTimer();
    if (this.serverErrorTimer) {
      clearTimeout(this.serverErrorTimer);
      this.serverErrorTimer = null;
    }
    if (this.signal && this.abortHandler) {
      this.signal.removeEventListener('abort', this.abortHandler);
      this.abortHandler = null;
    }

    this.setState(finalState);

    this.pendingConnect?.reject(error);
    this.pendingConnect = null;
    if (ended) this.pendingStop?.resolve(ended);
    else this.pendingStop?.reject(error);
    this.pendingStop = null;

    if (finalState === 'ended') this.queue.end();
    else this.queue.abort(error);

    const rtc = this.rtc;
    this.rtc = null;
    rtc?.close();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close(NORMAL_CLOSE_CODE);
      } catch {
        // Already closing
      }
    }
  }

  private clearReadyTimer(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
  }

  private isTerminal(): boolean {
    return this._state === 'ended' || this._state === 'error' || this._state === 'cancelled';
  }

  private setState(newState: InteractionSessionState): void {
    if (this._state === newState) return;
    const oldState = this._state;
    this._state = newState;
    this.emit('state_change', { old_state: oldState, new_state: newState });
  }
}

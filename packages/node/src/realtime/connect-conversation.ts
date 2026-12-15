import {
  Conversation,
  InteractionSession,
  connectTargetFromGrant,
  resolveConnectionConfig,
  resolveInteractionPlayback,
} from '@soniox/core';
import type {
  InteractionClientGrant,
  ConversationConnectTarget,
  ConversationEvents,
  ConversationOptions,
  InteractionCreateMessage,
  InteractionJoinGrant,
  ConversationPlaybackChoice,
  InteractionResumeMessage,
  InteractionSessionOptions,
  SonioxRegion,
} from '@soniox/core';

/**
 * The start of a {@link connectConversation} call: a {@link https://docs.soniox.com/api-reference/interactions/websocket-api#create | create} or {@link https://docs.soniox.com/api-reference/interactions/websocket-api#resume | resume} message, or the grant
 * of an interaction to join.
 */
export type ConnectConversationStart =
  InteractionCreateMessage | InteractionResumeMessage | InteractionJoinGrant | InteractionClientGrant;

/** The listeners of a {@link connectConversation} call, by event. The function attaches them before it connects. */
export type ConnectConversationListeners = Partial<{
  [E in keyof ConversationEvents]: ConversationEvents[E];
}>;

/** The options of {@link connectConversation}. */
export type ConnectConversationOptions = Omit<ConversationOptions, 'playback'> & {
  /**
   * The destination of Omnio's audio: a sink, `'assume_heard'` or `'none'`. The choice decides the part of each output
   * that Omnio assumes the user heard, as {@link connectConversation} describes.
   */
  playback: ConversationPlaybackChoice;
  /**
   * The listeners that the function attaches to the conversation before the conversation connects.
   *
   * The conversation emits `ready` before the promise of {@link connectConversation} resolves, and can emit the
   * events of the next messages too, such as the opening {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_start | agent_output_start} and its audio. A listener
   * that the application adds later with `conversation.on()` misses these events.
   *
   * If `on` is a function, the function receives the conversation before the conversation connects, and returns the
   * listeners. The application can use a function for listeners that act on the conversation, such as a `ready`
   * listener that calls `conversation.close()` to refuse an audio format.
   */
  on?: ConnectConversationListeners | ((conversation: Conversation) => ConnectConversationListeners) | undefined;
  /**
   * A signal that cancels the session.
   *
   * If the signal aborts before the server sends `interaction_ready`, the promise of {@link connectConversation}
   * rejects with an `AbortError`. If the signal aborts later, the conversation ends with the cause `error`. The option
   * is the same as `session_options.signal`, which wins when the application sets both.
   */
  signal?: AbortSignal | undefined;
  /**
   * The options of the session. Unless the options set `auth_transport`, the session sends the API key in the
   * `Authorization` header, as with `auth_transport: 'headers'`.
   */
  session_options?: InteractionSessionOptions | undefined;
  /**
   * The project API key, to create or resume an interaction.
   *
   * If the option is not set, the function reads the `SONIOX_API_KEY` environment variable. To join a grant, the
   * function needs no project API key: the session uses the temporary API key of the grant.
   */
  api_key?: string | undefined;
  /**
   * The Interactions WebSocket URL, to create or resume an interaction.
   *
   * If the option is not set, the function reads the `SONIOX_INTERACTIONS_WS_URL` environment variable, and
   * otherwise uses the URL of the region. To join a grant, the function uses the `ws_url` of the grant.
   */
  interactions_ws_url?: string | undefined;
  /**
   * The region whose Interactions WebSocket URL the function uses to create or resume an interaction.
   *
   * If the option is not set, the function reads the `SONIOX_REGION` environment variable, and otherwise uses the
   * United States. The function applies the `SONIOX_BASE_DOMAIN` environment variable, if it is set.
   */
  region?: SonioxRegion | undefined;
};

function env(name: string): string | undefined {
  return typeof process !== 'undefined' ? process.env[name] : undefined;
}

/**
 * Runs a conversation with Omnio on the backend.
 *
 * The function creates or resumes an interaction with the project API key, or joins the interaction of a grant with
 * the temporary API key of the grant. The function returns a {@link Conversation} that runs the `function` tools
 * with the tool handlers, batches the app state and reports the playback positions.
 * `client.realtime.connectConversation` behaves the same, with the API key and the Interactions WebSocket URL of the
 * client.
 *
 * The function creates the conversation, attaches the listeners of `on`, and starts the conversation. The promise
 * resolves after the server has sent {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready}, and the conversation has flushed the app state
 * and attached the playback sink. The application should pass the listeners for `ready` in `on`: a listener that
 * the application adds after the promise resolves misses `ready`, and can miss the messages that followed it.
 *
 * The `playback` option is required, because it decides the part of each output that Omnio assumes the user heard:
 *
 * - A sink, such as `PacedAudioSink` or `ReportedAudioSink`, plays the audio and reports the part that the user
 *   heard. Omnio trims an interrupted output to that position.
 * - With `'assume_heard'`, the conversation reports each output as fully heard when the output ends. The
 *   application can use this choice when it plays no audio, or does not know the playback position. The choice
 *   requires the output format `pcm_s16le`, `pcm_f32le`, `mulaw` or `alaw`. With an encoded output format, such as
 *   `mp3` or `opus`, the promise rejects.
 * - With `'none'`, the conversation reports no positions. Omnio then assumes that the user heard none of any
 *   output.
 *
 * The `message` event of the conversation carries every JSON message, including {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_audio | agent_output_audio}
 * without its audio. A bridge that forwards messages should skip that entry, and forward the `agent_output_audio`
 * event, which carries the decoded audio and the message.
 *
 * When the promise rejects after the function has created the conversation, the conversation has ended with the
 * cause `error`, and has emitted `error` and `ended` to the listeners of `on`.
 *
 * @param start - A {@link https://docs.soniox.com/api-reference/interactions/websocket-api#create | create} or {@link https://docs.soniox.com/api-reference/interactions/websocket-api#resume | resume} message, or the grant of an interaction created over
 *   REST. The `ws_url` of the grant must be absolute, with the scheme `ws:`, `wss:`, `http:` or `https:`.
 * @param options - The options of the conversation, the required `playback`, the listeners in `on`, and, to create
 *   or resume an interaction, the API key and the URL.
 * @returns The conversation. The conversation is in the `live` state, unless a listener of `on` has stopped or closed it.
 * @throws {Error} If `start` is a `create` or `resume` message and there is no API key. The function creates no
 *   conversation.
 * @throws {TypeError} If the `ws_url` of the grant is relative.
 * @throws The error of the session, such as a `ConnectionError`, an `InteractionServerError` or an `AbortError`, if
 *   the connection fails before the server sends `interaction_ready`.
 * @throws {Error} If `playback` is `'assume_heard'` and the output format of the interaction is an encoded format.
 *
 * @example A phone bridge that joins a grant its backend created
 * ```typescript
 * import { connectConversation, ReportedAudioSink } from '@soniox/node';
 *
 * const playback = new ReportedAudioSink({
 *   write: (audio, output_index, message) => phone.play(audio, message.timestamps),
 *   clear: () => phone.clear(),
 * });
 * const conversation = await connectConversation(grant, {
 *   playback,
 *   tool_handlers: { hang_up: (_args, call) => { call.stopAfterPlayback(); return 'ok'; } },
 *   signal: hangUp.signal, // the user may hang up while it connects
 *   on: (conversation) => ({
 *     ready: (ready) => {
 *       if (ready.output_sample_rate !== 8000) conversation.close();
 *       else phone.answer();
 *     },
 *     ended: () => phone.hangUp(),
 *   }),
 * });
 * phone.on('audio', (chunk) => conversation.sendAudio(chunk));
 * phone.on('played', (m) => playback.progress(m.output_index, m.played_s));
 * ```
 */
export async function connectConversation(
  start: ConnectConversationStart,
  options: ConnectConversationOptions
): Promise<Conversation> {
  const { playback, on, signal, session_options, api_key, interactions_ws_url, region, ...controllerOptions } = options;
  const sessionOptions: InteractionSessionOptions = { auth_transport: 'headers', ...session_options };
  const sessionSignal = session_options?.signal ?? signal;
  if (sessionSignal) sessionOptions.signal = sessionSignal;
  let connect: () => ConversationConnectTarget;
  if ('ws_url' in start) {
    connect = () => connectTargetFromGrant(start, sessionOptions);
  } else {
    const key = api_key ?? env('SONIOX_API_KEY');
    if (!key) {
      throw new Error(
        'connectConversation needs an API key to create or resume an interaction: pass api_key or set SONIOX_API_KEY. Joining a grant needs none.'
      );
    }
    const url =
      interactions_ws_url ??
      env('SONIOX_INTERACTIONS_WS_URL') ??
      resolveConnectionConfig({
        api_key: key,
        region: region ?? env('SONIOX_REGION'),
        base_domain: env('SONIOX_BASE_DOMAIN'),
      }).interactions_ws_url;
    connect = () => ({
      session: new InteractionSession(key, url, start, sessionOptions),
      initial_state: start.initial_state,
      resumed: start.type === 'resume',
    });
  }

  const controller = new Conversation({
    ...controllerOptions,
    playback: resolveInteractionPlayback(playback),
  });
  const listeners = typeof on === 'function' ? on(controller) : on;
  for (const [event, listener] of Object.entries(listeners ?? {})) {
    if (typeof listener === 'function') {
      controller.on(event as keyof ConversationEvents, listener);
    }
  }
  await controller.start(connect);
  return controller;
}

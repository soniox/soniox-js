/**
 * Types of the Interactions helpers: the conversation, the app-state manager
 * and the playback bookkeeping. These helpers sit above one
 * `InteractionSession`, and outlive it.
 */

import type { InteractionSession } from '../realtime/interaction.js';

import type { InteractionIceServer } from './interactions-rest.generated.js';
import type {
  InteractionAgentOutputAudioMessage,
  InteractionClientMessage,
  InteractionFunctionTool,
  InteractionOutputAudioFormat,
  InteractionReadyMessage,
  InteractionServerMessage,
  InteractionTranscriptAgentOutput,
  InteractionTranscriptEvent,
  InteractionTranscriptInterruption,
  InteractionTranscriptToolCall,
  InteractionTranscriptToolResult,
  InteractionTranscriptUserInput,
  InteractionTool,
  InteractionWebSocketEndReason,
} from './interactions.generated.js';
import type { InteractionAppState, InteractionTransport } from './interactions.js';

/**
 * The connection details that the backend hands to a client.
 *
 * The functions `createGrant()`, `resumeGrant()` and `toClientGrant()` of the
 * Node SDK make a grant. A grant holds no tool URLs, headers or instructions,
 * and the backend can hand it to a browser. The backend can add fields of its
 * own.
 */
export type InteractionClientGrant = {
  /** The id of the interaction. */
  interaction_id: string;
  /**
   * The URL of the connection to the interaction.
   *
   * Where a global `location` exists, as in a browser, the URL can also be
   * relative, or use `http:` or `https:`, for a backend that proxies the
   * WebSocket. The session then resolves the URL against `location.href`, and
   * replaces `http:` with `ws:` and `https:` with `wss:`. Elsewhere, the URL
   * must be absolute.
   */
  ws_url: string;
  /** The single-use temporary API key that the client connects with. */
  temp_api_key: string;
  /**
   * The URL to which the client sends the SDP offer of its WebRTC peer
   * connection, for an interaction created with the `webrtc`
   * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#transport | transport}.
   * The grant leaves the field out for an interaction on the WebSocket
   * transport.
   *
   * @see {@link https://docs.soniox.com/omnio/webrtc | WebRTC}
   */
  webrtc_url?: string | undefined;
  /**
   * The TURN servers through which the WebRTC peer connection relays its
   * media, for an interaction created with the `webrtc` transport. The grant
   * leaves the field out for an interaction on the WebSocket transport.
   */
  ice_servers?: InteractionIceServer[] | undefined;
  /** The time before which the client must connect. */
  expires_at: string;
  /** The interaction model that Soniox resolved for the interaction. */
  model?: string | undefined;
  /** The longest time that the interaction can stay connected, in milliseconds. */
  max_duration_ms?: number | undefined;
  /**
   * The
   * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#initial_state | initial_state}
   * that the backend created the interaction with. The conversation counts
   * these names as sent.
   */
  initial_state?: InteractionAppState | null | undefined;
  /**
   * The id of the interaction that this interaction resumes, or `null`.
   *
   * When the field is set, the conversation sends `null` for each cleared
   * app-state name that `initial_state` does not hold, to clear the name that
   * the earlier interaction may still hold.
   */
  resumed_from?: string | null | undefined;
};

/**
 * The content of one app-state name, as the application passes it to
 * `setAppState()`.
 *
 * The app-state manager keeps a string as it is, and serializes an object or
 * an array as JSON. The value `null` clears the name. The manager ignores
 * `undefined`.
 */
export type ConversationAppStateContent = string | Record<string, unknown> | unknown[] | null | undefined;

/**
 * One app-state name, and its status with the connected interaction.
 *
 * - `sent`: the interaction holds this content. The manager sent the content, or the content was in `initial_state`. A cleared name that the interaction never held is also in this status.
 * - `unsent`: the manager has not sent the content yet, or no connection is attached.
 * - `rejected`: the server rejected this content with {@link https://docs.soniox.com/api-reference/interactions/websocket-api#state_rejected | state_rejected}. The manager does not send this content again, and sends the next content that the application sets.
 */
export type ConversationAppStateRow = {
  /** The app-state name. */
  name: string;
  /** The content of the name, or `null` for a cleared name. */
  content: string | null;
  /** The status of the content with the connected interaction. */
  status: 'sent' | 'unsent' | 'rejected';
  /** The `reason` of the `state_rejected` message, for a row in the `rejected` status. */
  reason?: string | undefined;
};

/**
 * The app state, by name, in the order in which the application first set
 * each name.
 *
 * The manager replaces the view on every change.
 */
export type ConversationAppStateView = {
  /** One row for each name that the application has set, including the cleared names. */
  rows: readonly ConversationAppStateRow[];
  /** Whether a connection is attached. While a connection is attached, the manager sends changes. */
  live: boolean;
};

/**
 * The state of the application, by name, which the conversation keeps in step
 * with the connected interaction.
 *
 * The `appState` property of a conversation holds the manager. The manager
 * handles each name on its own. The manager sends at once the change of a
 * name that it has not sent or changed for `debounce_ms`. The manager sends the
 * changes that follow within `debounce_ms` as one message, after the name has
 * not changed for `debounce_ms`, and at most `max_wait_ms` after the first of
 * them. The method `flush()` sends every pending change at once. The
 * conversation calls `flush()` when a connection becomes ready, and before
 * each message that can draw a response from Omnio, so that Omnio reads the
 * current state when it responds.
 *
 * The state outlives connections. While no connection is attached, the
 * manager keeps the changes, and sends them after the next connection is
 * ready.
 *
 * The manager works as an external store: `subscribe` and `getSnapshot` are
 * bound functions.
 *
 * @see {@link https://docs.soniox.com/omnio/state | State}
 */
export interface ConversationAppStateManager {
  /** Registers a listener for changes of the view. Returns the function that removes the listener. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Returns the current view. The view is frozen, and the manager replaces it on every change. */
  readonly getSnapshot: () => ConversationAppStateView;
  /**
   * Sets the state of one part of the application.
   *
   * The manager does not keep invalid content: a name that is not valid,
   * blank text, text of more than 4,000 bytes, or an object that cannot be
   * serialized as JSON. The manager reports each such problem as a
   * {@link ConversationAppStateError} through the `warning` event of the
   * conversation, at most once per connection for each distinct problem.
   * Content that equals the current content of the name changes nothing.
   *
   * @param name - The name, of 1 to 64 letters, digits, `_`, `.` or `-`.
   * @param content - The content. Text must not be blank, and must be at most
   *   4,000 bytes in UTF-8. The manager serializes an object or an array as
   *   JSON. The value `null` clears the name, and the manager ignores
   *   `undefined`.
   */
  set(name: string, content: ConversationAppStateContent): void;
  /** Returns the content of one name: `null` for a cleared name, and `undefined` for a name that the application never set. */
  get(name: string): string | null | undefined;
  /**
   * Returns the app state in the form of the `initial_state` of a new
   * interaction: the names that have content.
   *
   * With `resume` set to `true`, the result also holds each cleared name, as
   * `null`, which clears the name from the interaction that the new
   * interaction resumes.
   */
  toInitialState(options?: { resume?: boolean }): InteractionAppState;
  /** Sends, at once, every name whose current content the attached interaction does not hold. */
  flush(): void;
}

/** The timing options of the app-state manager. */
export type ConversationAppStateOptions = {
  /**
   * The time, in milliseconds, that a name must stay unchanged before the
   * manager sends its latest change. The manager sends at once the change of
   * a name that it has not sent or changed for this time.
   *
   * @defaultValue 300
   */
  debounce_ms?: number | undefined;
  /**
   * The longest time, in milliseconds, that the manager holds back a change of
   * a name that keeps changing.
   *
   * @defaultValue 1000
   */
  max_wait_ms?: number | undefined;
  /**
   * The time, in milliseconds, after which the manager sends a name again
   * after the server rejected it with the reason `rate_limited`.
   *
   * @defaultValue 1000
   */
  retry_ms?: number | undefined;
  /**
   * The function that receives invalid content and rejected content, as a
   * {@link ConversationAppStateError}. These errors do not end the
   * conversation, which emits them as `warning` events.
   */
  on_error?: ((error: Error) => void) | undefined;
  /**
   * The clock of the manager, in milliseconds. Tests can replace it.
   *
   * @defaultValue Date.now
   */
  now?: (() => number) | undefined;
};

/**
 * The reason why the manager did not send an app-state name, or why the
 * server rejected it.
 *
 * - `invalid_name`: the name is not 1 to 64 letters, digits, `_`, `.` or `-`.
 * - `blank`: the content is empty, or holds only whitespace.
 * - `too_long`: the content is more than 4,000 bytes in UTF-8, or the server rejected it as too long.
 * - `not_serializable`: the manager could not serialize the object as JSON.
 * - `too_many_names`: the server rejected a new name, because the interaction already holds the maximum number of names.
 */
export type ConversationAppStateErrorReason =
  'invalid_name' | 'blank' | 'too_long' | 'not_serializable' | 'too_many_names';

// =============================================================================
// Playback
// =============================================================================

/**
 * The callbacks that the conversation gives an {@link AgentAudioSink}, through
 * which the sink reports playback.
 *
 * Each position is the number of seconds of the output that the user has
 * heard, counted from the start of the output. The sink must account for its
 * own output latency. The conversation sends each report as a
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#position | position}
 * message, and ignores the reports of a sink after the connection ends.
 *
 * @see {@link https://docs.soniox.com/omnio/playback-and-interruptions | Playback and interruptions}
 */
export type AgentAudioReporter = {
  /**
   * Reports the position of an output that is playing.
   *
   * The sink should call this method about every 250 milliseconds while the
   * output plays. The conversation ignores a report for an output that is not
   * playing.
   */
  progress(output_index: number, played_s: number): void;
  /**
   * Reports the final position of an output.
   *
   * The value `played` of `how` means that the output played to its end, and
   * `cancelled` that the sink stopped the output after `cancel()`. The sink
   * should report a cancel at once, and a natural end after the last sample
   * has reached the user. The conversation sends one final position for each
   * output, and ignores a report for an output whose final position it has
   * already sent.
   */
  finished(output_index: number, played_s: number, how: 'played' | 'cancelled'): void;
};

/** The format of Omnio's audio, from `interaction_ready`. */
export type AgentAudioFormat = {
  /** The audio format. */
  format: InteractionOutputAudioFormat;
  /** The sample rate, in hertz. */
  sample_rate: number;
};

/**
 * A destination that plays Omnio's audio, such as a browser player, a
 * telephony bridge or a clock.
 *
 * The conversation hands the outputs to the sink in order. The sink must play
 * each output right after the previous one, and must end every output that
 * `start()` began with a call of `finished` on the reporter.
 *
 * @see {@link https://docs.soniox.com/omnio/playback-and-interruptions | Playback and interruptions}
 */
export interface AgentAudioSink {
  /**
   * Prepares the sink for a connection.
   *
   * The conversation calls this method exactly once per connection, when the
   * server sends `interaction_ready`, before any output. The sink must throw,
   * or return a promise that rejects, for a format that it cannot play. The
   * conversation then ends with the cause `error`, and the promise of
   * `start()` or `resume()` rejects with the error.
   */
  attach(reporter: AgentAudioReporter, format: AgentAudioFormat): void | Promise<void>;
  /**
   * Begins a new output.
   *
   * The conversation calls this method when the server sends
   * `agent_output_start`, at most once for each output of a connection.
   */
  start(output_index: number): void;
  /**
   * Plays audio of an output, in the attached format.
   *
   * The conversation passes the audio that it decoded from `message`, the
   * `agent_output_audio` message that carried it, which also holds the
   * `timestamps`. The conversation calls this method only for an output that
   * is playing.
   */
  write(output_index: number, audio: Uint8Array, message: InteractionAgentOutputAudioMessage): void;
  /**
   * Marks the end of the audio of an output.
   *
   * The conversation calls this method when the server sends
   * `agent_output_end` for an output that is playing.
   */
  end(output_index: number): void;
  /**
   * Stops an output.
   *
   * The sink must stop the audio of the output at once, or after a short fade
   * that keeps the stop from clicking, and must drop the rest of the audio.
   * The sink then calls `finished(output_index, played_s, 'cancelled')` on the
   * reporter, where `played_s` counts the audio of the fade. The sink
   * must report the final position also for an output that never started,
   * with `0`. The conversation does not call this method for an output whose
   * final position it has already sent, since the server needs no second
   * final position.
   *
   * The conversation calls this method when the server sends
   * `agent_output_cancel`, and for each playing output when the application
   * calls `stop()`, `resume()` or `stopAgentOutput()`.
   */
  cancel(output_index: number): void;
  /**
   * The longest time, in milliseconds, that the sink takes after `cancel()` to
   * call `finished`.
   *
   * After `stop()` and `resume()`, the conversation waits for the final
   * positions for at most this time plus 50 milliseconds, when that is longer
   * than `stop_grace_ms`.
   */
  readonly cancel_grace_ms?: number | undefined;
  /**
   * Releases the sink from the connection.
   *
   * The conversation calls this method when the connection ends. After a stop
   * or a resume, the conversation first waits for the final positions, or for
   * the end of the grace time. After this call, the conversation ignores the
   * reports of the reporter that it passed to `attach()`.
   */
  detach?(): void;
}

/** The options of a {@link PacedAudioSink}. */
export type PacedAudioSinkOptions = {
  /**
   * The function that receives Omnio's audio as the server sends the audio, for example
   * to forward the audio to a phone call. The sink calls the function only for
   * an output that has started and has not ended.
   */
  write?: ((audio: Uint8Array, output_index: number) => void) | undefined;
  /**
   * The function that drops all the audio that the sink has handed to `write`
   * and that has not played yet, of every output, such as a telephony "clear".
   *
   * In real time, the sink calls this function when it cancels an output that
   * has unplayed audio. Without the function, the sink counts all the audio
   * that it has written as heard.
   */
  clear?: (() => void) | undefined;
  /**
   * The time, in seconds, between a call of `write` and the moment the audio
   * reaches the user.
   *
   * The sink subtracts this time from the progress positions, and reports the
   * natural end of an output this long after the last sample has played.
   *
   * @defaultValue 0
   */
  latency_s?: number | undefined;
  /**
   * If `true`, the sink plays the audio in real time behind `write`, each
   * output right after the previous one, and reports a position about every
   * `report_interval_ms`.
   *
   * If `false`, the sink counts each output as fully heard when the server
   * ends its audio, and reports no progress. This mode suits backends without
   * playback, such as a text-only bridge.
   *
   * @defaultValue true
   */
  realtime?: boolean | undefined;
  /**
   * The interval, in milliseconds, at which a real-time sink reports the
   * position of the playing output.
   *
   * @defaultValue 250
   */
  report_interval_ms?: number | undefined;
};

/** The options of a {@link ReportedAudioSink}. */
export type ReportedAudioSinkOptions = {
  /**
   * The function that receives Omnio's audio as the server sends the audio, for example
   * to forward the audio to the far end of a phone call.
   *
   * The sink also passes the `agent_output_audio` message that carried the
   * audio. The `timestamps` of the message let a far end show text in time
   * with the audio. The sink does not call the function for an output that it
   * is cancelling.
   */
  write?: ((audio: Uint8Array, output_index: number, message: InteractionAgentOutputAudioMessage) => void) | undefined;
  /**
   * The function that drops the audio that the sink has handed to `write` and
   * that has not played yet, such as a telephony "clear". The sink calls the
   * function when it cancels a playing output.
   */
  clear?: (() => void) | undefined;
  /**
   * The time, in milliseconds, that the sink waits after a cancel for the
   * final position of the far end.
   *
   * After the sink cancels a playing output and calls `clear`, the far end
   * should report its final position through `cancelled()` or `finished()`.
   * When the time passes first, the sink reports the output as cancelled at
   * the last position that the far end reported. The value `0` reports the
   * output at once. After `stop()` and `resume()`, the conversation waits for
   * this time plus 50 milliseconds, when that is longer than `stop_grace_ms`.
   *
   * @defaultValue 250
   */
  cancel_grace_ms?: number | undefined;
};

/**
 * The destination of Omnio's audio, for a connection on the server.
 *
 * - An {@link AgentAudioSink} plays the audio, and reports positions.
 * - `'assume_heard'` counts each output as fully heard when the server ends its audio.
 * - `'none'` reports no positions. Omnio then assumes that the user heard none of its speech.
 */
export type ConversationPlaybackChoice = AgentAudioSink | 'assume_heard' | 'none';

// =============================================================================
// Conversation
// =============================================================================

/** The target of one connection of a conversation: the session, and the app state that the interaction holds. */
export type ConversationConnectTarget = {
  /** A session that has not connected yet. */
  session: InteractionSession;
  /**
   * The
   * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#initial_state | initial_state}
   * that the interaction was created with. The conversation counts these
   * names as sent.
   */
  initial_state?: InteractionAppState | null | undefined;
  /**
   * If `true`, the interaction resumes an earlier one. The conversation then
   * sends `null` for each cleared app-state name that `initial_state` does not
   * hold.
   */
  resumed?: boolean | undefined;
};

/**
 * The lifecycle state of a conversation, such as a {@link Conversation}, a
 * `BrowserConversation` or the conversation of `useConversation`.
 *
 * - `idle` is the initial state. In this state, no conversation has started.
 * - In the `connecting` state, the application has called `start()`, and the conversation opens its first connection.
 * - In the `live` state, a connection is ready, and the interaction is running.
 * - In the `resuming` state, the application has called `resume()`. The conversation ends the earlier connection, if one is open, opens a new one, and holds the user's input meanwhile.
 * - In the `stopping` state, the application has called `stop()`. The conversation waits for the final playback positions, sends `stop`, and waits for `interaction_ended`.
 * - In the `ended` state, the conversation is over, and the `end` field of the snapshot holds the cause. The state is not terminal: the application can call `start()` or `resume()` again.
 *
 * | From | Trigger | Guard | To | Effect |
 * | --- | --- | --- | --- | --- |
 * | `idle`, `ended` | The application calls `start()`. | | `connecting` | The conversation clears the transcript, the log, the error and the end, and calls the connect function. |
 * | `live`, `ended` | The application calls `resume()`. | | `resuming` | From `live`, the conversation cancels the playing outputs, aborts the running tool calls, waits for the final positions, sends `stop`, waits at most 5 seconds for `interaction_ended`, and closes the earlier connection. The conversation then calls the connect function. |
 * | `connecting`, `resuming` | The server sends `interaction_ready`. | | `live` | The conversation flushes the app state, sends the held audio, and emits `ready`. The promise of `start()` or `resume()` resolves after the sink is attached. |
 * | `connecting`, `resuming` | The server sends `interaction_ended` on the new connection, before `interaction_ready`. | | `ended` | The end has the cause `server`. The conversation emits `ended`, and the promise of `start()` or `resume()` rejects with a `ConnectionError`. |
 * | `connecting`, `resuming` | The connect function throws, or the new connection fails before the server sends `interaction_ready`. | | `ended` | The end has the cause `error`. The conversation emits `error` and `ended`, and the promise of `start()` or `resume()` rejects with the error. |
 * | `live` | The playback sink rejects the format in `attach()`. | | `ended` | The end has the cause `error`. The conversation emits `error` and `ended`, and the promise of `start()` or `resume()` rejects with the error. |
 * | `live` | The application calls `stop()`. | | `stopping` | The conversation cancels the playing outputs, aborts the running tool calls, waits for the final positions, and sends `stop`. |
 * | `live`, `stopping` | The server sends `interaction_ended`. | | `ended` | The end has the cause `server`. The promise of `stop()` resolves with the end. |
 * | `live`, `stopping` | The connection drops, or a send fails. | | `ended` | The end has the cause `connection_lost`. |
 * | `live`, `stopping` | The server sends `error`, or the signal of the session aborts. | | `ended` | The end has the cause `error`. The conversation emits `error` and `ended`. |
 * | `connecting`, `resuming` | The application calls `stop()`. | | `ended` | The conversation closes the connection without `stop`. The end has the cause `closed`. The promise of `start()` or `resume()` rejects with a `StateError`. |
 * | `connecting`, `live`, `resuming`, `stopping` | The application calls `close()`. | | `ended` | The conversation closes the connection without `stop`. The end has the cause `closed`. From `connecting` and `resuming`, the promise of `start()` or `resume()` rejects with a `StateError`. |
 *
 * The conversation emits `status_change` on every transition, and emits
 * `ended` on every move to the `ended` state. Every promise of `stop()`
 * resolves with the end. The conversation ignores every trigger that the
 * table does not list. In other states, `start()` and `resume()` reject with
 * a `StateError`. The conversation never resumes on its own: after a dropped
 * connection, the conversation is in the `ended` state, and the application
 * decides whether to call `resume()`.
 *
 * The functions {@link isConversationActive}, {@link canStartConversation}
 * and {@link isConversationStopping} test the state, as do the `isActive`,
 * `canStart` and `isStopping` fields of `useConversation`:
 *
 * - `isConversationActive()` returns `true` in the `connecting`, `live`, `resuming` and `stopping` states.
 * - `canStartConversation()` returns `true` in the `idle` and `ended` states.
 * - `isConversationStopping()` returns `true` in the `stopping` state.
 *
 * The application should detect the end of a conversation with these
 * functions, and not with a transition from the `live` state: a conversation
 * that the application stops moves from `live` to `stopping`, and then to
 * `ended`.
 */
export type ConversationStatus = 'idle' | 'connecting' | 'live' | 'resuming' | 'stopping' | 'ended';

/**
 * The state of a conversation for display: the status, with the `ended`
 * state split by the cause of the end.
 *
 * - `failed`: the conversation ended with the cause `error`. The `error` field of the snapshot holds the error.
 * - `dropped`: the conversation ended with the cause `connection_lost`.
 * - `ended`: the conversation ended for another cause: the server ended the interaction, or the application stopped or closed the conversation.
 * - Every other value is the status of the conversation.
 *
 * {@link conversationPhase} returns the phase of a snapshot.
 */
export type ConversationPhase = ConversationStatus | 'failed' | 'dropped';

/** One call of a `function` tool, as the tool handler receives it. */
export type ConversationToolCallContext = {
  /** The `call_id` of the {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_call | tool_call} message. */
  call_id: string;
  /** The name of the tool. */
  name: string;
  /** The id of the interaction of the connection that received the call. */
  interaction_id: string;
  /**
   * A signal that aborts when the call no longer counts.
   *
   * The conversation aborts the signal when the server sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_cancel | tool_cancel},
   * when the application calls `resume()` or `stop()`, and when the connection
   * ends, drops or closes. The conversation does not send the result of an
   * aborted call. The tool handler can check `signal.aborted`, or pass the
   * signal to `fetch`, to stop work that no longer counts.
   *
   * The transcript receives a `tool_result` item in the `cancelled` status
   * only when the server sends `tool_cancel`. After an abort for a resume, a
   * stop or a dropped connection, the call has no result in the transcript,
   * unless the server sent one.
   */
  signal: AbortSignal;
  /**
   * Returns the current snapshot of the conversation, with snake_case fields.
   *
   * A tool handler can read the state of the conversation at the time it runs,
   * such as the transcript. In `useConversation`, the `getState()` function of
   * the hook returns the same state in camelCase, with the fields of the
   * browser.
   */
  getSnapshot(): ConversationSnapshot;
  /**
   * Ends the interaction after this call, when Omnio's queued speech has
   * played.
   *
   * After the tool handler returns, the conversation waits until nothing
   * plays, for at most `timeout_ms`. The conversation then sends the result,
   * and calls `stop()` at once. This method suits a hang-up tool whose
   * goodbye Omnio speaks before it calls the tool.
   *
   * The tool handler must call this method before it returns. If the handler
   * calls both this method and `stopWhenQuiet()`, the conversation applies the
   * last call.
   *
   * @param timeout_ms - The longest wait for the playback to finish, in milliseconds.
   * @defaultValue 30000
   */
  stopAfterPlayback(timeout_ms?: number): void;
  /**
   * Ends the interaction at the next quiet moment after this call.
   *
   * After the tool handler returns, the conversation sends the result at
   * once, so that Omnio can speak after it, for example to say goodbye. The
   * conversation then waits until the conversation is quiet, and calls
   * `stop()`. The conversation is quiet when it is in the `live` state,
   * nothing plays, the server reports no speech of the user, no typed text is
   * pending, no tool call runs, and no activity has occurred for `quiet_ms`.
   * While Omnio owes an answer, the conversation waits for `owed_ms` instead.
   * Omnio owes an answer when the latest user input, output or tool item of
   * the connection is a user input or a tool item. After `timeout_ms`, the
   * conversation calls `stop()` even if the conversation is not quiet. If the
   * conversation leaves the `live` state first, the conversation does not
   * call `stop()`.
   *
   * This method suits a hang-up tool whose goodbye Omnio may speak after the
   * call. The tool handler must call this method before it returns. If the
   * handler calls both this method and `stopAfterPlayback()`, the
   * conversation applies the last call.
   */
  stopWhenQuiet(options?: ConversationStopWhenQuietOptions): void;
};

/** The options of `stop()` of a conversation. */
export type ConversationStopOptions = {
  /**
   * The longest wait, in milliseconds, for the server to end the
   * interaction after `stop()`.
   *
   * If the conversation is still in the `stopping` state when the time runs
   * out, the conversation closes the connection as `close()` does, and ends
   * with the cause `closed`. The time counts from the call. Without this
   * option, the conversation waits for
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended}
   * without a limit.
   */
  timeout_ms?: number | undefined;
};

/** The options of `stopWhenQuiet()` of a tool call. */
export type ConversationStopWhenQuietOptions = {
  /**
   * The time without activity, in milliseconds, that makes a quiet moment.
   *
   * @defaultValue 1000
   */
  quiet_ms?: number | undefined;
  /**
   * The time without activity, in milliseconds, that makes a quiet moment
   * while Omnio owes an answer.
   *
   * @defaultValue 4000
   */
  owed_ms?: number | undefined;
  /**
   * The longest wait for a quiet moment, in milliseconds, counted from the
   * moment the conversation has sent the result. The conversation calls
   * `stop()` after this time in any case.
   *
   * @defaultValue 30000
   */
  timeout_ms?: number | undefined;
};

/**
 * A tool handler: the function that runs a `function` tool, and returns the
 * result.
 *
 * The conversation parses the `arguments` of the call as JSON, and passes an
 * empty object for empty arguments. The conversation sends a string result as
 * it is, `undefined` and `null` as `"ok"`, and any other value as JSON. The
 * handler can return a promise.
 *
 * To fail the call with a message for Omnio, the handler must throw an
 * `InteractionToolError`: the conversation sends its message as the `error`
 * of the
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_result | tool_result}.
 * For any other error, the conversation sends the error `"The tool failed."`,
 * and emits the error as a `warning` event, so that the details of the error
 * stay out of the conversation. If no handler exists for the tool, or the
 * arguments are not valid JSON, the conversation sends an error that
 * describes the problem.
 *
 * @see {@link https://docs.soniox.com/omnio/tools | Tools}
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ConversationToolHandler<A = any> = (args: A, call: ConversationToolCallContext) => unknown;

/** The TypeScript type of the instances of one `type` keyword of a JSON Schema. */
type InferJsonSchemaType<S, T> = T extends 'string'
  ? string
  : T extends 'number' | 'integer'
    ? number
    : T extends 'boolean'
      ? boolean
      : T extends 'null'
        ? null
        : T extends 'array'
          ? S extends { items: infer I }
            ? InferJsonSchema<I>[]
            : unknown[]
          : T extends 'object'
            ? InferJsonSchemaObject<S>
            : unknown;

/** The names in the `required` keyword of a JSON Schema. */
type RequiredNames<S> = S extends { required: readonly (infer R)[] } ? R : never;

/** The TypeScript type of the instances of an object schema, from its `properties` and `required`. */
type InferJsonSchemaObject<S> = S extends { properties: infer P }
  ? {
      -readonly [K in keyof P as K extends RequiredNames<S> ? K : never]: InferJsonSchema<P[K]>;
    } & {
      -readonly [K in keyof P as K extends RequiredNames<S> ? never : K]?: InferJsonSchema<P[K]>;
    } extends infer O
    ? { [K in keyof O]: O[K] }
    : never
  : Record<string, unknown>;

/**
 * The TypeScript type of the instances of a JSON Schema, inferred at compile
 * time from a schema written as a literal.
 *
 * The type covers the keywords that describe the arguments of a tool:
 * `type` (one type or a list of types), `properties`, `required`, `items`,
 * `enum`, `const`, `anyOf` and `oneOf`. A property that `required` does not
 * list is optional. An object schema without `properties` has the type
 * `Record<string, unknown>`, and a schema that the type does not understand
 * has the type `unknown`. The type does not check the other keywords, such
 * as `minimum` or `pattern`.
 *
 * @example
 * ```typescript
 * type Args = InferJsonSchema<{
 *   type: 'object';
 *   properties: { id: { type: 'integer' }; done: { type: 'boolean' } };
 *   required: ['id'];
 * }>; // { id: number; done?: boolean }
 * ```
 */
export type InferJsonSchema<S> = S extends { const: infer C }
  ? C
  : S extends { enum: readonly (infer E)[] }
    ? E
    : S extends { anyOf: readonly (infer A)[] }
      ? InferJsonSchema<A>
      : S extends { oneOf: readonly (infer A)[] }
        ? InferJsonSchema<A>
        : S extends { type: readonly (infer T)[] }
          ? T extends unknown
            ? InferJsonSchemaType<S, T>
            : never
          : S extends { type: infer T }
            ? InferJsonSchemaType<S, T>
            : S extends { properties: unknown }
              ? InferJsonSchemaObject<S>
              : unknown;

/**
 * A `function` tool whose name and argument type the compiler knows, as
 * {@link defineFunctionTool} returns it.
 *
 * The tool is an `InteractionFunctionTool`, and goes into the `tools` of an
 * interaction as it is. The `~args` property exists only in the type: it
 * carries the type of the arguments to {@link toolHandlersFor}.
 */
export type TypedFunctionTool<N extends string = string, A = unknown> = InteractionFunctionTool & {
  readonly name: N;
  /** The type of the arguments of the tool. The property exists only in the type, never at run time. */
  readonly '~args'?: A;
};

/**
 * The tool handlers of the `function` tools of a list of tools, keyed by tool
 * name, as {@link toolHandlersFor} takes them.
 *
 * Each handler receives the arguments of its tool with the type inferred
 * from the `parameters` of a tool from {@link defineFunctionTool}, or
 * `unknown` for another `function` tool. The webhook tools and MCP servers of
 * the list have no handler.
 */
export type ToolHandlersFor<Tools extends readonly InteractionTool[]> = {
  [T in Extract<Tools[number], { type: 'function' }> as T['name']]: ConversationToolHandler<
    T extends { readonly '~args'?: infer A } ? A : unknown
  >;
};

/**
 * The tool handlers by tool name, or a function that returns the handler of a
 * tool name. The conversation looks up the handler when the server sends the call.
 * If the function throws, the conversation answers the call as it answers a
 * handler that throws: the conversation reports the error as a `warning`
 * event, and sends a generic failure as the tool result.
 */
export type ConversationToolHandlers =
  Record<string, ConversationToolHandler> | ((name: string) => ConversationToolHandler | undefined);

/** The options of a {@link Conversation}. */
export type ConversationOptions = {
  /**
   * The tool handlers of the `function` tools. The application can replace
   * them at any time through the `toolHandlers` property of the conversation.
   */
  tool_handlers?: ConversationToolHandlers | undefined;
  /**
   * The destination of Omnio's audio. Without a sink, the conversation reports
   * no positions, and Omnio assumes that the user heard none of its speech.
   */
  playback?: AgentAudioSink | undefined;
  /**
   * A function that the conversation awaits before each message that can draw
   * a response from Omnio:
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#user_text | user_text},
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#event | event}
   * and
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_result | tool_result}.
   *
   * The conversation flushes the app state right after the function. The
   * function can, for example, let a render and its effects run first. If
   * the function throws, the conversation emits the error as a `warning`
   * event, and sends the message.
   *
   * The conversation sends one message at a time, and waits for the function
   * before the next. A text or an event that the function itself sends, with
   * `sendUserText()` or `sendEvent()`, goes out at once, ahead of the message
   * that the function runs for, and without another call of the function.
   * Any other text or event sent while the function runs also goes out at
   * once. Outside the `live` state, such a send resolves `false`.
   */
  before_send?: (() => void | Promise<void>) | undefined;
  /**
   * The message log in the `log` property of the conversation.
   *
   * With `true`, the log keeps the latest 3,000 JSON messages in both
   * directions, without `agent_output_audio`. The conversation emits the
   * `message` event for every message, whether or not the log is on.
   *
   * @defaultValue false
   */
  log?: boolean | ConversationLogOptions | undefined;
  /** The limits of the user input that the conversation holds while it connects or resumes. */
  hold?:
    | {
        /**
         * The length of the latest audio that the conversation holds while it
         * resumes, in milliseconds by the clock of the conversation. The
         * conversation drops audio while it connects for the first time.
         *
         * @defaultValue 10000
         */
        audio_ms?: number | undefined;
        /**
         * The number of typed texts and events that the conversation holds.
         * Over the limit, the promises of `sendUserText()` and `sendEvent()`
         * resolve with `false`.
         *
         * @defaultValue 50
         */
        messages?: number | undefined;
      }
    | undefined;
  /** The timing of the app-state manager. */
  app_state?: Omit<ConversationAppStateOptions, 'on_error' | 'now'> | undefined;
  /**
   * The longest time, in milliseconds, that `stop()` and `resume()` wait for
   * the final playback positions before the conversation sends `stop`.
   *
   * The wait ends earlier when no output plays. A sink with a longer
   * `cancel_grace_ms` extends the wait to its `cancel_grace_ms` plus 50
   * milliseconds.
   *
   * @defaultValue 300
   */
  stop_grace_ms?: number | undefined;
  /**
   * The clock of the conversation, in milliseconds.
   *
   * The clock sets every `at` of the conversation, in transcript items and
   * log entries, and times the quiet checks and the held audio. The audio
   * taps of `BrowserConversation` set `wall_at` with `Date.now()`, which
   * matches this clock only with the default.
   *
   * @defaultValue Date.now
   */
  now?: (() => number) | undefined;
};

/** The options of the message log of a {@link Conversation}. */
export type ConversationLogOptions = {
  /**
   * The largest number of entries that the log keeps. The log drops the
   * oldest entries first. A value that is not a positive number turns the log
   * off.
   *
   * @defaultValue 3000
   */
  limit?: number | undefined;
  /**
   * If `true`, the log keeps the `agent_output_audio` messages, without their
   * audio, as {@link ConversationLoggedAudioMessage}. If `false`, the log
   * leaves the messages out, and the conversation still emits the `message`
   * event for them.
   *
   * @defaultValue false
   */
  audio?: boolean | undefined;
};

/**
 * The latest JSON messages of a conversation, in both directions, oldest
 * first.
 *
 * The `log` property of a conversation holds the store. The store is empty
 * when the `log` option of the conversation is off, and leaves out
 * `agent_output_audio` unless the `audio` field of the option is `true`. The
 * conversation clears the log when the application calls `start()`.
 *
 * The store works as an external store: `subscribe` and `getSnapshot` are
 * bound functions.
 */
export interface ConversationLogStore {
  /** The largest number of entries that the log keeps, or 0 when the log is off. */
  readonly limit: number;
  /** Whether the log keeps `agent_output_audio` messages. */
  readonly audio: boolean;
  /** Registers a listener for changes. Returns the function that removes the listener. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Returns the entries, as a frozen array. The store returns a new array after every change. */
  readonly getSnapshot: () => readonly ConversationLogEntry[];
  /** Removes every entry. */
  clear(): void;
}

/** The way a conversation ended. */
export type ConversationEndInfo = {
  /**
   * The cause of the end.
   *
   * - `server`: the server sent {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended}, and `reason` and `message` hold its fields. The cause includes the end after `stop()`, with the reason `client_stop`.
   * - `connection_lost`: the connection dropped, or a send failed, before the server sent `interaction_ended`. The `message` field holds the message of the connection error.
   * - `closed`: the application ended the conversation without waiting for the server, with `close()`, with `dispose()` of a `BrowserConversation`, or with `stop()` before the connection was ready. The promise of `stop()` in the `idle` state also resolves with this cause, and the conversation stays in the `idle` state.
   * - `error`: an error ended the conversation, including a start or a resume that failed. The `error` field of the snapshot holds the error, and `message` holds its message.
   */
  cause: 'server' | 'connection_lost' | 'closed' | 'error';
  /**
   * The reason of the `interaction_ended` message, for the cause `server`. For the cause `error`, the reason of
   * the `interaction_ended` message that the server sent after a server error during the interaction, such as
   * `invalid_request` or `server_error`. Otherwise `null`.
   */
  reason: InteractionWebSocketEndReason | null;
  /**
   * The message of the `interaction_ended` message, of the connection error,
   * or of the error, or `null` for the cause `closed`.
   */
  message: string | null;
};

/** The fields of every item of the live transcript, in addition to the fields of the stored transcript item. */
export type ConversationTranscriptItemBase = {
  /**
   * The id of the item, unique within the transcript. The numbering starts
   * again at 1 when `start()` clears the transcript.
   */
  id: number;
  /**
   * The time when the conversation added the item, in milliseconds by the
   * clock of the conversation. An update of the item keeps the time.
   */
  at: number;
};

/**
 * The user's input, spoken or typed, from one
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#user_input | user_input}
 * message.
 */
export type ConversationTranscriptUserInput = InteractionTranscriptUserInput &
  ConversationTranscriptItemBase & {
    /**
     * Whether the user typed the input, including an input in which the user
     * both spoke and typed. The conversation copies the value from the `typed`
     * field of the
     * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#user_input | user_input}
     * message.
     */
    typed: boolean;
  };

/**
 * One of Omnio's outputs.
 *
 * The conversation adds the item when the server sends
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_start | agent_output_start}.
 * The `text` field grows with each
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_text | agent_output_text},
 * and the conversation replaces it with the text of
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_text_end | agent_output_text_end}.
 * After a cancel, the server sends
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_heard | agent_output_heard},
 * and the conversation replaces the text with the part that the user heard.
 * When the user heard none of the output, the conversation removes the item
 * from the transcript.
 */
export type ConversationTranscriptAgentOutput = InteractionTranscriptAgentOutput &
  ConversationTranscriptItemBase & {
    /** The `output_index` of the output on its connection. */
    output_index: number;
    /**
     * The playback state of the output.
     *
     * - `speaking`: the output plays, or has not played yet.
     * - `done`: the output played to its end.
     * - `cancelled`: the output stopped before its end.
     *
     * Without a playback sink, the output moves to the `done` state when the server
     * sends `agent_output_end`, and to the `cancelled` state when the server sends
     * `agent_output_cancel`.
     *
     * An output still in the `speaking` state when its connection ends, for
     * example on a drop, a resume or the end of the conversation, moves to the
     * `cancelled` state.
     */
    state: 'speaking' | 'done' | 'cancelled';
  };

/**
 * A point where the user talked over Omnio's output.
 *
 * The conversation adds the item right after the output when the server
 * cancels the output with the cause `user` in
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_cancel | agent_output_cancel}.
 * The conversation removes the item with the output when the user heard none
 * of the output.
 */
export type ConversationTranscriptInterruption = InteractionTranscriptInterruption & ConversationTranscriptItemBase;

/**
 * An event that the application sent, at the place where the event entered
 * the conversation, from
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#event_recorded | event_recorded}.
 */
export type ConversationTranscriptEvent = InteractionTranscriptEvent & ConversationTranscriptItemBase;

/**
 * A call that Omnio made to a tool of any kind.
 *
 * The conversation adds the item when the server sends
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_start | tool_start},
 * or
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_call | tool_call}
 * for a `function` tool. A call without a `tool_result` item is running.
 */
export type ConversationTranscriptToolCall = InteractionTranscriptToolCall & ConversationTranscriptItemBase;

/**
 * The outcome of a tool call, at the place where the outcome entered the
 * conversation.
 *
 * The conversation adds the item when the server sends
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_result-1 | tool_result}.
 * When the server sends
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_cancel | tool_cancel}
 * for a call without a result, the conversation adds a result in the
 * `cancelled` status with an empty `output`. A later `tool_result` replaces
 * the `output` and the `status` of that item.
 */
export type ConversationTranscriptToolResult = InteractionTranscriptToolResult & ConversationTranscriptItemBase;

/**
 * One item of the transcript of a running conversation.
 *
 * The transcript holds the items that the transcript endpoint will return
 * after Soniox stores the interaction, and the items in progress. Each item
 * has the `type` and the fields of the stored transcript item
 * (`InteractionTranscriptItem`), and also `id` and `at`. An output also has
 * its `output_index` and its playback `state`. The list is assignable to
 * `InteractionTranscriptItem[]`, so the application can pass it as the
 * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#history | history}
 * of a new interaction. The items are frozen, and the conversation replaces
 * an item to update it.
 *
 * The live transcript can differ from the stored one. When a connection drops
 * while the agent speaks, the output keeps all the text the server sent, even
 * the part the user never heard. For an exact history, read the stored
 * transcript on the backend with `client.interactions.getTranscript()`.
 *
 * The conversation derives the `interruption` items from the messages of the
 * connection. The live transcript holds no `agent_silence`
 * items.
 */
export type ConversationTranscriptItem =
  | ConversationTranscriptUserInput
  | ConversationTranscriptAgentOutput
  | ConversationTranscriptInterruption
  | ConversationTranscriptEvent
  | ConversationTranscriptToolCall
  | ConversationTranscriptToolResult;

/** An `agent_output_audio` message in the log, without its audio. */
export type ConversationLoggedAudioMessage = Omit<InteractionAgentOutputAudioMessage, 'audio'> & {
  /** The size of the decoded audio, in bytes. */
  audio_bytes: number;
};

/** One JSON message of the log. */
export type ConversationLogEntry = {
  /**
   * The number of the message, counted from 1 over the life of the
   * {@link Conversation}, across its starts. The conversation counts every
   * message, whether or not the log keeps it.
   */
  seq: number;
  /** The time when the conversation sent or received the message, in milliseconds by the clock of the conversation. */
  at: number;
  /** The direction of the message: `in` from the server, `out` to the server. */
  dir: 'in' | 'out';
  /** The number of the connection that carried the message, as in {@link ConversationSnapshot.connection}. */
  connection: number;
  /** The message. An `agent_output_audio` message has no audio. */
  message:
    | Exclude<InteractionServerMessage, { type: 'agent_output_audio' }>
    | ConversationLoggedAudioMessage
    | InteractionClientMessage;
};

/** The state of a conversation. The snapshot is frozen, and the conversation replaces it on every change. */
export type ConversationSnapshot = {
  /** The lifecycle state of the conversation. */
  status: ConversationStatus;
  /** The id of the interaction of the latest ready connection, or `null` before the first one. */
  interaction_id: string | null;
  /** The number of the current connection, counted from 1 since the latest `start()`, or 0 before the first connection. */
  connection: number;
  /** The `interaction_ready` message of the latest ready connection, or `null` before the first one. */
  ready: InteractionReadyMessage | null;
  /**
   * The user's speech so far, from
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#user_hearing | user_hearing}.
   * The conversation clears it when the server sends `user_input`, and when
   * the connection ends.
   */
  hearing: { final: string; nonfinal: string };
  /** The transcript so far, including the items in progress. See {@link ConversationTranscriptItem}. */
  transcript: readonly ConversationTranscriptItem[];
  /** The outputs that the conversation handed to the playback sink, and that have not finished, in the order of their start. */
  playing: readonly number[];
  /**
   * The transport of the latest connection that received
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready},
   * or `null` before the first one: `webrtc` for a connection over a WebRTC
   * peer connection, and `websocket` otherwise, including a connection that
   * fell back to the WebSocket.
   */
  transport: InteractionTransport | null;
  /**
   * The error that ended the conversation, when the end has the cause
   * `error`, or `null` otherwise.
   *
   * The conversation clears the error on the next `start()` or `resume()`.
   * The conversation does not keep the errors that do not end it: it emits
   * them as `warning` events.
   */
  error: Error | null;
  /** The way the conversation ended, while the conversation is in the `ended` state, or `null` otherwise. */
  end: ConversationEndInfo | null;
};

/** The events of a {@link Conversation}. */
export type ConversationEvents = {
  /** The conversation emits this event on every transition of its state. */
  status_change: (update: { old_status: ConversationStatus; new_status: ConversationStatus }) => void;
  /**
   * The conversation emits this event when a connection is ready, after it
   * has flushed the app state and moved to the `live` state.
   *
   * The conversation emits the event before the promise of `start()` or
   * `resume()` resolves. The application must register the listener before it
   * starts the conversation, for example with the `on` option of
   * `connectConversation` of the Node SDK.
   */
  ready: (ready: InteractionReadyMessage, info: { connection: number }) => void;
  /**
   * The conversation emits this event for every JSON message, in both
   * directions, as sent or received, whether or not the log keeps the
   * message.
   *
   * An `agent_output_audio` message has no audio, and `audio_bytes` holds its
   * size. A bridge that forwards messages should skip that entry, and forward
   * the `agent_output_audio` event instead, which carries the audio.
   */
  message: (entry: ConversationLogEntry) => void;
  /**
   * The conversation emits this event for every `agent_output_audio` message
   * of the current connection, with the decoded audio, after it has handed the
   * audio to the playback sink. The message holds the output index and the
   * timestamps.
   */
  agent_output_audio: (audio: Uint8Array, message: InteractionAgentOutputAudioMessage) => void;
  /** The conversation emits this event when the server sends the final text of one of Omnio's outputs. */
  agent_output_text_end: (update: { text: string; output_index: number; connection: number }) => void;
  /**
   * The conversation emits this event when a tool call of any kind ends: the
   * server sends its `tool_result`, and the transcript holds the call.
   */
  tool_result: (call: ConversationTranscriptToolCall, result: ConversationTranscriptToolResult) => void;
  /**
   * The conversation emits this event when it moves to the `ended` state, for
   * any cause. For the cause `error`, the conversation emits this event right
   * after the `error` event.
   */
  ended: (end: ConversationEndInfo) => void;
  /**
   * The conversation emits this event for a problem that does not end the
   * conversation. The snapshot does not keep the problem.
   *
   * The problems are a rejected message, as a `RealtimeError` with the
   * `user_text_rejected`, `event_rejected` or `message_rejected` message in
   * `raw`; invalid or rejected app state, as a `ConversationAppStateError`; an
   * error that a tool handler or `before_send` throws; an event that cannot be
   * serialized; and an error that a listener of this conversation or of its
   * session throws.
   */
  warning: (error: Error) => void;
  /**
   * The conversation emits this event when an error ends the conversation,
   * including a start or a resume that failed. The snapshot holds the error
   * in `error`. The conversation then emits `ended`, with the cause `error`.
   */
  error: (error: Error) => void;
};

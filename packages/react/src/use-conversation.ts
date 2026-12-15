'use client';

/**
 * The {@link useConversation} hook, which runs a voice conversation with Omnio
 * over the Interactions API.
 */

import {
  BrowserConversation,
  conversationPhase,
  isConversationActive,
  isConversationStopping,
  canStartConversation,
} from '@soniox/client';
import type {
  BrowserConversationGrantContext,
  BrowserConversationMicrophone,
  BrowserConversationOptions,
  BrowserConversationSnapshot,
  ConversationAppStateContent,
  InteractionClientGrant,
  ConversationEndInfo,
  InteractionEventSource,
  InteractionConnectionHealth,
  InteractionTransport,
  ConversationLogOptions,
  ConversationPhase,
  ConversationStatus,
  ConversationTranscriptItem,
  ConversationTranscriptToolCall,
  ConversationTranscriptToolResult,
  ConversationToolHandler,
  ConversationToolHandlers,
} from '@soniox/client';
import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';

import { SonioxContext } from './context.js';

/**
 * The configuration of {@link useConversation}.
 *
 * The type parameter `G` is the type of the grant that `getGrant` returns,
 * including the fields that the backend adds. The fields `grant` and
 * `snapshot.grant` of the return value of the hook keep this type.
 */
export type UseConversationConfig<G extends InteractionClientGrant = InteractionClientGrant> = {
  /**
   * The function that gets a grant for a new interaction from the backend.
   *
   * The backend can create the grant with `createGrant` of the Node SDK. The
   * conversation calls this function at every `start()`, after it has opened the
   * microphone, and at every `resume()`. The context holds the current app state
   * as `initial_state`, which the backend should pass on as the
   * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#initial_state | initial_state}
   * of the interaction. At a `resume()`, the context also holds
   * `resume_interaction_id`, and the backend must create an interaction that
   * resumes that interaction. The hook calls the `getGrant` of the latest
   * render.
   */
  getGrant: (context: BrowserConversationGrantContext) => G | Promise<G>;
  /**
   * The tool handlers of the `function` tools: an object keyed by tool name,
   * or a function that returns the handler for a name.
   *
   * The application can build the object with {@link defineToolHandlers} to keep
   * the types of the `(args, call)` parameters of each handler. When the server
   * sends a
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_call | tool_call}
   * message, the hook looks up the handler in the latest render, so the handler
   * sees the current props and state. Code of a handler that runs after a render,
   * such as code after an `await`, must read the state of the conversation with
   * `getState()` of the hook, or with `call.getSnapshot()`, and not with a field
   * captured at render.
   *
   * The conversation sends the tool result after the next render and its
   * effects, so that changes that the handler makes with
   * {@link useConversationAppState} reach Omnio first. The conversation sends a
   * string that the handler returns as it is, `undefined` or `null` as `"ok"`,
   * and any other value as JSON. If the handler throws an
   * {@link InteractionToolError}, the conversation sends the message of the
   * error as the error of the tool result. If the handler throws any other
   * error, the conversation sends the error `"The tool failed."`, and reports
   * the error to `onWarning`. If no handler matches the name of the tool, the
   * conversation sends an error result. The conversation does not send the
   * result of a call that it has aborted: a call that the server has
   * cancelled, or a call that a stop, a resume or the end of the connection
   * has interrupted.
   *
   * A tool handler that ends the conversation must call one of two methods of
   * `call`:
   *
   * - With `call.stopAfterPlayback()`, the conversation waits until Omnio's
   *   queued speech has played, at most 30 seconds by default, then sends the
   *   tool result, and then stops.
   * - With `call.stopWhenQuiet()`, the conversation sends the tool result
   *   without waiting for playback, and stops at the next quiet moment, so that
   *   Omnio can still say goodbye.
   *
   * Shared code that ends the conversation needs the `call` object of the
   * handler.
   *
   * @see {@link https://docs.soniox.com/omnio/tools | Tools}
   */
  toolHandlers?: ConversationToolHandlers | undefined;
  /**
   * The callback for the end of a tool call of any kind.
   *
   * The hook calls it when the server sends a
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_result-1 | tool_result}
   * message, with the call and the result from the transcript. The application can
   * use it, for example, to reload data that a webhook tool has changed.
   */
  onToolResult?: ((call: ConversationTranscriptToolCall, result: ConversationTranscriptToolResult) => void) | undefined;
  /**
   * The callback for the final text of one of Omnio's outputs.
   *
   * The hook calls it when the server sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_text_end | agent_output_text_end},
   * with the text and the index of the output.
   */
  onAgentOutputTextEnd?: ((text: string, outputIndex: number) => void) | undefined;
  /**
   * The callback for the end of the conversation.
   *
   * The hook calls it every time the conversation moves to the `ended` state,
   * for every cause. After a failure, the end has the cause `error`, and the
   * hook has called `onError` first.
   */
  onEnded?: ((end: ConversationEndInfo) => void) | undefined;
  /**
   * The callback for a failure that ends the conversation, or prevents it from
   * starting.
   *
   * The hook calls it with the error that the `error` field then holds, after
   * the conversation has moved to the `ended` state. The hook then calls
   * `onEnded`.
   */
  onError?: ((error: Error) => void) | undefined;
  /**
   * The callback for a problem that does not end the conversation.
   *
   * The hook calls it for a message that the server rejected, invalid or
   * rejected app state, a tool handler that threw, an event that the
   * conversation cannot serialize, an error of the microphone, and an error
   * that a listener of the conversation threw. The conversation does not keep
   * these errors in its state.
   */
  onWarning?: ((error: Error) => void) | undefined;
  /**
   * The microphone of the conversation: `true` for the default microphone,
   * `false` for a text-only conversation, track constraints, or a function
   * that returns track constraints.
   *
   * The hook reads the value of the latest render at each `start()`. The
   * `microphone` option of `start()` overrides it.
   *
   * @defaultValue true
   */
  microphone?: BrowserConversationMicrophone | undefined;
  /**
   * The behavior of the conversation when it cannot open the microphone.
   *
   * With `'fail'`, the start fails, and the conversation ends with the cause
   * `error`. With `'text'`, the conversation continues as a text-only
   * conversation, and the `microphoneStatus` field holds `'blocked'`. The hook
   * reads this option at the first render only.
   *
   * @defaultValue 'fail'
   */
  microphoneFallback?: 'fail' | 'text' | undefined;
  /**
   * Resumes the conversation by itself after the connection drops: up to
   * `attempts` resumes (default 6), the first after `delayMs` milliseconds
   * (default 1000) in the `resuming` state, and each later one after a longer
   * wait. Without this option, a dropped
   * connection ends the conversation with `end.cause` set to
   * `connection_lost`, and the application decides whether to call
   * `resume()`. See the `resume_on_connection_lost` option of
   * `BrowserConversation`. The hook reads this option at the first render
   * only.
   */
  resumeOnConnectionLost?: { attempts?: number | undefined; delayMs?: number | undefined } | undefined;
  /**
   * If `true`, the conversation plays Omnio's audio silently.
   *
   * Playback timing and the reported playback positions do not change. The
   * hook reads this option at the first render only. The application can
   * change the setting later with `setSpeakerMuted()`, or with the
   * `speakerMuted` option of `start()`.
   *
   * @defaultValue false
   */
  speakerMuted?: boolean | undefined;
  /**
   * The length of each of Omnio's outputs that the player buffers before it
   * plays the output, in seconds.
   *
   * A higher value helps on networks with jitter, where playback stutters. A
   * lower value reduces the latency. The hook sets `options.player.preroll_s`
   * to this value, and reads this option at the first render only.
   *
   * @defaultValue 0.3
   */
  playerPrerollS?: number | undefined;
  /**
   * The settings of the message log of the conversation, for a debug view.
   *
   * With `true`, the conversation keeps a log of its JSON messages with the
   * default `ConversationLogOptions`. An object sets the `limit` and
   * `audio` options of the log. Without this option, the log stays empty.
   * {@link useConversationLog} returns the log. The hook reads this option at
   * the first render only.
   */
  log?: boolean | ConversationLogOptions | undefined;
  /**
   * Further options of the `BrowserConversation`.
   *
   * The options `microphone`, `microphoneFallback`, `speakerMuted`, `log` and
   * `playerPrerollS` of the hook take precedence over the matching options
   * here. If `permissions` is not set here, the conversation uses the
   * permission resolver of the client of the nearest {@link SonioxProvider}.
   * A `before_send` function here runs after the hook has waited for a render.
   *
   * The options `options`, `log`, `playerPrerollS`, `microphoneFallback` and
   * `speakerMuted` take effect at the first render only. In development, the
   * hook logs a single warning to the console after the first change of one
   * of them. To apply new values, the application must remount the component,
   * for example with a new React `key`.
   */
  options?: Partial<Omit<BrowserConversationOptions, 'get_grant' | 'tool_handlers'>> | undefined;
};

/** The options of `start()` of {@link useConversation}. */
export type UseConversationStartOptions = {
  /**
   * The microphone of this conversation, which overrides the `microphone`
   * option of the hook. `false` starts a text-only conversation.
   */
  microphone?: BrowserConversationMicrophone | undefined;
  /**
   * If `true`, the conversation plays Omnio's audio silently; if `false`, out
   * loud. If the application omits it, the conversation keeps the current
   * setting.
   */
  speakerMuted?: boolean | undefined;
};

/** The options of `resume()` of {@link useConversation}. */
export type UseConversationResumeOptions = {
  /**
   * The id of the interaction to resume. Without it, the conversation resumes
   * the interaction of its latest connection.
   *
   * The application sets the field to resume an interaction of an earlier
   * conversation, such as one that it stored before the page reloaded, or one
   * that the user picked from a list. With the field, `resume()` also works
   * before the first `start()`.
   */
  interactionId?: string | undefined;
  /**
   * The microphone, when the resume opens the audio anew, before the first
   * start or after the end. Without it, a resume before the first start uses
   * the `microphone` option of the hook, and a resume after the end opens the
   * microphone again if the earlier conversation had it open.
   */
  microphone?: BrowserConversationMicrophone | undefined;
};

/** The options of `sendEvent()` of {@link useConversation}. */
export type UseConversationEventOptions = {
  /**
   * If `true`, the event can interrupt the user while the user is speaking.
   *
   * The hook sends the value as the `allow_interrupting_user` field of the
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#event | event}
   * message. If the application omits it, the hook omits the field, and the server
   * applies its default.
   */
  allowInterruptingUser?: boolean | undefined;
};

/**
 * The state of the conversation, with camelCase fields: the state fields of
 * the return value of {@link useConversation}, and the return value of its
 * `getState()`.
 *
 * The object is frozen. The hook builds a new object after every change of
 * the state.
 */
export interface UseConversationView<G extends InteractionClientGrant = InteractionClientGrant> {
  /**
   * The lifecycle state of the conversation: `idle`, `connecting`, `live`,
   * `resuming`, `stopping` or `ended`.
   *
   * `ConversationStatus` describes the transitions. The application
   * should test the boolean fields below rather than lists of states.
   */
  readonly status: ConversationStatus;
  /**
   * The state of the conversation for display: `status`, with the `ended`
   * state split into `failed` (ended with an error), `dropped` (the
   * connection dropped) and `ended` (any other end). See `ConversationPhase`.
   */
  readonly phase: ConversationPhase;
  /** Whether the conversation is in the `live` state. */
  readonly isLive: boolean;
  /** Whether the conversation is in the `connecting` or `resuming` state. */
  readonly isConnecting: boolean;
  /**
   * Whether a conversation is under way, that is, whether the conversation is
   * in the `connecting`, `live`, `resuming` or `stopping` state.
   */
  readonly isActive: boolean;
  /**
   * Whether `start()` can begin a conversation, that is, whether the
   * conversation is in the `idle` or `ended` state.
   */
  readonly canStart: boolean;
  /**
   * Whether the conversation is in the `stopping` state, in which the
   * conversation has begun to end the interaction and waits for the server to
   * end it.
   */
  readonly isStopping: boolean;
  /**
   * Whether at least one of Omnio's outputs has started and has not finished
   * playing. The value does not depend on `speakerMuted`.
   */
  readonly isAgentSpeaking: boolean;
  readonly interactionId: string | null;
  /**
   * The transcript of the conversation so far, including the items in
   * progress.
   *
   * Each item has a `type`: `user_input`, `agent_output`, `interruption`,
   * `event`, `tool_call` or `tool_result`. See
   * `ConversationTranscriptItem`. The conversation clears the transcript
   * at each `start()`, and keeps it across `resume()`.
   */
  readonly transcript: readonly ConversationTranscriptItem[];
  /**
   * The text of the user's speech that the server has recognized so far, from
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#user_hearing | user_hearing}:
   * the final part and the non-final part.
   *
   * The conversation clears the text when the server sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#user_input | user_input},
   * and when a connection ends.
   */
  readonly hearing: { final: string; nonfinal: string };
  /**
   * Whether the microphone is muted. While the microphone is muted, the
   * conversation streams zeroed samples.
   */
  readonly microphoneMuted: boolean;
  /** Whether the conversation plays Omnio's audio silently. */
  readonly speakerMuted: boolean;
  /**
   * The status of the microphone: `on` if the microphone is open, `off` if the
   * conversation is text-only or has released the microphone, or `blocked` if
   * the conversation could not open the microphone.
   */
  readonly microphoneStatus: 'on' | 'off' | 'blocked';
  /**
   * The transport of the latest connection that became ready: `webrtc` or
   * `websocket`, or `null` before the first one. See the `webrtc` option of
   * `BrowserConversation`.
   */
  readonly transport: InteractionTransport | null;
  /**
   * Whether the connection works (`ok`), or is interrupted and can still
   * recover (`interrupted`). The value is `null` while the conversation has no
   * connection that is ready. See the `connection_health_change` event of
   * `BrowserConversation`.
   */
  readonly connectionHealth: InteractionConnectionHealth | null;
  /**
   * The error that prevented the conversation from opening the microphone,
   * while `microphoneStatus` holds `blocked`; `null` otherwise.
   */
  readonly microphoneError: Error | null;
  /**
   * Whether the AudioContext of the conversation is running. The value is
   * `false` while the browser waits for a user gesture to start the audio.
   */
  readonly audioRunning: boolean;
  /**
   * The error that ended the conversation, or prevented it from starting;
   * `null` otherwise.
   *
   * The error can come from the microphone, the AudioContext, `getGrant`, the
   * connection, or an
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#error | error}
   * message of the server. While this field holds an error, the conversation is in
   * the `ended` state, and `end.cause` holds `error`. The conversation clears this
   * field at the next `start()` or `resume()`. The hook reports problems that do
   * not end the conversation to `onWarning` instead.
   */
  readonly error: Error | null;
  /**
   * The end of the conversation, while the conversation is in the `ended`
   * state; `null` otherwise.
   *
   * If the connection dropped, `end.cause` holds `connection_lost`. The
   * conversation does not resume by itself unless the application sets
   * `resumeOnConnectionLost`. To continue the conversation, the application
   * can call `resume()`. If the application calls `resume()`
   * outside a user gesture, the browser can hold back the audio: `audioRunning`
   * holds `false` until the user's next click or key press.
   *
   * @example Resume exactly once after a dropped connection
   * ```tsx
   * const retried = useRef(false);
   * useEffect(() => {
   *   if (voice.end?.cause !== 'connection_lost' || retried.current) return;
   *   retried.current = true;
   *   void voice.resume();
   * }, [voice.end, voice.resume]);
   * ```
   */
  readonly end: ConversationEndInfo | null;
  /**
   * The grant of the latest connection, as `getGrant` returned it, including
   * the fields that the backend added.
   *
   * The conversation sets this field to `null` at each `start()`, and sets it
   * to the grant when `getGrant` resolves. During a resume, the field can hold
   * the grant of the new interaction before `interactionId` changes.
   */
  readonly grant: G | null;
  /** The full snapshot of the `BrowserConversation`, with snake_case fields. */
  readonly snapshot: BrowserConversationSnapshot<G>;
}

/**
 * The return value of {@link useConversation}: the state of the conversation
 * as of the render, and stable members.
 *
 * The members `getState`, `conversation` and every action (`start`, `stop`,
 * `stopAfterPlayback`, `resume`, `sendUserText`, `sendEvent`, `setAppState`,
 * `setMicrophoneMuted`, `setSpeakerMuted`, `openMicrophone` and
 * `stopAgentOutput`) are stable: each is the same function or object in every
 * render, and the application can list it in the dependencies of an effect or
 * a callback. The object itself and its state fields change with the state.
 * Code that runs between renders, such as tool handlers, timers, event
 * listeners and effects, must read the current state with `getState()`, and
 * not with a field captured at render.
 *
 * The promises of the actions do not reject, so an event handler can call
 * `void voice.start()`. If `start()` or `resume()` fails, the conversation
 * ends, the `error` field holds the error, and the promise resolves. If
 * `sendUserText()`, `sendEvent()` or `openMicrophone()` fails, the promise
 * resolves with `false`. The promises of `stop()` and `stopAfterPlayback()`
 * resolve with the end of the conversation.
 *
 * The hook computes all fields from one snapshot. A copy with one field
 * overridden, such as `{ ...voice, status: 'live' }`, leaves the other fields,
 * such as `isLive` and `isActive`, unchanged. The application should derive a
 * new view from the fields instead of overriding them.
 */
export interface UseConversationReturn<
  G extends InteractionClientGrant = InteractionClientGrant,
> extends UseConversationView<G> {
  /**
   * Returns the current state of the conversation, from the latest snapshot
   * rather than the latest render.
   *
   * The function is the same in every render. The function returns the same
   * object until the state changes. Tool handlers, timers and other code that
   * runs between renders should read the state with this function.
   *
   * @example A tool handler that reads the state at the time of the call
   * ```tsx
   * const voice = useConversation({
   *   getGrant,
   *   toolHandlers: { whoami: () => ({ interaction: voice.getState().interactionId }) },
   * });
   * ```
   */
  readonly getState: () => UseConversationView<G>;

  /**
   * Starts a conversation.
   *
   * The application should call this method synchronously from a click or key
   * handler. The conversation creates its AudioContext before the method
   * returns, and a browser starts an AudioContext only inside a user gesture.
   * The conversation must be in the `idle` or `ended` state. In any other
   * state, the method does nothing, and the promise resolves at once.
   *
   * The conversation clears the transcript, the message log, the error and the end
   * of an earlier conversation, and moves to the `connecting` state. The
   * conversation then opens the microphone, unless the conversation is text-only,
   * calls `getGrant`, and connects. After the server sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready},
   * the conversation moves to the `live` state, and starts the microphone and the
   * player. The conversation then waits at most 1.5 seconds for the AudioContext
   * to start. If the AudioContext has not started by then, the conversation
   * starts it at the user's next click or key press.
   *
   * When the promise resolves after a successful start, the conversation has
   * reached the `live` state. If the start fails, the conversation moves to
   * the `ended` state with the cause `error`, the `error` field holds the
   * error, the hook calls `onError` and `onEnded`, and then the promise
   * resolves. If the application stops the conversation before it is ready,
   * the promise also resolves. The promise does not reject. In every case,
   * the application can call `start()` again after the conversation has
   * reached the `ended` state.
   *
   * @param options - The options of this start, which override the options of the hook.
   */
  readonly start: (options?: UseConversationStartOptions) => Promise<void>;
  /**
   * Ends the conversation.
   *
   * The conversation closes the microphone at once. In the `live` state, the
   * conversation then moves to the `stopping` state, cancels its pending tool
   * calls, stops the playing outputs, and waits for their final playback
   * positions, by default at most 300 milliseconds. The conversation then sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop | stop},
   * and waits for
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended}.
   * If the application calls this method again before the conversation has ended,
   * the method returns the promise of the first call.
   *
   * In the `connecting` and `resuming` states, the conversation closes the
   * connection without `stop`, and ends with the cause `closed`. In the `idle`
   * and `ended` states, the method ends nothing.
   *
   * When the promise resolves, the conversation is in the `ended` state, or
   * in the `idle` state if it has never started. The promise does not reject.
   *
   * With `options.timeoutMs`, the conversation waits at most that long for
   * `interaction_ended`, then closes the connection and ends with the cause
   * `closed`.
   *
   * @returns The end of the conversation. After a stop in the `live` state,
   * the end has the cause `server` and the reason `client_stop`, unless the
   * connection drops first. In the `idle` state, the end has the cause
   * `closed`. In the `ended` state, the method returns the existing end.
   */
  readonly stop: (options?: { timeoutMs?: number | undefined }) => Promise<ConversationEndInfo>;
  /**
   * Ends the conversation after Omnio's queued speech has played.
   *
   * In the `live` state, the conversation waits until none of Omnio's outputs
   * is playing, at most `timeoutMs` milliseconds. The conversation then waits
   * until it has sent the typed text, events and tool results in its queue,
   * and then stops as `stop()` does. The microphone stays open until the
   * conversation stops. In any other state, the method calls `stop()` at once.
   *
   * @param timeoutMs - The longest wait for playback, in milliseconds. If the application omits it, the conversation waits at most 30000 milliseconds.
   * @returns The end of the conversation, as `stop()` returns it.
   */
  readonly stopAfterPlayback: (timeoutMs?: number) => Promise<ConversationEndInfo>;
  /**
   * Continues the conversation in a new interaction that resumes the current
   * interaction, or the interaction of `options.interactionId`.
   *
   * The conversation must be in the `live` or `ended` state, for example after
   * a dropped connection, or in the `idle` state with
   * `options.interactionId`. In any other state, the method does nothing, and
   * the promise resolves at once. A resume from the `idle` state begins with
   * an empty transcript. Unless the application sets
   * `resumeOnConnectionLost`, the hook never resumes by itself: after a
   * dropped connection, `end.cause` holds `connection_lost`, and the
   * application decides whether to resume. After the end, the conversation
   * starts the audio anew, so the application should call this method from a
   * user gesture, as for `start()`.
   *
   * The conversation clears the error and the end, and moves to the
   * `resuming` state. In the `live` state, the conversation first ends the
   * current interaction: it cancels the pending tool calls, stops the playing
   * outputs, sends `stop`, and waits at most 5 seconds for
   * `interaction_ended`. Meanwhile, the microphone and the AudioContext keep
   * running, and the conversation holds the user's audio, by default the
   * latest 10 seconds, and the user's typed text and events until the new
   * connection is ready. The new interaction must use the same sample rates as
   * the current one.
   *
   * The conversation then calls `getGrant` with `options.interactionId`, or
   * else the ID of the current interaction, as `resume_interaction_id`, and
   * connects. The conversation
   * keeps the transcript and the app state.
   *
   * When the promise resolves after a successful resume, the conversation has
   * reached the `live` state. A failed resume ends the conversation as a
   * failed `start()` does: the conversation moves to the `ended` state with the
   * cause `error`, and the `error` field holds the error. The promise does not
   * reject.
   *
   * @see {@link https://docs.soniox.com/omnio/resume | Resuming}
   */
  resume(options?: UseConversationResumeOptions): Promise<void>;
  /**
   * Sends text that the user typed, as a
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#user_text | user_text}
   * message.
   *
   * The conversation trims the text, and ignores empty text. The conversation
   * must be in the `connecting`, `live` or `resuming` state. In the
   * `connecting` and `resuming` states, the conversation holds the text until
   * the connection is ready, with at most 50 held text messages and events by
   * default.
   *
   * The conversation sends the text after the messages that it has queued
   * earlier, and after the next render and its effects, so that changes made
   * with {@link useConversationAppState} in the same update reach Omnio first.
   * Before the text, the conversation sends the pending changes of the app
   * state.
   *
   * @returns `true` if the conversation has sent the text. `false` if the
   * text is empty, the conversation is in another state, too many messages
   * are held, or the connection ends first. The promise does not reject.
   */
  readonly sendUserText: (text: string) => Promise<boolean>;
  /**
   * Sends an
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#event | event}
   * message that reports an event of the user or of the system.
   *
   * The conversation sends string content as it is, and object content as
   * JSON. If the conversation cannot serialize the object, the conversation
   * does not send the event, and reports the error to `onWarning`. Otherwise
   * the conversation sends the event in the same states, in the same order,
   * and after the same render as typed text, as `sendUserText()` describes.
   *
   * @param source - The source of the event: `user` or `system`.
   * @param content - The content of the event: text, or an object.
   * @param options - The options of the event.
   * @returns `true` if the conversation has sent the event, and `false`
   * otherwise. The promise does not reject.
   * @see {@link https://docs.soniox.com/omnio/events | Events and changes of mind}
   */
  readonly sendEvent: (
    source: InteractionEventSource,
    content: string | object,
    options?: UseConversationEventOptions
  ) => Promise<boolean>;
  /**
   * Sets one name of the app state, outside React.
   *
   * Components should use {@link useConversationAppState} instead. The
   * conversation sends an object or an array as JSON. `null` clears the name,
   * and `undefined` leaves the name as it is. The conversation keeps the app
   * state across connections, and sends the changes while a connection is
   * ready.
   *
   * @see {@link https://docs.soniox.com/omnio/state | State}
   */
  readonly setAppState: (name: string, content: ConversationAppStateContent) => void;
  /**
   * Mutes or unmutes the microphone. While the microphone is muted, the
   * conversation streams zeroed samples.
   */
  readonly setMicrophoneMuted: (muted: boolean) => void;
  /**
   * Mutes or unmutes Omnio's audio. Playback timing and the reported playback
   * positions do not change.
   */
  readonly setSpeakerMuted: (muted: boolean) => void;
  /**
   * Opens the microphone in a conversation that runs without one.
   *
   * The conversation must be in the `connecting`, `live` or `resuming` state.
   * In any other state, the promise resolves with `false`. If the microphone
   * is already open, the promise resolves with `true`.
   *
   * The conversation asks the browser for the microphone, with the
   * `microphone` option of the first render, or with the default microphone if
   * that option is `false`. The conversation does not restart its audio. If
   * the browser refuses the microphone, `microphoneStatus` holds `blocked`,
   * and `microphoneError` holds the error.
   *
   * @returns Whether the microphone is open. The promise does not reject.
   */
  readonly openMicrophone: () => Promise<boolean>;
  /**
   * Stops Omnio's speech.
   *
   * In the `live` state, the conversation drops the audio that has not played,
   * reports the final playback positions, and sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop_agent_output | stop_agent_output}.
   * The conversation continues. In any other state, the method does nothing.
   *
   * @see {@link https://docs.soniox.com/omnio/playback-and-interruptions | Playback & interruptions}
   */
  readonly stopAgentOutput: () => void;

  /**
   * The `BrowserConversation` of the hook, with its `controller`,
   * `appState`, `log` and events, for a debug view.
   */
  readonly conversation: BrowserConversation<G>;
}

type Actions<G extends InteractionClientGrant> = Pick<
  UseConversationReturn<G>,
  | 'getState'
  | 'start'
  | 'stop'
  | 'stopAfterPlayback'
  | 'resume'
  | 'sendUserText'
  | 'sendEvent'
  | 'setAppState'
  | 'setMicrophoneMuted'
  | 'setSpeakerMuted'
  | 'openMicrophone'
  | 'stopAgentOutput'
  | 'conversation'
>;

function findHandler(
  handlers: ConversationToolHandlers | undefined,
  name: string
): ConversationToolHandler | undefined {
  if (!handlers) return undefined;
  if (typeof handlers === 'function') return handlers(name);
  return Object.prototype.hasOwnProperty.call(handlers, name) ? handlers[name] : undefined;
}

/** The options of {@link UseConversationConfig} that the hook reads at the first render only. */
const READ_ONCE = [
  'options',
  'log',
  'playerPrerollS',
  'microphoneFallback',
  'speakerMuted',
  'resumeOnConnectionLost',
] as const;

/**
 * Converts the options in `READ_ONCE` to text, to compare them between
 * renders.
 *
 * A function counts by its presence, and an object by its JSON, so an inline
 * object or callback with the same content does not count as a change. The
 * function returns an empty string for an option that it cannot serialize,
 * such as an object with a cycle.
 */
function readOnceKeys(config: UseConversationConfig<InteractionClientGrant>): string[] {
  return READ_ONCE.map((key) => {
    try {
      return (
        JSON.stringify(config[key], (_name, value: unknown) =>
          typeof value === 'function' ? '[function]' : value === undefined ? '[undefined]' : value
        ) ?? ''
      );
    } catch {
      // Not serializable (a cycle): not compared.
      return '';
    }
  });
}

type StateCache<G extends InteractionClientGrant> = {
  snapshot: BrowserConversationSnapshot<G>;
  state: UseConversationView<G>;
};

/**
 * Returns the state of a snapshot. Returns the cached state while the snapshot
 * is the same object, so that `getState()` and the renders return one object
 * per change.
 */
function cachedState<G extends InteractionClientGrant>(
  cache: { current: StateCache<G> | null },
  snapshot: BrowserConversationSnapshot<G>
): UseConversationView<G> {
  const cached = cache.current;
  if (cached && cached.snapshot === snapshot) return cached.state;
  const state = toState(snapshot);
  cache.current = { snapshot, state };
  return state;
}

function toState<G extends InteractionClientGrant>(snapshot: BrowserConversationSnapshot<G>): UseConversationView<G> {
  const status = snapshot.status;
  return Object.freeze({
    status,
    phase: conversationPhase(snapshot),
    isLive: status === 'live',
    isConnecting: status === 'connecting' || status === 'resuming',
    isActive: isConversationActive(status),
    canStart: canStartConversation(status),
    isStopping: isConversationStopping(status),
    isAgentSpeaking: snapshot.playing.length > 0,
    interactionId: snapshot.interaction_id,
    transcript: snapshot.transcript,
    hearing: snapshot.hearing,
    microphoneMuted: snapshot.microphone_muted,
    speakerMuted: snapshot.speaker_muted,
    microphoneStatus: snapshot.microphone_status,
    transport: snapshot.transport,
    connectionHealth: snapshot.connection_health,
    microphoneError: snapshot.microphone_error,
    audioRunning: snapshot.audio_running,
    error: snapshot.error,
    end: snapshot.end,
    grant: snapshot.grant,
    snapshot,
  });
}

/**
 * Runs a voice conversation with Omnio for the lifetime of the component.
 *
 * The hook creates a `BrowserConversation` at the first render. The hook
 * works with or without a {@link SonioxProvider}, because the grant carries the
 * connection. Two hooks in one component hold two independent conversations.
 * When the component unmounts, the hook disposes of the conversation: the
 * conversation releases the microphone and the audio, and, if a conversation
 * is under way, closes the connection without `stop` and ends with the cause
 * `closed`.
 *
 * The conversation sends typed text, events and tool results after the next
 * render and its effects, so that the app state set with
 * {@link useConversationAppState} in the same update reaches Omnio first.
 *
 * @example
 * ```tsx
 * const voice = useConversation({
 *   getGrant: ({ initial_state, signal }) =>
 *     fetch('/api/voice', { method: 'POST', body: JSON.stringify({ initial_state }), signal }).then((r) => r.json()),
 *   toolHandlers: { open_page: ({ id }) => { setPage(id); return 'ok'; } },
 * });
 * useConversationAppState(voice, 'page', { id: page });
 * return <button onClick={() => voice.start()}>{voice.status}</button>;
 * ```
 */
export function useConversation<G extends InteractionClientGrant = InteractionClientGrant>(
  config: UseConversationConfig<G>
): UseConversationReturn<G> {
  const latest = useRef(config);
  latest.current = config;
  const client = useContext(SonioxContext);

  // Resolved in the next commit's effects: see `before_send` below.
  const [, setRenderTick] = useState(0);
  const waiters = useRef<(() => void)[]>([]);
  const mounted = useRef(false);

  const conversationRef = useRef<BrowserConversation<G> | null>(null);
  // The options read once, as of the first render, to warn in development when they change.
  const readOnce = useRef<string[] | null>(null);
  const warnedReadOnce = useRef(false);
  if (conversationRef.current === null) {
    readOnce.current = readOnceKeys(config);
    const {
      options = {},
      microphone,
      microphoneFallback,
      speakerMuted,
      log,
      playerPrerollS,
      resumeOnConnectionLost,
    } = config;
    const userBeforeSend = options.before_send;
    const created = new BrowserConversation<G>({
      ...options,
      permissions: options.permissions ?? client?.permissions,
      microphone: microphone ?? options.microphone,
      microphone_fallback: microphoneFallback ?? options.microphone_fallback,
      speaker_muted: speakerMuted ?? options.speaker_muted,
      log: log ?? options.log,
      player: playerPrerollS !== undefined ? { ...options.player, preroll_s: playerPrerollS } : options.player,
      resume_on_connection_lost: resumeOnConnectionLost
        ? { attempts: resumeOnConnectionLost.attempts, delay_ms: resumeOnConnectionLost.delayMs }
        : options.resume_on_connection_lost,
      get_grant: (context) => latest.current.getGrant(context),
      tool_handlers: (name) => findHandler(latest.current.toolHandlers, name),
      // Before text, an event or a tool result: let React render and run the
      // effects of useConversationAppState, so the app state is current.
      before_send: async () => {
        if (mounted.current) {
          await new Promise<void>((resolve) => {
            waiters.current.push(resolve);
            setRenderTick((n) => n + 1);
          });
        }
        await userBeforeSend?.();
      },
    });
    created.on('tool_result', (call, result) => latest.current.onToolResult?.(call, result));
    created.on('agent_output_text_end', (update) =>
      latest.current.onAgentOutputTextEnd?.(update.text, update.output_index)
    );
    created.on('ended', (end) => latest.current.onEnded?.(end));
    created.on('error', (error) => latest.current.onError?.(error));
    created.on('warning', (error) => latest.current.onWarning?.(error));
    conversationRef.current = created;
  }
  const conversation = conversationRef.current;

  if (process.env.NODE_ENV !== 'production' && !warnedReadOnce.current && readOnce.current) {
    const first = readOnce.current;
    const now = readOnceKeys(config);
    const changed = READ_ONCE.filter((_, i) => first[i] !== now[i]);
    if (changed.length > 0) {
      warnedReadOnce.current = true;
      // eslint-disable-next-line no-console
      console.warn(
        `[@soniox/react] useConversation ${changed.join(', ')} changed after the first render. ` +
          'These options are read once, when the conversation is created, and the change has no effect. ' +
          'Remount the component with a React key to apply it.'
      );
    }
  }

  // Resolving lets each waiter go on in a microtask, after every effect of this commit.
  useEffect(() => {
    for (const resolve of waiters.current.splice(0)) resolve();
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const resolve of waiters.current.splice(0)) resolve();
      conversation.dispose();
    };
  }, [conversation]);

  const snapshot = useSyncExternalStore(conversation.subscribe, conversation.getSnapshot, conversation.getSnapshot);
  // The latest state built, so getState() and renders return one object per change.
  const stateCache = useRef<StateCache<G> | null>(null);

  const actions = useMemo<Actions<G>>(() => {
    // A failed start or resume ends the conversation with the failure in the snapshot's
    // `error`, and was reported to onError; a conversation stopped while connecting is no failure.
    const begin = (call: () => Promise<void>): Promise<void> => call().catch(() => undefined);
    return {
      conversation,
      getState: () => cachedState(stateCache, conversation.getSnapshot()),
      start: (options = {}) => {
        if (!canStartConversation(conversation.getSnapshot().status)) return Promise.resolve();
        // Synchronously: BrowserConversation.start() creates the AudioContext inside the gesture.
        return begin(() =>
          conversation.start({
            microphone: options.microphone ?? latest.current.microphone,
            speaker_muted: options.speakerMuted,
          })
        );
      },
      stop: (options) =>
        conversation.stop(options?.timeoutMs !== undefined ? { timeout_ms: options.timeoutMs } : undefined),
      stopAfterPlayback: (timeoutMs) => conversation.stopAfterPlayback(timeoutMs),
      resume: (options = {}) => {
        const status = conversation.getSnapshot().status;
        const id = options.interactionId;
        if (status === 'idle' ? id === undefined : status !== 'live' && status !== 'ended') return Promise.resolve();
        return begin(() =>
          conversation.resume({
            ...(id !== undefined && { interaction_id: id }),
            microphone: options.microphone ?? (status === 'idle' ? latest.current.microphone : undefined),
          })
        );
      },
      sendUserText: (text) => conversation.sendUserText(text),
      sendEvent: (source, content, options) =>
        conversation.sendEvent(
          source,
          content,
          options?.allowInterruptingUser !== undefined
            ? { allow_interrupting_user: options.allowInterruptingUser }
            : undefined
        ),
      setAppState: (name, content) => conversation.setAppState(name, content),
      setMicrophoneMuted: (muted) => conversation.setMicrophoneMuted(muted),
      setSpeakerMuted: (muted) => conversation.setSpeakerMuted(muted),
      openMicrophone: () => conversation.openMicrophone(),
      stopAgentOutput: () => conversation.stopAgentOutput(),
    };
  }, [conversation]);

  const state = cachedState(stateCache, snapshot);
  return useMemo<UseConversationReturn<G>>(() => ({ ...state, ...actions }), [state, actions]);
}

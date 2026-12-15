import type {
  ConversationAppStateContent,
  ConversationAppStateManager,
  ConversationConnectTarget,
  ConversationEvents,
  ConversationOptions,
  ConversationEndInfo,
  ConversationLogEntry,
  ConversationLogStore,
  ConversationSnapshot,
  ConversationStatus,
  ConversationStopOptions,
  ConversationStopWhenQuietOptions,
  ConversationToolCallContext,
  ConversationToolHandlers,
} from '../../types/interaction-helpers.js';
import type {
  InteractionAgentOutputAudioMessage,
  InteractionClientMessage,
  InteractionEventSource,
  InteractionReadyMessage,
  InteractionServerMessage,
  InteractionServerMessageOf,
  InteractionTransport,
} from '../../types/interactions.js';
import type { AudioData } from '../../types/realtime.js';
import { toUint8Array } from '../audio-codec.js';
import { TypedEmitter } from '../emitter.js';
import { ConnectionError, RealtimeError, StateError } from '../errors.js';
import type { InteractionSession } from '../interaction.js';

import { AppStateManager } from './app-state.js';
import { MessageLog } from './log.js';
import { PlaybackLedger } from './playback.js';
import { isSessionOver, listenToSession, trySend, type SessionPort } from './session-port.js';
import { SnapshotStore } from './store.js';
import { runToolCall } from './tools.js';
import {
  EMPTY_TRANSCRIPT,
  connectionOf,
  countRunningTools,
  findToolCall,
  reduceTranscript,
  type TranscriptAction,
  type TranscriptState,
} from './transcript.js';

const DEFAULT_STOP_GRACE_MS = 300;
/**
 * The milliseconds that the conversation adds to the `cancel_grace_ms` of the sink when it waits for the
 * final playback positions after a cancel.
 */
const CANCEL_GRACE_MARGIN_MS = 50;
const DEFAULT_HOLD_AUDIO_MS = 10000;
const DEFAULT_HOLD_MESSAGES = 50;
const PLAYBACK_IDLE_CAP_MS = 30000;
const RESUME_DRAIN_MS = 5000;
const DEFAULT_QUIET_MS = 1000;
const DEFAULT_OWED_MS = 4000;

/** One connection of the conversation: its session, and the state that belongs to the connection. */
type Connection = {
  id: number;
  session: SessionPort;
  target: ConversationConnectTarget;
  ready: InteractionReadyMessage | null;
  /**
   * The promise that settles when the playback sink is attached. The field is `null` until the session
   * receives `interaction_ready`.
   */
  attaching: Promise<void> | null;
  unlisten: () => void;
  /**
   * The typed texts that the session has sent, and that the server has not yet echoed in `user_input` or
   * rejected with `user_text_rejected`. A typed `user_input` removes the text that it matches; if its text
   * matches no sent text, for example because the user also spoke, it removes every text.
   */
  pendingTyped: string[];
  /** The abort controllers of the running `function` tool calls, by call id. */
  calls: Map<string, AbortController>;
  /** The `interaction_ended` message of the connection, once the server has sent it. */
  ended: InteractionServerMessageOf<'interaction_ended'> | null;
};

/** The way a tool handler ends the interaction: with `call.stopAfterPlayback()` or with `call.stopWhenQuiet()`. */
type ToolEnding =
  { after: 'playback'; timeout_ms: number } | { after: 'quiet'; options: ConversationStopWhenQuietOptions };

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function nonNegative(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** Returns the number of bytes that base64 text decodes to. */
function base64Bytes(text: string): number {
  const padding = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((text.length * 3) / 4) - padding);
}

/**
 * Returns whether two snapshots hold the same values. Each field must hold the same object, except
 * `playing`, which must list the same outputs in the same order.
 */
function sameSnapshot(a: ConversationSnapshot, b: ConversationSnapshot): boolean {
  for (const key of Object.keys(b) as (keyof ConversationSnapshot)[]) {
    if (key === 'playing') {
      if (a.playing.length !== b.playing.length || a.playing.some((index, i) => index !== b.playing[i])) return false;
    } else if (!Object.is(a[key], b[key])) return false;
  }
  return true;
}

/**
 * The end with the cause `closed`. The conversation reports this end when it ends without a message from
 * the server, and when the application calls `stop()` while there is nothing to end.
 */
const CLOSED_END: ConversationEndInfo = Object.freeze({ cause: 'closed', reason: null, message: null });

/**
 * Waits for `promise` to settle, for at most `ms` milliseconds. The returned promise resolves in both
 * cases, and never rejects.
 */
async function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    promise.then(
      () => undefined,
      () => undefined
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

/**
 * A conversation with Omnio, across one or more connections.
 *
 * The conversation runs the `function` tools with the tool handlers of the application, sends the app
 * state, routes Omnio's audio to a playback sink, reports the part of each output the user heard, and
 * keeps a transcript. Before the conversation sends
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop | stop}, it reports the
 * final playback positions. The conversation holds no audio device and depends on no UI framework: the
 * application, or a browser or server wrapper, must provide the playback sink and the user's audio.
 *
 * The `subscribe` and `getSnapshot` methods are bound, so the application can pass them to an external
 * store such as React's `useSyncExternalStore`.
 *
 * The `status` field of the snapshot holds the state of the conversation. {@link ConversationStatus} lists
 * the states and the transitions between them.
 *
 * @example
 * ```typescript
 * const conversation = new Conversation({
 *   playback: new PacedAudioSink({ write: (audio) => call.play(audio) }),
 *   tool_handlers: { hang_up: (_args, call) => { call.stopAfterPlayback(); return 'ok'; } },
 * });
 * conversation.on('ended', () => call.hangUp());
 * await conversation.start(() => ({ session: InteractionSession.join(grant), initial_state: grant.initial_state }));
 * phone.on('audio', (chunk) => conversation.sendAudio(chunk));
 * ```
 */
export class Conversation extends TypedEmitter<ConversationEvents> {
  /**
   * The event that reports an error that a listener throws. Such an error does not end the conversation:
   * the conversation emits it as a `warning` event.
   */
  protected override readonly errorEvent = 'warning';

  /**
   * The app-state manager of the conversation. The manager keeps its content across connections, and
   * across calls of `start()`.
   */
  get appState(): ConversationAppStateManager {
    return this.stateManager;
  }
  /**
   * The message log of the conversation. The log stays empty unless the application sets the `log`
   * option. Each call of `start()` clears the log.
   */
  get log(): ConversationLogStore {
    return this.messageLog;
  }
  /**
   * The handlers of the `function` tools. The conversation looks up the handler when the server sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_call | tool_call}, so the
   * application can replace this property at any time.
   */
  toolHandlers: ConversationToolHandlers;

  private readonly beforeSendHook: ConversationOptions['before_send'];
  private readonly holdAudioMs: number;
  private readonly holdMessages: number;
  private readonly stopGraceMs: number;
  private readonly now: () => number;
  private readonly ledger: PlaybackLedger;
  private readonly stateManager: AppStateManager;
  private readonly messageLog: MessageLog;
  private readonly store: SnapshotStore<ConversationSnapshot>;

  private status: ConversationStatus = 'idle';
  private conn: Connection | null = null;
  private connectionCount = 0;
  private run = 0;
  private conversationRun = 0;
  /** Greater than 0 while the `before_send` hook runs. */
  private beforeSendDepth = 0;
  private lastReady: InteractionReadyMessage | null = null;
  private lastTransport: InteractionTransport | null = null;
  private transcript: TranscriptState = EMPTY_TRANSCRIPT;
  private error: Error | null = null;
  private end: ConversationEndInfo | null = null;
  private lastActivityAt: number;
  /** Whether the conversation was busy at the last publish. See {@link isBusy}. */
  private wasBusy = false;
  /** The time, by the `now` clock, at which the conversation last stopped being busy. */
  private idleSince = 0;
  private seq = 0;

  private turnChain: Promise<unknown> = Promise.resolve();
  /** The number of typed texts in the send queue. */
  private queuedText = 0;
  /** The number of texts and events that the conversation holds until it is in the `live` state. */
  private heldTurns = 0;
  private heldAudio: { at: number; audio: Uint8Array }[] = [];
  private statusWaiters: (() => void)[] = [];
  private endWaiters: ((end: ConversationEndInfo) => void)[] = [];
  private stopPromise: Promise<ConversationEndInfo> | null = null;
  /**
   * The checks of the pending quiet waits of `stopWhenQuiet()`. The conversation calls each check after
   * every publish.
   */
  private readonly quietChecks = new Set<() => void>();

  constructor(options: ConversationOptions = {}) {
    super();
    this.toolHandlers = options.tool_handlers ?? {};
    this.beforeSendHook = options.before_send;
    this.holdAudioMs = nonNegative(options.hold?.audio_ms, DEFAULT_HOLD_AUDIO_MS);
    this.holdMessages = nonNegative(options.hold?.messages, DEFAULT_HOLD_MESSAGES);
    this.stopGraceMs = nonNegative(options.stop_grace_ms, DEFAULT_STOP_GRACE_MS);
    this.now = options.now ?? Date.now;
    this.lastActivityAt = this.now();
    this.stateManager = new AppStateManager({
      ...options.app_state,
      now: this.now,
      on_error: (error) => this.warn(error),
    });
    this.ledger = new PlaybackLedger({
      sink: options.playback,
      on_finished: (output_index, how) => {
        this.lastActivityAt = this.now();
        this.record({ type: 'agent_finished', output_index, how });
      },
    });
    this.messageLog = new MessageLog(options.log);
    this.store = new SnapshotStore(this.snapshot());
  }

  /**
   * Registers a listener for changes of the snapshot.
   *
   * @returns The function that removes the listener.
   */
  readonly subscribe = (listener: () => void): (() => void) => this.store.subscribe(listener);

  /**
   * Returns the current snapshot. The conversation replaces the snapshot with a new frozen object after
   * every change, and returns the same object while nothing changes.
   */
  readonly getSnapshot = (): ConversationSnapshot => this.store.getSnapshot();

  /**
   * The session of the current connection, for access to the raw protocol, or `null` when the
   * conversation has no connection.
   */
  get session(): InteractionSession | null {
    return this.conn?.target.session ?? null;
  }

  /**
   * The id of the interaction of the latest connection that received `interaction_ready`, or `null`
   * before the first one. The value remains after the conversation ends, until the next `start()`.
   */
  get interactionId(): string | null {
    return this.lastReady?.interaction_id ?? null;
  }

  /**
   * The
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready}
   * message of the latest connection, or `null` before the first one. The value remains after the
   * conversation ends, until the next `start()`.
   */
  get ready(): InteractionReadyMessage | null {
    return this.lastReady;
  }

  /**
   * Starts a conversation on its first connection.
   *
   * The conversation must be in the `idle` or `ended` state. The `connect` factory must return a target
   * whose session has not connected yet.
   *
   * The conversation clears the transcript, the error, the end, the held audio and the message log of
   * an earlier conversation, and keeps the app state. The conversation moves to the `connecting` state,
   * calls `connect`, connects the session, and waits for
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready}.
   * The conversation sets no limit on this wait; the session applies its own ready timeout. When the
   * server sends `interaction_ready`, the conversation attaches the app state and the playback sink,
   * sends the app state, moves to the `live` state, and emits `ready`. The conversation then waits for
   * the playback sink to finish attaching.
   *
   * When the promise resolves, the conversation is in the `live` state, and the playback sink is
   * attached.
   *
   * When the promise rejects, the conversation is in the `ended` state, and the application can call
   * `start()` again. If `connect` throws, the connection fails before the server sends
   * `interaction_ready`, or the playback sink fails to attach, the end has the cause `error`, the `error`
   * field of the snapshot holds the error, and the conversation has emitted `error` and `ended`. If the
   * server sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended}
   * before `interaction_ready`, the end has the cause `server`. If the application calls `close()` or
   * `stop()` before the connection is ready, the end has the cause `closed`.
   *
   * @param connect - The factory of the connect target. The conversation calls it exactly once.
   * @returns The `interaction_ready` message, after the playback sink is attached.
   * @throws {@link StateError} If the conversation is in a state other than `idle` or `ended`.
   * @throws {@link StateError} If the application calls `close()` or `stop()` before the connection is ready.
   * @throws The error that `connect` throws, the error of the session if the connection fails before the
   * server sends `interaction_ready`, or the error of the playback sink if the sink fails to attach.
   */
  start(
    connect: () => ConversationConnectTarget | Promise<ConversationConnectTarget>
  ): Promise<InteractionReadyMessage> {
    if (this.status !== 'idle' && this.status !== 'ended') {
      return Promise.reject(new StateError(`Cannot start: the conversation is ${this.status}`));
    }
    this.connectionCount = 0;
    this.lastReady = null;
    this.transcript = EMPTY_TRANSCRIPT;
    this.error = null;
    this.end = null;
    this.stopPromise = null;
    this.heldAudio = [];
    this.messageLog.clear();
    const run = ++this.run;
    this.conversationRun++;
    this.setStatus('connecting');
    return this.open(connect, run);
  }

  /**
   * Continues the conversation on a new connection, after a dropped connection or to move to another
   * interaction.
   *
   * The conversation must be in the `idle`, `live` or `ended` state. In the `idle` state, the `connect`
   * factory resumes an interaction of an earlier conversation, such as one that the application stored
   * before the page reloaded, and the transcript starts empty. The `connect` factory must return a target
   * whose session has not connected yet.
   *
   * The conversation clears the error and the end, and moves to the `resuming` state. If the conversation
   * has a connection, it ends that connection first. The conversation detaches the app state, aborts the
   * running tool calls, and cancels the playing outputs. The conversation then waits for their final
   * positions, for at most `stop_grace_ms`, or for the `cancel_grace_ms` of the sink plus 50 milliseconds
   * when that is longer. If the old session is still running, the session sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop | stop}, and the
   * conversation waits at most 5 seconds for
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended}.
   * The conversation then closes the old connection. After that, the conversation connects as `start()`
   * does.
   *
   * The transcript, the message log, the app state and the playback sink carry over to the new
   * connection. While the conversation is in the `resuming` state, it holds the user's audio, text and
   * events, within the limits of the `hold` option, and sends them when the new connection is ready.
   *
   * When the promise resolves, the conversation is in the `live` state on the new connection.
   *
   * When the promise rejects because the connection failed, the conversation is in the `ended` state, as
   * after a failed `start()`. If the server sends `interaction_ended` on the new connection before
   * `interaction_ready`, the conversation is in the `ended` state, and the end has the cause `server`.
   *
   * @param connect - The factory of the connect target of the new connection.
   * @returns The `interaction_ready` message of the new connection, after the playback sink is attached.
   * @throws {@link StateError} If the conversation is in a state other than `idle`, `live` or `ended`.
   * @throws {@link StateError} If the application calls `close()` or `stop()` before the new connection is ready.
   * @throws The error that `connect` throws, the error of the session if the connection fails before the
   * server sends `interaction_ready`, or the error of the playback sink if the sink fails to attach.
   */
  async resume(
    connect: () => ConversationConnectTarget | Promise<ConversationConnectTarget>
  ): Promise<InteractionReadyMessage> {
    if (this.status !== 'idle' && this.status !== 'live' && this.status !== 'ended') {
      throw new StateError(`Cannot resume: the conversation is ${this.status}`);
    }
    const old = this.conn;
    const run = ++this.run;
    this.error = null;
    this.end = null;
    this.stopPromise = null;
    this.setStatus('resuming');

    if (old) {
      this.stateManager.detach();
      this.abortCalls(old);
      this.ledger.cancelAll();
      await this.ledger.waitForIdle(this.cancelWaitMs());
      if (this.conn === old && !isSessionOver(old.session)) {
        await settleWithin(old.session.stop(), RESUME_DRAIN_MS);
      }
      if (this.conn === old) {
        this.detach(old);
        old.session.close();
      }
    }
    // Status may have changed while awaiting, and a newer start() or resume() may have begun.
    if ((this.status as ConversationStatus) !== 'resuming' || this.run !== run) {
      throw new StateError('The interaction was stopped while resuming');
    }
    return this.open(connect, run);
  }

  /**
   * Sends audio of the user.
   *
   * In the `live` state, the session sends the audio. In the `resuming` state, the conversation holds a
   * copy of the audio, keeps the latest `hold.audio_ms` milliseconds of held audio, and sends the held
   * audio in order when the new connection is ready. In every other state, the `connecting` state
   * included, the conversation drops the audio.
   *
   * @returns Whether the session sent the audio, or the conversation held it.
   */
  sendAudio(audio: AudioData): boolean {
    const conn = this.conn;
    if (this.status === 'live' && conn) return trySend(() => conn.session.sendAudio(audio));
    if (this.status !== 'resuming') return false;
    const now = this.now();
    this.heldAudio.push({ at: now, audio: toUint8Array(audio).slice() });
    this.trimHeldAudio(now);
    return true;
  }

  /**
   * Sends text that the user typed, as a
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#user_text | user_text}
   * message.
   *
   * The conversation trims the text, and does not send empty text. The conversation must be in the
   * `connecting`, `live` or `resuming` state. In the `connecting` and `resuming` states, the conversation
   * holds the text until the connection is ready. The conversation holds at most `hold.messages` texts
   * and events together.
   *
   * The conversation sends texts, events and tool results one at a time, in the order of the calls. For
   * each text, the conversation waits for the `live` state, awaits `before_send`, sends the app state,
   * and then sends the text. If `before_send` throws, the conversation emits the error as a `warning`
   * event, and sends the text.
   *
   * The promise never rejects. It resolves `false` if the text is empty, if the conversation is in
   * another state, if the conversation already holds `hold.messages` texts and events, or if the
   * conversation leaves the `connecting`, `live` or `resuming` states before the session sends the text.
   *
   * @returns Whether the session sent the text.
   */
  sendUserText(text: string): Promise<boolean> {
    const trimmed = text.trim();
    if (!trimmed) return Promise.resolve(false);
    return this.sendWhenReady('text', (conn) => {
      const sent = trySend(() => conn.session.sendUserText(trimmed));
      if (sent) conn.pendingTyped.push(trimmed);
      return sent;
    });
  }

  /**
   * Sends an
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#event | event}
   * message.
   *
   * The conversation sends a string as it is, and an object as JSON. If `JSON.stringify` throws for the
   * object, the conversation emits the error as a `warning` event, and does not send the event.
   * Otherwise the conversation holds and queues the event as {@link sendUserText} does with text.
   *
   * The promise never rejects. It resolves `false` if the object cannot be serialized, or for the same
   * reasons as the promise of `sendUserText()`.
   *
   * @param source - The source of the event.
   * @param content - The content of the event, as a string or as an object to serialize.
   * @param options - The `allow_interrupting_user` field of the message. The conversation omits the field
   * when the option is not set.
   * @returns Whether the session sent the event.
   */
  sendEvent(
    source: InteractionEventSource,
    content: string | object,
    options?: { allow_interrupting_user?: boolean | undefined }
  ): Promise<boolean> {
    let text: string;
    try {
      text = typeof content === 'string' ? content : JSON.stringify(content);
    } catch (error) {
      this.warn(toError(error));
      return Promise.resolve(false);
    }
    const allow = options?.allow_interrupting_user;
    return this.sendWhenReady('event', (conn) => {
      const sent = trySend(() =>
        conn.session.sendEvent(source, text, allow !== undefined ? { allow_interrupting_user: allow } : undefined)
      );
      return sent;
    });
  }

  /** Sets the app state of one part of the application. See {@link ConversationAppStateManager.set}. */
  setAppState(name: string, content: ConversationAppStateContent): void {
    this.stateManager.set(name, content);
  }

  /**
   * Stops Omnio's speech. The conversation goes on.
   *
   * The method does nothing unless the conversation is in the `live` state. The conversation cancels
   * every playing output in the playback sink: the sink drops the audio not yet played, and reports the
   * final positions. The session then sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop_agent_output | stop_agent_output}.
   * Without a playback sink, the conversation only sends the message.
   */
  stopAgentOutput(): void {
    const conn = this.conn;
    if (this.status !== 'live' || !conn) return;
    this.ledger.cancelAll();
    trySend(() => conn.session.stopAgentOutput());
  }

  /**
   * The seconds of an output that the user has heard so far, as the page's player or (with WebRTC) the server reports
   * it, or `undefined` when the output is not playing or has no report yet.
   */
  playbackPosition(output_index: number): number | undefined {
    return this.ledger.positionOf(output_index);
  }

  /**
   * Waits until no output is playing.
   *
   * The promise resolves when the playback sink has finished every playing output, when the connection
   * ends, or after `timeout_ms` milliseconds, whichever comes first. The promise never rejects. Without
   * a playback sink, the promise resolves at once.
   *
   * @param timeout_ms - The longest wait, in milliseconds.
   * @defaultValue 30000
   */
  waitForPlaybackIdle(timeout_ms: number = PLAYBACK_IDLE_CAP_MS): Promise<void> {
    return this.ledger.waitForIdle(timeout_ms);
  }

  /**
   * Ends the conversation.
   *
   * The application can call this method in any state. After a call in the `live` state, later calls
   * return the promise of the first call, until the next `start()` or `resume()`.
   *
   * In the `live` state, the conversation moves to the `stopping` state, detaches the app state, aborts
   * the running tool calls, and cancels the playing outputs. The conversation then waits for their final
   * positions, for at most `stop_grace_ms`, or for the `cancel_grace_ms` of the sink plus 50
   * milliseconds when that is longer. The session then sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop | stop}, and the
   * conversation waits for
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended}.
   * The conversation sets no limit on this wait unless the application passes `timeout_ms`: if the
   * conversation is still in the `stopping` state when that time runs out, it closes the connection as
   * `close()` does, and ends with the cause `closed`. A later call with `timeout_ms` sets another limit,
   * and returns the promise of the first call.
   *
   * In the `connecting` and `resuming` states, the method closes the connection as `close()` does. In
   * the `idle` and `ended` states, the method ends nothing.
   *
   * The promise never rejects. It resolves when the conversation moves to the `ended` state, for any
   * reason. After the server confirms the stop, the end has the cause `server` and the reason
   * `client_stop`. If the connection drops or fails first, or the application calls `close()`, the end
   * has the cause of that end. In the `idle` state, the promise resolves at once with an end with the
   * cause `closed`, and in the `ended` state with the existing end.
   *
   * @param options - The longest wait for the server to end the interaction.
   * @returns The end of the conversation.
   * @throws {TypeError} If `timeout_ms` is set and is not a non-negative number. The conversation does not stop.
   */
  stop(options: ConversationStopOptions = {}): Promise<ConversationEndInfo> {
    const timeout = options.timeout_ms;
    if (timeout !== undefined && (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout < 0)) {
      throw new TypeError('`timeout_ms` must be a non-negative number, in milliseconds');
    }
    const ended = this.beginStop();
    if (timeout !== undefined && this.status === 'stopping') {
      const timer = setTimeout(() => {
        if (this.stopPromise === ended && this.status === 'stopping') this.close();
      }, timeout);
      void ended.then(() => clearTimeout(timer));
    }
    return ended;
  }

  /** Ends the conversation as `stop()` describes, without a time limit. */
  private beginStop(): Promise<ConversationEndInfo> {
    if (this.stopPromise) return this.stopPromise;
    const conn = this.conn;
    switch (this.status) {
      case 'idle':
        return Promise.resolve(CLOSED_END);
      case 'ended':
        return Promise.resolve(this.end ?? CLOSED_END);
      case 'connecting':
      case 'resuming':
      case 'stopping':
        this.close();
        return Promise.resolve(this.end ?? CLOSED_END);
      case 'live':
        break;
    }
    const ended = new Promise<ConversationEndInfo>((resolve) => this.endWaiters.push(resolve));
    this.stopPromise = ended;
    if (conn) void this.runStop(conn);
    return ended;
  }

  /**
   * Ends the conversation after the playing outputs finish and the queued messages are sent.
   *
   * In the `live` state, the conversation waits until no output is playing, for at most `timeout_ms`
   * milliseconds. The conversation then waits until it has sent, or dropped, every queued text, event and
   * tool result, without a limit. The conversation then calls {@link stop}. In every other state, the
   * conversation calls `stop()` at once.
   *
   * @param timeout_ms - The longest wait for the playing outputs, in milliseconds.
   * @returns The promise of `stop()`.
   * @defaultValue 30000
   */
  async stopAfterPlayback(timeout_ms: number = PLAYBACK_IDLE_CAP_MS): Promise<ConversationEndInfo> {
    if (this.status === 'live') {
      await this.ledger.waitForIdle(timeout_ms);
      await this.turnChain;
    }
    return this.stop();
  }

  /**
   * Closes the connection at once, without sending `stop`.
   *
   * The method does nothing in the `idle` and `ended` states. In every other state, the conversation
   * aborts the running tool calls, detaches the app state and the playback sink, and closes the session.
   * The conversation then moves to the `ended` state with an end with the cause `closed`, emits `ended`,
   * and resolves the pending promise of `stop()`.
   */
  close(): void {
    if (this.status === 'idle' || this.status === 'ended') return;
    const conn = this.conn;
    if (conn) {
      this.detach(conn);
      conn.session.close();
    }
    this.finish(CLOSED_END);
  }

  // ---------------------------------------------------------------------------
  // Connections

  /**
   * Connects the target that `connect` returns, for the `start()` or `resume()` call with the given run.
   * When a newer `start()` or `resume()` has begun by the time `connect` settles, the method leaves the
   * conversation as it is: it closes the stale session, and rejects without failing the conversation.
   */
  private async open(
    connect: () => ConversationConnectTarget | Promise<ConversationConnectTarget>,
    run: number
  ): Promise<InteractionReadyMessage> {
    let target: ConversationConnectTarget;
    try {
      target = await connect();
    } catch (error) {
      const failure = toError(error);
      if (this.run === run) this.fail(failure);
      throw failure;
    }
    if (this.run !== run || (this.status !== 'connecting' && this.status !== 'resuming')) {
      target.session.close();
      throw new StateError('The interaction was stopped before it connected');
    }

    const conn: Connection = {
      id: ++this.connectionCount,
      session: target.session,
      target,
      ready: null,
      attaching: null,
      unlisten: () => {},
      pendingTyped: [],
      calls: new Map(),
      ended: null,
    };
    this.conn = conn;
    conn.unlisten = listenToSession(conn.session, {
      message: (message) => this.handleMessage(conn, message),
      sent: (message) => this.logMessage('out', conn, message),
      interaction_ready: (ready) => this.handleReady(conn, ready),
      interaction_ended: (ended) => this.handleEnded(conn, ended),
      agent_output_audio: (audio, message) => this.handleAudio(conn, audio, message),
      error: (error) => this.handleSessionError(conn, error),
    });
    this.publish();

    try {
      const ready = await conn.session.connect();
      await conn.attaching;
      return ready;
    } catch (error) {
      const failure = toError(error);
      if (this.conn === conn) this.fail(failure);
      throw failure;
    }
  }

  private handleReady(conn: Connection, ready: InteractionReadyMessage): void {
    if (this.conn !== conn) return;
    conn.ready = ready;
    this.lastReady = ready;
    this.lastTransport = conn.session.transport;
    this.stateManager.attach(
      { send: (name, content) => trySend(() => conn.session.sendState(name, content)) },
      { initial_state: conn.target.initial_state, resumed: conn.target.resumed }
    );
    conn.attaching = this.ledger.attach(
      { reportPosition: (i, s, done) => trySend(() => conn.session.reportPosition(i, s, done)) },
      { format: ready.output_format, sample_rate: ready.output_sample_rate },
      { server_playback: conn.session.transport === 'webrtc' }
    );
    // Awaited in open(); this keeps an early rejection from counting as unhandled.
    conn.attaching.catch(() => undefined);
    this.stateManager.flush();
    this.setStatus('live');
    this.releaseHeldAudio(conn);
    this.emit('ready', ready, { connection: conn.id });
  }

  private handleEnded(conn: Connection, ended: InteractionServerMessageOf<'interaction_ended'>): void {
    if (this.conn !== conn) return;
    this.detach(conn);
    // While resuming, the end of the old, ready connection is expected. The end of the new connection
    // before it is ready ends the conversation, as during start().
    if (this.status === 'resuming' && conn.ready) return;
    this.finish({ cause: 'server', reason: ended.reason, message: ended.message });
  }

  private handleSessionError(conn: Connection, error: Error): void {
    if (this.conn !== conn) return;
    // The session is still running: another listener of the session threw.
    if (!isSessionOver(conn.session)) {
      this.warn(error);
      return;
    }
    // Before ready, connect() rejects and open() reports it; while resuming, the old connection may fail.
    if (this.status === 'connecting' || this.status === 'resuming') return;
    this.detach(conn);
    if (error instanceof ConnectionError) {
      this.finish({ cause: 'connection_lost', reason: null, message: error.message });
    } else {
      this.fail(error, conn.ended?.reason ?? null);
    }
  }

  /**
   * Stops listening to a connection, and aborts its tool calls. If the connection is the current one,
   * the conversation also forgets it, detaches the app state and the playback ledger, clears the user's
   * live speech from the transcript, and marks the outputs of the connection that still play as cancelled.
   */
  private detach(conn: Connection): void {
    conn.unlisten();
    this.abortCalls(conn);
    if (this.conn === conn) {
      this.conn = null;
      this.stateManager.detach();
      this.ledger.detach();
      this.record({ type: 'connection_gone' }, conn);
    }
  }

  private abortCalls(conn: Connection): void {
    for (const abort of conn.calls.values()) abort.abort();
    conn.calls.clear();
  }

  /**
   * Returns the longest wait, in milliseconds, for the final playback positions after a cancel. The wait
   * is `stop_grace_ms`, or the `cancel_grace_ms` of the sink plus {@link CANCEL_GRACE_MARGIN_MS} when that
   * is longer. The conversation ignores a `cancel_grace_ms` that is not a finite non-negative number.
   */
  private cancelWaitMs(): number {
    const sinkGrace = this.ledger.sink?.cancel_grace_ms;
    if (sinkGrace === undefined || !Number.isFinite(sinkGrace) || sinkGrace < 0) return this.stopGraceMs;
    return Math.max(this.stopGraceMs, sinkGrace + CANCEL_GRACE_MARGIN_MS);
  }

  private async runStop(conn: Connection): Promise<void> {
    this.setStatus('stopping');
    this.stateManager.detach();
    this.abortCalls(conn);
    this.ledger.cancelAll();
    await this.ledger.waitForIdle(this.cancelWaitMs());
    if (this.conn !== conn) return;
    try {
      await conn.session.stop();
    } catch {
      // The session's error handler ends the conversation.
    }
  }

  /**
   * Ends the conversation without a fatal error. The code that calls this method must have detached the connection first.
   *
   * The conversation stores the end, drops the held audio, moves to the `ended` state, emits `ended`,
   * and resolves the pending promises of `stop()`. The method does nothing in the `ended` state.
   */
  private finish(end: ConversationEndInfo): void {
    if (this.status === 'ended') return;
    this.end = end;
    this.heldAudio = [];
    this.setStatus('ended');
    this.emit('ended', end);
    this.settleEnd(end);
  }

  /**
   * Ends the conversation with a fatal error.
   *
   * The conversation detaches and closes the current connection, stores the error and an end with the
   * cause `error`, drops the held audio, and moves to the `ended` state. The conversation then emits
   * `error` and `ended`, in this order, and resolves the pending promises of `stop()`. The method does
   * nothing in the `idle` and `ended` states.
   */
  private fail(error: Error, reason: ConversationEndInfo['reason'] = null): void {
    if (this.status === 'ended' || this.status === 'idle') return;
    const conn = this.conn;
    if (conn) {
      this.detach(conn);
      conn.session.close();
    }
    const end: ConversationEndInfo = { cause: 'error', reason, message: error.message };
    this.end = end;
    this.error = error;
    this.heldAudio = [];
    this.setStatus('ended');
    this.emit('error', error);
    this.emit('ended', end);
    this.settleEnd(end);
  }

  private settleEnd(end: ConversationEndInfo): void {
    for (const resolve of this.endWaiters.splice(0)) resolve(end);
  }

  // ---------------------------------------------------------------------------
  // Messages

  private handleMessage(conn: Connection, message: InteractionServerMessage): void {
    if (this.conn !== conn) return;
    this.logMessage('in', conn, message);
    const record = (action: TranscriptAction): void => this.record(action, conn);

    // The session fails after a server error without the interaction_ended event; this keeps its reason.
    if (message.type === 'interaction_ended') conn.ended = message;

    switch (message.type) {
      // Handled by their own events.
      case 'interaction_ready':
      case 'interaction_ended':
      case 'error':
      case 'agent_output_audio':
        return;

      case 'user_input': {
        if (message.typed) {
          // The input can combine the typed text with speech, so its text need not match a sent text.
          const typedAt = conn.pendingTyped.indexOf(message.text.trim());
          if (typedAt >= 0) conn.pendingTyped.splice(typedAt, 1);
          else conn.pendingTyped.length = 0;
        }
        this.lastActivityAt = this.now();
        record({ type: 'server', message });
        return;
      }
      case 'user_text_rejected':
      case 'event_rejected':
      case 'message_rejected':
        if (message.type === 'user_text_rejected') conn.pendingTyped.shift();
        record({ type: 'server', message });
        this.warn(
          new RealtimeError(
            `${message.type} (${message.reason}): ${message.message}`,
            'realtime_error',
            undefined,
            message
          )
        );
        return;
      case 'state_rejected':
        this.stateManager.handleRejected(message);
        return;

      case 'agent_output_start':
        this.lastActivityAt = this.now();
        this.ledger.start(message.output_index);
        record({ type: 'server', message });
        return;
      case 'agent_output_end':
        this.lastActivityAt = this.now();
        this.ledger.end(message.output_index);
        this.publish();
        return;
      case 'agent_output_cancel':
        record({ type: 'server', message });
        this.ledger.cancel(message.output_index);
        return;
      case 'playback_position':
        this.ledger.serverPosition(message.output_index, message.played_s, message.done);
        return;
      case 'ice_restart':
        return;
      case 'agent_output_text_end':
        record({ type: 'server', message });
        this.emit('agent_output_text_end', {
          text: message.text,
          output_index: message.output_index,
          connection: conn.id,
        });
        return;

      case 'tool_call':
        this.lastActivityAt = this.now();
        record({ type: 'server', message });
        void this.runTool(conn, message);
        return;
      case 'tool_cancel':
        conn.calls.get(message.call_id)?.abort();
        conn.calls.delete(message.call_id);
        record({ type: 'server', message });
        return;
      case 'tool_result': {
        this.lastActivityAt = this.now();
        record({ type: 'server', message });
        const { call, result } = findToolCall(this.transcript, conn.id, message.call_id);
        if (call && result) this.emit('tool_result', call, result);
        return;
      }

      case 'user_hearing':
        this.lastActivityAt = this.now();
        record({ type: 'server', message });
        return;
      case 'tool_start':
        this.lastActivityAt = this.now();
        record({ type: 'server', message });
        return;
      case 'agent_output_text':
        this.lastActivityAt = this.now();
        record({ type: 'server', message });
        return;
      default:
        record({ type: 'server', message });
    }
  }

  private handleAudio(conn: Connection, audio: Uint8Array, message: InteractionAgentOutputAudioMessage): void {
    if (this.conn !== conn) return;
    this.ledger.write(message.output_index, audio, message);
    this.emit('agent_output_audio', audio, message);
  }

  private logMessage(
    dir: 'in' | 'out',
    conn: Connection,
    message: InteractionServerMessage | InteractionClientMessage
  ): number {
    let logged: ConversationLogEntry['message'];
    if (message.type === 'agent_output_audio') {
      const { audio, ...rest } = message;
      logged = { ...rest, audio_bytes: base64Bytes(audio) };
    } else {
      logged = message;
    }
    const entry: ConversationLogEntry = Object.freeze({
      seq: ++this.seq,
      at: this.now(),
      dir,
      connection: conn.id,
      message: logged,
    });
    this.messageLog.add(entry);
    this.emit('message', entry);
    return entry.seq;
  }

  // ---------------------------------------------------------------------------
  // Sends and tools

  /**
   * Queues a message that can draw a response from Omnio.
   *
   * The method resolves `false` at once unless the conversation is in the `connecting`, `live` or
   * `resuming` state. Outside the `live` state, the conversation holds the message, and resolves `false`
   * when it already holds `holdMessages` texts and events. The queued task waits for the `live` state,
   * awaits `before_send`, sends the app state, and calls `send`. The task drops the message when a later
   * `start()` has begun another conversation by then; a `resume()` keeps it for the new connection.
   *
   * @returns Whether `send` sent the message. The promise never rejects.
   */
  private sendWhenReady(kind: 'text' | 'event', send: (conn: Connection) => boolean): Promise<boolean> {
    if (this.beforeSendDepth > 0) return Promise.resolve(this.sendFromBeforeSend(send));
    const status = this.status;
    if (status !== 'live' && status !== 'connecting' && status !== 'resuming') return Promise.resolve(false);
    const held = status !== 'live';
    if (held && this.heldTurns >= this.holdMessages) return Promise.resolve(false);
    if (held) this.heldTurns++;
    if (kind === 'text') this.queuedText++;
    this.publish();
    const conversationRun = this.conversationRun;

    return this.enqueue(async () => {
      try {
        if (!(await this.waitForLive()) || this.conversationRun !== conversationRun) return false;
        await this.beforeSend();
        const conn = this.conn;
        if (this.status !== 'live' || !conn || this.conversationRun !== conversationRun) return false;
        this.stateManager.flush();
        const sent = send(conn);
        if (sent) this.lastActivityAt = this.now();
        return sent;
      } finally {
        if (held) this.heldTurns--;
        if (kind === 'text') this.queuedText--;
        this.publish();
      }
    });
  }

  private async runTool(conn: Connection, message: InteractionServerMessageOf<'tool_call'>): Promise<void> {
    const abort = new AbortController();
    conn.calls.set(message.call_id, abort);
    // How the call ends the interaction, if it does: the last of stopAfterPlayback() and stopWhenQuiet() wins.
    let ending: ToolEnding | null = null;
    const call: ConversationToolCallContext = {
      call_id: message.call_id,
      name: message.name,
      interaction_id: conn.ready?.interaction_id ?? '',
      signal: abort.signal,
      getSnapshot: this.getSnapshot,
      stopAfterPlayback: (timeout_ms) => {
        ending = {
          after: 'playback',
          timeout_ms:
            timeout_ms !== undefined && Number.isFinite(timeout_ms) ? Math.max(0, timeout_ms) : PLAYBACK_IDLE_CAP_MS,
        };
      },
      stopWhenQuiet: (options) => {
        ending = { after: 'quiet', options: { ...options } };
      },
    };

    const outcome = await runToolCall(this.toolHandlers, call, message.arguments, (error) => this.warn(error));
    // Set by the handler, in a closure the compiler does not follow.
    const end = ending as ToolEnding | null;
    // Hang-up pattern: the queued speech plays out, the result goes out, then the interaction stops.
    if (end?.after === 'playback') await this.ledger.waitForIdle(end.timeout_ms);
    const current = () => !abort.signal.aborted && this.conn === conn;
    await this.enqueue(async () => {
      if (!current()) return false;
      await this.beforeSend();
      if (!current()) return false;
      this.stateManager.flush();
      return trySend(() => conn.session.sendToolResult(call.call_id, outcome));
    });
    if (conn.calls.get(call.call_id) === abort) conn.calls.delete(call.call_id);
    if (end?.after === 'playback' && this.conn === conn) await this.stop();
    // The result went out first: Omnio can still speak, and the interaction stops once the conversation is quiet.
    if (end?.after === 'quiet' && this.conn === conn) await this.stopWhenQuiet(conn, end.options);
  }

  /**
   * Ends the conversation at the next quiet moment of a connection. The conversation calls `stop()` when
   * the conversation is quiet, or after `timeout_ms` milliseconds (30000 by default), and only if the
   * connection is still the current one.
   */
  private async stopWhenQuiet(conn: Connection, options: ConversationStopWhenQuietOptions): Promise<void> {
    const stop = await this.waitForQuiet(options, nonNegative(options.timeout_ms, PLAYBACK_IDLE_CAP_MS));
    if (stop && this.conn === conn) await this.stop();
  }

  /**
   * Waits for a quiet moment of the conversation. The promise resolves `true` when the conversation is
   * quiet or after `timeout_ms` milliseconds, and `false` when the conversation leaves the `live` state
   * or loses its connection first.
   */
  private waitForQuiet(options: ConversationStopWhenQuietOptions, timeout_ms: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (quiet: boolean) => {
        clearTimeout(timer);
        clearTimeout(deadline);
        unsubscribe();
        resolve(quiet);
      };
      const deadline = setTimeout(() => done(true), timeout_ms);
      const check = () => {
        clearTimeout(timer);
        const wait = this.quietIn(options);
        if (wait === 0) done(true);
        else if (wait === null) done(false);
        // Busy (Infinity): the next change checks again.
        else if (Number.isFinite(wait)) timer = setTimeout(check, wait);
      };
      this.quietChecks.add(check);
      const unsubscribe = () => this.quietChecks.delete(check);
      check();
    });
  }

  private enqueue(task: () => Promise<boolean>): Promise<boolean> {
    const run = this.turnChain.then(task);
    this.turnChain = run.catch(() => false);
    return run;
  }

  private async beforeSend(): Promise<void> {
    if (!this.beforeSendHook) return;
    this.beforeSendDepth++;
    try {
      await this.beforeSendHook();
    } catch (error) {
      this.warn(toError(error));
    } finally {
      this.beforeSendDepth--;
    }
  }

  /**
   * Sends a text or an event while the `before_send` hook runs. The queue waits for the hook, so a send
   * queued behind it would never resolve if the hook awaits it. The conversation sends the message at once
   * instead, ahead of the message that the hook runs for, without running the hook again. Outside the
   * `live` state, the message is dropped.
   */
  private sendFromBeforeSend(send: (conn: Connection) => boolean): boolean {
    const conn = this.conn;
    if (this.status !== 'live' || !conn) return false;
    this.stateManager.flush();
    const sent = send(conn);
    if (sent) this.lastActivityAt = this.now();
    return sent;
  }

  /**
   * Waits until the conversation is in the `live` state with a connection. The promise resolves `true`
   * then, and `false` when the conversation moves to a state other than `connecting` or `resuming`
   * first.
   */
  private async waitForLive(): Promise<boolean> {
    for (;;) {
      if (this.status === 'live' && this.conn) return true;
      if (this.status !== 'connecting' && this.status !== 'resuming') return false;
      await new Promise<void>((resolve) => this.statusWaiters.push(resolve));
    }
  }

  private trimHeldAudio(now: number): void {
    const oldest = now - this.holdAudioMs;
    const keep = this.heldAudio.findIndex((chunk) => chunk.at >= oldest);
    this.heldAudio = keep < 0 ? [] : this.heldAudio.slice(keep);
  }

  private releaseHeldAudio(conn: Connection): void {
    this.trimHeldAudio(this.now());
    const held = this.heldAudio;
    this.heldAudio = [];
    for (const chunk of held) {
      if (!trySend(() => conn.session.sendAudio(chunk.audio))) break;
    }
  }

  // ---------------------------------------------------------------------------
  // State

  /** Emits a `warning` event for an error that does not end the conversation. */
  private warn(error: Error): void {
    this.emit('warning', error);
  }

  /**
   * Applies an action to the transcript, and publishes the snapshot if the transcript changed. Without a
   * connection, the conversation records the action on the latest connection number.
   */
  private record(action: TranscriptAction, conn: Connection | null = this.conn): void {
    const next = reduceTranscript(this.transcript, action, {
      connection: conn?.id ?? this.connectionCount,
      at: this.now(),
    });
    if (next === this.transcript) return;
    this.transcript = next;
    this.publish();
  }

  private setStatus(status: ConversationStatus): void {
    if (this.status === status) return;
    const old = this.status;
    this.status = status;
    this.publish();
    for (const resolve of this.statusWaiters.splice(0)) resolve();
    this.emit('status_change', { old_status: old, new_status: status });
  }

  private snapshot(): ConversationSnapshot {
    return Object.freeze({
      status: this.status,
      interaction_id: this.lastReady?.interaction_id ?? null,
      connection: this.connectionCount,
      ready: this.lastReady,
      hearing: this.transcript.hearing,
      transcript: this.transcript.items,
      playing: Object.freeze(this.ledger.playing),
      transport: this.lastTransport,
      error: this.error,
      end: this.end,
    });
  }

  private publish(): void {
    const busy = this.isBusy();
    if (this.wasBusy && !busy) this.idleSince = this.now();
    this.wasBusy = busy;
    // Called from the constructor's ledger and app-state callbacks only after the store exists.
    if (!this.store) return;
    const next = this.snapshot();
    if (!sameSnapshot(this.store.getSnapshot(), next)) this.store.set(next);
    for (const check of [...this.quietChecks]) check();
  }

  /**
   * Returns whether the conversation is busy, which excludes a quiet moment. The conversation is busy
   * while an output is playing, while the user's live speech is not empty, while typed text is queued or
   * not yet echoed, and while a tool call has no result.
   */
  private isBusy(): boolean {
    const hearing = this.transcript.hearing;
    return (
      this.ledger.playing.length > 0 ||
      hearing.final !== '' ||
      hearing.nonfinal !== '' ||
      (this.conn?.pendingTyped.length ?? 0) + this.queuedText > 0 ||
      countRunningTools(this.transcript) > 0
    );
  }

  /**
   * Returns the milliseconds until the conversation is quiet, if nothing else happens.
   *
   * The value is 0 when the conversation is quiet, `Infinity` while it is busy, and `null` when it is not
   * in the `live` state or has no connection. Omnio owes an answer when, on the current connection, the
   * latest user input, tool call or tool result comes after the latest output of Omnio. The conversation
   * then needs `owed_ms` of quiet (4000 by default), and otherwise `quiet_ms` (1000 by default). The
   * quiet time counts from the later of the last activity and the moment the conversation stopped being
   * busy.
   */
  private quietIn(options: ConversationStopWhenQuietOptions): number | null {
    if (this.status !== 'live' || !this.conn) return null;
    if (this.isBusy()) return Infinity;
    const connection = this.conn.id;
    const items = this.transcript.items;
    let owed = false;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;
      if (connectionOf(this.transcript, item) !== connection) continue;
      const fromUserOrTool = item.type === 'user_input' || item.type === 'tool_call' || item.type === 'tool_result';
      if (fromUserOrTool) owed = true;
      if (fromUserOrTool || item.type === 'agent_output') break;
    }
    const needed = owed
      ? nonNegative(options.owed_ms, DEFAULT_OWED_MS)
      : nonNegative(options.quiet_ms, DEFAULT_QUIET_MS);
    const since = Math.max(this.lastActivityAt, this.idleSince);
    return Math.max(0, needed - (this.now() - since));
  }
}

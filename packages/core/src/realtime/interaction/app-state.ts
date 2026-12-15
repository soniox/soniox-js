import { SonioxError } from '../../errors.js';
import type {
  ConversationAppStateContent,
  ConversationAppStateErrorReason,
  ConversationAppStateManager,
  ConversationAppStateOptions,
  ConversationAppStateRow,
  ConversationAppStateView,
} from '../../types/interaction-helpers.js';
import type { InteractionAppState, InteractionStateRejectedMessage } from '../../types/interactions.js';

const DEFAULT_DEBOUNCE_MS = 300;
const DEFAULT_MAX_WAIT_MS = 1000;
const DEFAULT_RETRY_MS = 1000;

const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_CONTENT_BYTES = 4000;

/**
 * The marker for a name whose content in the interaction is not known. The manager uses it after the server has
 * rejected a message for the name, and for a cleared name after the manager attaches to a resumed interaction.
 */
const UNKNOWN = Symbol('unknown');

/**
 * The connection to which an attached app-state manager sends `state` messages.
 *
 * `send()` returns whether the connection has taken the message. `send()` should not throw. The manager treats a
 * throw as a failed send.
 *
 * @internal
 */
export type InteractionAppStatePort = {
  send(name: string, content: string | null): boolean;
};

/**
 * An error that reports app-state content that the manager did not send, or that the server rejected.
 *
 * If the application sets an invalid name or content, the manager does not keep the content, and reports an error
 * with the code `invalid_app_state`. If the server rejects the content with {@link https://docs.soniox.com/api-reference/interactions/websocket-api#state_rejected | state_rejected} for a reason
 * other than `rate_limited`, the manager reports an error with the code `app_state_rejected`. The conversation
 * reports the error as a `warning` event, and continues.
 */
export class ConversationAppStateError extends SonioxError {
  /** The app-state name. */
  readonly stateName: string;
  /** The problem with the name or the content, or the `reason` of the `state_rejected` message. */
  readonly reason: ConversationAppStateErrorReason;
  /** The `state_rejected` message, if the server rejected the content, and `null` otherwise. */
  readonly raw: InteractionStateRejectedMessage | null;

  constructor(
    message: string,
    stateName: string,
    reason: ConversationAppStateErrorReason,
    raw: InteractionStateRejectedMessage | null = null
  ) {
    super(message, raw ? 'app_state_rejected' : 'invalid_app_state');
    this.name = 'ConversationAppStateError';
    this.stateName = stateName;
    this.reason = reason;
    this.raw = raw;
  }
}

/** The length of a string in UTF-8, in bytes, counted without a `TextEncoder`. An unpaired surrogate counts as 3 bytes. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

function nonNegative(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * The app-state manager of a conversation.
 *
 * The class implements the public {@link ConversationAppStateManager}, and adds the members that the conversation
 * calls: `attach()`, `detach()` and `handleRejected()`.
 *
 * @internal
 */
export class AppStateManager implements ConversationAppStateManager {
  private readonly debounceMs: number;
  private readonly maxWaitMs: number;
  private readonly retryMs: number;
  private readonly onError: ((error: Error) => void) | undefined;
  private readonly now: () => number;

  /** The state of the application, by name. A cleared name holds `null`. */
  private readonly state = new Map<string, string | null>();
  /**
   * The content that the attached interaction holds for each name. A name that the interaction has never held is
   * missing, and a name whose content is not known holds `UNKNOWN`.
   */
  private sent = new Map<string, string | null | typeof UNKNOWN>();
  /** The content of the last `state` message sent for each name. A `state_rejected` message refers to this content. */
  private lastSent = new Map<string, string | null>();
  /**
   * The content that the server rejected for a reason other than `rate_limited`, with the reason, by name. The
   * manager does not send this content again.
   */
  private readonly rejected = new Map<string, { content: string | null; reason: string }>();
  /**
   * The timer of each name whose next send waits: after a send or a change within the last `debounce_ms`, or after
   * a rejection with the reason `rate_limited`.
   */
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** The time of the oldest change of each name that still waits to be sent, for `max_wait_ms`. */
  private readonly waitingSince = new Map<string, number>();
  /**
   * The messages of the problems that the manager has reported since the last `attach()`. The manager reports each
   * problem exactly once in that time.
   */
  private readonly problems = new Set<string>();

  private port: InteractionAppStatePort | null = null;
  private view: ConversationAppStateView = Object.freeze({ rows: Object.freeze([]), live: false });
  private readonly listeners = new Set<() => void>();

  constructor(options?: ConversationAppStateOptions) {
    this.debounceMs = nonNegative(options?.debounce_ms, DEFAULT_DEBOUNCE_MS);
    this.maxWaitMs = nonNegative(options?.max_wait_ms, DEFAULT_MAX_WAIT_MS);
    this.retryMs = nonNegative(options?.retry_ms, DEFAULT_RETRY_MS);
    this.onError = options?.on_error;
    this.now = options?.now ?? Date.now;
  }

  /**
   * Registers a listener for changes of the view, and returns the function that removes the listener. The manager
   * calls the listeners synchronously after each change.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Returns the current view. The manager replaces the view with a new frozen object after every change. */
  readonly getSnapshot = (): ConversationAppStateView => this.view;

  /**
   * Sets the state of one part of the application.
   *
   * The manager serializes an object or an array as JSON, and then checks the name and the content. If the name or
   * the content is invalid, the manager does not keep the content, and reports a {@link ConversationAppStateError}
   * to `on_error`. The manager reports each distinct problem exactly once until the next `attach()`. If the content
   * equals the current content of the name, the manager does nothing more.
   *
   * Otherwise the manager keeps the content and updates the view. While no connection is attached, the manager
   * sends nothing. While a connection is attached, the manager sends the name immediately if the name has no pending
   * timer, and then waits `debounce_ms` before it sends the name again. A change during the wait restarts the wait,
   * but the manager sends the name at most `max_wait_ms` after the oldest change that waits.
   *
   * @param name - The name: 1 to 64 letters, digits, `_`, `.` or `-`.
   * @param content - Text of at most 4,000 bytes of UTF-8 that is not blank, or an object or array to send as JSON.
   *   `null` clears the name, and `undefined` leaves the name unchanged.
   */
  set(name: string, content: ConversationAppStateContent): void {
    if (content === undefined) return;
    const text = this.serialize(name, content);
    if (text === undefined || !this.store(name, text) || !this.port) return;

    if (!this.timers.has(name)) {
      // A name that has held still is sent now, and starts a quiet spell.
      if (this.sendName(name)) this.schedule(name, this.debounceMs);
      return;
    }
    // A name that is changing is sent once it holds still, or when its oldest waiting change reaches max_wait_ms.
    const now = this.now();
    const since = this.waitingSince.get(name) ?? now;
    this.waitingSince.set(name, since);
    this.schedule(name, Math.min(this.debounceMs, since + this.maxWaitMs - now));
  }

  /**
   * Returns the content of one name. The content is `null` for a cleared name, and `undefined` for a name that the
   * application has never set.
   */
  get(name: string): string | null | undefined {
    return this.state.get(name);
  }

  /**
   * Returns the state for the `initial_state` of a new interaction.
   *
   * Without `resume`, the result holds the names that have content. With `resume` set to `true`, the result also
   * holds the cleared names, as `null`, so that the new interaction clears the names that the earlier interaction
   * held.
   *
   * @param options.resume - If `true`, the result is for an interaction that resumes another one.
   */
  toInitialState(options: { resume?: boolean } = {}): InteractionAppState {
    if (options.resume) return Object.fromEntries(this.state);
    const result: InteractionAppState = {};
    for (const [name, content] of this.state) {
      if (content !== null) result[name] = content;
    }
    return result;
  }

  /**
   * Sends every name whose content the attached interaction does not have, immediately.
   *
   * The method cancels the pending timers, and then sends each such name. The method sends nothing while no
   * connection is attached, and does not send content that the server has rejected.
   */
  flush(): void {
    this.cancelTimers();
    for (const name of this.state.keys()) this.sendName(name);
  }

  /**
   * Starts sending to a connection that is ready.
   *
   * The manager cancels the pending timers, and treats the names in `initial_state` as sent. For a resumed
   * interaction, the manager marks each cleared name that is not in `initial_state` as not known, so that the next
   * send clears the name, which the earlier interaction may still hold. The manager forgets the rejected content and
   * the reported problems, and updates the view. The method sends nothing: the conversation must call `flush()`
   * next.
   *
   * @param port - The connection.
   * @param connection - The `initial_state` of the interaction, and whether the interaction resumes another one.
   * @internal
   */
  attach(
    port: InteractionAppStatePort,
    connection?: { initial_state?: InteractionAppState | null | undefined; resumed?: boolean | undefined }
  ): void {
    this.cancelTimers();
    const initial = Object.entries(connection?.initial_state ?? {});
    this.sent = new Map(initial);
    this.lastSent = new Map(initial);
    if (connection?.resumed) {
      for (const [name, content] of this.state) {
        if (content === null && !this.sent.has(name)) this.sent.set(name, UNKNOWN);
      }
    }
    this.rejected.clear();
    this.problems.clear();
    this.port = port;
    this.publish();
  }

  /**
   * Stops sending, at the end of a connection.
   *
   * The manager cancels the pending timers and updates the view. The manager keeps the state, and sends the changes
   * after the next `attach()` and `flush()`.
   *
   * @internal
   */
  detach(): void {
    this.cancelTimers();
    this.port = null;
    this.publish();
  }

  /**
   * Handles a `state_rejected` message.
   *
   * The manager marks the content of the name in the interaction as not known. For the reason `rate_limited`, the
   * manager sends the name again after `retry_ms`. For any other reason, the manager does not send the rejected
   * content again, and reports a {@link ConversationAppStateError} to `on_error`; the manager sends a later content
   * of the name as usual. Last, the manager updates the view.
   *
   * @internal
   */
  handleRejected(message: InteractionStateRejectedMessage): void {
    // Which content the interaction holds now is not known, so the name is sent again.
    this.sent.set(message.name, UNKNOWN);
    if (message.reason === 'rate_limited') {
      this.schedule(message.name, this.retryMs);
    } else {
      this.rejected.set(message.name, { content: this.lastSent.get(message.name) ?? null, reason: message.reason });
      this.onError?.(
        new ConversationAppStateError(
          `state_rejected (${message.reason}) for "${message.name}": ${message.message}`,
          message.name,
          message.reason,
          message
        )
      );
    }
    this.publish();
  }

  // ---------------------------------------------------------------------------

  private serialize(name: string, content: Exclude<ConversationAppStateContent, undefined>): string | null | undefined {
    if (content === null || typeof content === 'string') return content;
    try {
      const json = JSON.stringify(content) as string | undefined;
      if (json !== undefined) return json;
    } catch {
      // Reported below
    }
    this.problem(
      new ConversationAppStateError(`App state "${name}" cannot be serialized as JSON.`, name, 'not_serializable')
    );
    return undefined;
  }

  /**
   * Validates a content, and keeps the content if it is valid and differs from the current content of the name.
   * Returns `true` if the content of the name changed.
   */
  private store(name: string, content: string | null): boolean {
    const problem = !NAME_PATTERN.test(name)
      ? new ConversationAppStateError(
          `Invalid app state name "${name}": use 1 to 64 letters, digits, "_", "." or "-".`,
          name,
          'invalid_name'
        )
      : content !== null && !content.trim()
        ? new ConversationAppStateError(`App state "${name}" is blank. Set null to clear the name.`, name, 'blank')
        : content !== null && utf8Length(content) > MAX_CONTENT_BYTES
          ? new ConversationAppStateError(
              `App state "${name}" is over ${MAX_CONTENT_BYTES} bytes of UTF-8, and is not sent.`,
              name,
              'too_long'
            )
          : null;
    if (problem) {
      this.problem(problem);
      return false;
    }
    if (this.state.has(name) && this.state.get(name) === content) return false;
    this.state.set(name, content);
    this.publish();
    return true;
  }

  /**
   * Reports a problem to `on_error`, at most once per problem until the next `attach()`. The application can change
   * a state many times a second, and would otherwise receive the same report each time.
   */
  private problem(error: ConversationAppStateError): void {
    if (this.problems.has(error.message)) return;
    this.problems.add(error.message);
    this.onError?.(error);
  }

  /**
   * Sends the name after `ms` milliseconds, unless `flush()` or `detach()` cancels the timer first. Each call
   * restarts the wait. After a successful send, the timer starts a new wait of `debounce_ms`. The method does
   * nothing while no connection is attached.
   */
  private schedule(name: string, ms: number): void {
    if (!this.port) return;
    clearTimeout(this.timers.get(name));
    this.timers.set(
      name,
      setTimeout(
        () => {
          this.timers.delete(name);
          this.waitingSince.delete(name);
          // A send starts a quiet spell, so a name that keeps changing goes out about once every max_wait_ms.
          if (this.sendName(name)) this.schedule(name, this.debounceMs);
        },
        Math.max(ms, 0)
      )
    );
  }

  private cancelTimers(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.waitingSince.clear();
  }

  private status(name: string, content: string | null): ConversationAppStateRow['status'] {
    if (this.rejected.has(name) && this.rejected.get(name)?.content === content) return 'rejected';
    const sent = this.sent.has(name) ? this.sent.get(name) : null;
    return sent === content ? 'sent' : 'unsent';
  }

  /**
   * Sends one name if the attached interaction does not have its content, and the server has not rejected the
   * content. Returns `true` if the connection has taken the message.
   */
  private sendName(name: string): boolean {
    const port = this.port;
    if (!port || !this.state.has(name)) return false;
    const content = this.state.get(name) as string | null;
    if (this.status(name, content) !== 'unsent') return false;
    let sent: boolean;
    try {
      sent = port.send(name, content);
    } catch {
      sent = false;
    }
    if (!sent) return false;
    this.sent.set(name, content);
    this.lastSent.set(name, content);
    this.publish();
    return true;
  }

  private publish(): void {
    const live = this.port !== null;
    const rows = [...this.state].map(([name, content]): ConversationAppStateRow => {
      const status = this.status(name, content);
      const reason = status === 'rejected' ? this.rejected.get(name)?.reason : undefined;
      return Object.freeze(reason !== undefined ? { name, content, status, reason } : { name, content, status });
    });
    this.view = Object.freeze({ rows: Object.freeze(rows), live });
    for (const listener of [...this.listeners]) listener();
  }
}

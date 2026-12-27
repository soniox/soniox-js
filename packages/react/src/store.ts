/**
 * RecordingStore — external mutable store consumed by `useSyncExternalStore`
 *
 * It listens to events from a `Recording` instance, accumulates transcript
 * data, and notifies React when the snapshot changes.
 */

import { RealtimeUtteranceBuffer } from '@soniox/client';
import type {
  Recording,
  RecordingState,
  RealtimeResult,
  RealtimeSegment,
  RealtimeToken,
  RealtimeUtterance,
  ReconnectingEvent,
  StateChangeReason,
} from '@soniox/client';

/**
 * A group of tokens split by a grouping key (translation status, language, speaker, etc.).
 *
 * Populated on `RecordingSnapshot.groups` when a `groupBy` strategy or
 * `translation` config is provided to `useRecording`.
 *
 * Text fields accumulate for the lifetime of the recording.
 * `partialTokens` contains only the current non-final tokens for this group
 * (replaced on every result — always small).
 */
export interface TokenGroup {
  /** Full text: `finalText + partialText`. */
  readonly text: string;
  /** Accumulated finalized text in this group. */
  readonly finalText: string;
  /** Text from current non-final tokens in this group. */
  readonly partialText: string;
  /** Current non-final tokens in this group (from the latest result only). */
  readonly partialTokens: readonly RealtimeToken[];
}

/** Function that maps a token to a group key string. */
export type GroupByFn = (token: RealtimeToken) => string;

/**
 * Immutable snapshot of the recording state exposed to React.
 */
export interface RecordingSnapshot {
  /** Current recording lifecycle state. */
  readonly state: RecordingState;
  /** `true` when state is not idle/stopped/canceled/error. */
  readonly isActive: boolean;
  /** `true` when `state === 'recording'`. */
  readonly isRecording: boolean;
  /** Full transcript: `finalText + partialText`. */
  readonly text: string;
  /** Accumulated finalized text. */
  readonly finalText: string;
  /** Text from current non-final tokens. */
  readonly partialText: string;
  /** Accumulated final segments. */
  readonly segments: readonly RealtimeSegment[];
  /** Accumulated utterances (one per endpoint). */
  readonly utterances: readonly RealtimeUtterance[];
  /** Tokens from the latest result message. */
  readonly tokens: readonly RealtimeToken[];
  /** Non-final tokens from the latest result. */
  readonly partialTokens: readonly RealtimeToken[];
  /**
   * All finalized tokens in chronological order.
   *
   * Useful for rendering per-token metadata (language, speaker, etc.)
   * in the order tokens were spoken. Pair with `partialTokens` for the
   * complete ordered stream.
   */
  readonly finalTokens: readonly RealtimeToken[];
  /**
   * Tokens grouped by the active `groupBy` strategy.
   *
   * Auto-populated when `translation` config is provided:
   * - `one_way` → keys: `"original"`, `"translation"`
   * - `two_way` → keys: language codes (e.g. `"en"`, `"es"`)
   *
   * Empty `{}` when no grouping is active.
   */
  readonly groups: Readonly<Record<string, TokenGroup>>;
  /** Latest raw result from the server. */
  readonly result: RealtimeResult | null;
  /** Latest error, if any. */
  readonly error: Error | null;
  /** `true` when `state === 'paused'`. */
  readonly isPaused: boolean;
  /** `true` when the audio source is muted externally (e.g. OS-level or hardware mute). */
  readonly isSourceMuted: boolean;
  /** `true` when `state === 'reconnecting'`. */
  readonly isReconnecting: boolean;
  /** Current reconnection attempt number (0 when not reconnecting). */
  readonly reconnectAttempt: number;
}

interface MutableGroupState {
  finalText: string;
  partial: RealtimeToken[];
}

const TERMINAL_STATES: ReadonlySet<RecordingState> = new Set(['idle', 'stopped', 'canceled', 'error']);

const EMPTY_TOKENS = Object.freeze([]) as readonly RealtimeToken[];
const EMPTY_GROUPS: Readonly<Record<string, TokenGroup>> = Object.freeze({});

const IDLE_SNAPSHOT: RecordingSnapshot = Object.freeze({
  state: 'idle' as const,
  isActive: false,
  isRecording: false,
  text: '',
  finalText: '',
  partialText: '',
  segments: Object.freeze([]),
  utterances: Object.freeze([]),
  tokens: EMPTY_TOKENS,
  partialTokens: EMPTY_TOKENS,
  finalTokens: EMPTY_TOKENS,
  groups: EMPTY_GROUPS,
  result: null,
  error: null,
  isPaused: false,
  isSourceMuted: false,
  isReconnecting: false,
  reconnectAttempt: 0,
});

type Listener = () => void;

export class RecordingStore {
  private listeners = new Set<Listener>();
  private snapshot: RecordingSnapshot = IDLE_SNAPSHOT;

  // Mutable working state — frozen into snapshot on notify().
  private _state: RecordingState = 'idle';
  private _finalText = '';
  private _flushedText = '';
  private _windowFinalText = '';
  private _partialText = '';
  private _segments: RealtimeSegment[] = [];
  private _utterances: RealtimeUtterance[] = [];
  private _tokens: RealtimeToken[] = [];
  private _result: RealtimeResult | null = null;
  private _error: Error | null = null;
  private _isSourceMuted = false;
  private _reconnectAttempt = 0;

  // Partial token tracking (always small — replaced each result).
  private _partialTokens: RealtimeToken[] = [];

  // All finalized tokens in chronological order.
  private _finalTokens: RealtimeToken[] = [];

  // Token grouping — groups accumulate finalText as a string (O(text length)),
  // and only keep current partial tokens (small, replaced each result).
  private _groupByFn: GroupByFn | null = null;
  private _groupsByKey = new Map<string, MutableGroupState>();

  // Track previous result tokens to detect when the server flushes finalized
  // tokens from the result window (happens even without endpoint detection).
  private _prevResultTokens: RealtimeToken[] = [];

  // Utterance accumulation
  private utteranceBuffer = new RealtimeUtteranceBuffer();
  private _currentUtteranceSegmentCount = 0;

  // Current recording + bound handlers for cleanup
  private recording: Recording | null = null;
  private boundHandlers: BoundHandlers | null = null;

  // Callback dispatch — set externally by the hook to avoid stale closures.
  onResult: ((result: RealtimeResult) => void) | null = null;
  onEndpoint: (() => void) | null = null;
  onToken: ((token: RealtimeToken) => void) | null = null;
  onFinalized: (() => void) | null = null;
  onError: ((error: Error) => void) | null = null;
  onStateChange:
    ((update: { old_state: RecordingState; new_state: RecordingState; reason?: StateChangeReason }) => void) | null =
    null;
  onFinished: (() => void) | null = null;
  onConnected: (() => void) | null = null;
  onSourceMuted: (() => void) | null = null;
  onSourceUnmuted: (() => void) | null = null;
  onReconnecting: ((event: ReconnectingEvent) => void) | null = null;
  onReconnected: ((event: { attempt: number; resumed: boolean }) => void) | null = null;

  // ---------------------------------------------------------------------------
  // useSyncExternalStore contract
  // ---------------------------------------------------------------------------

  /** Subscribe to snapshot changes. */
  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Return the current snapshot. */
  getSnapshot = (): RecordingSnapshot => {
    return this.snapshot;
  };

  /** SSR-safe snapshot — always returns idle state. */
  getServerSnapshot = (): RecordingSnapshot => {
    return IDLE_SNAPSHOT;
  };

  // ---------------------------------------------------------------------------
  // Attach / Detach
  // ---------------------------------------------------------------------------

  /**
   * Wire event listeners onto a Recording instance.
   * Detaches from any previously attached recording first.
   */
  attach(recording: Recording): void {
    this.detach();
    this.recording = recording;
    this._isSourceMuted = false;
    this._prevResultTokens = [];

    const handlers: BoundHandlers = {
      result: (result: RealtimeResult) => {
        // Accumulate text from finalized tokens the server flushed out of
        // the result window.  Stored in _flushedText (not _finalText) so
        // the endpoint handler can clear it — the utterance already covers
        // the same span.
        const prev = this._prevResultTokens;
        const curr = result.tokens;
        if (prev.length > 0) {
          if (curr.length === 0) {
            for (const t of prev) {
              if (t.is_final) this._flushedText += t.text;
            }
          } else if (curr[0] !== undefined) {
            const windowStart = curr[0].start_ms;
            if (windowStart != null) {
              for (const t of prev) {
                if (t.is_final && t.start_ms != null && t.start_ms < windowStart) {
                  this._flushedText += t.text;
                }
              }
            }
          }
        }
        this._prevResultTokens = curr;

        this._tokens = result.tokens;
        this._result = result;

        // Separate final and partial tokens from this result.
        let windowFinalText = '';
        let partialText = '';
        const newPartials: RealtimeToken[] = [];
        for (const token of result.tokens) {
          if (token.is_final) {
            windowFinalText += token.text;
            this._finalTokens.push(token);
          } else {
            partialText += token.text;
            newPartials.push(token);
          }
        }
        this._windowFinalText = windowFinalText;
        this._partialText = partialText;
        this._partialTokens = newPartials;

        // Route tokens to groups if a groupBy function is active.
        if (this._groupByFn !== null) {
          // Clear partial tokens for all existing groups.
          for (const group of this._groupsByKey.values()) {
            group.partial = [];
          }
          for (const token of result.tokens) {
            const key = this._groupByFn(token);
            let group = this._groupsByKey.get(key);
            if (group === undefined) {
              group = { finalText: '', partial: [] };
              this._groupsByKey.set(key, group);
            }
            if (token.is_final) {
              // Accumulate text only — no token objects stored for finals.
              group.finalText += token.text;
            } else {
              group.partial.push(token);
            }
          }
        }

        // Feed the utterance buffer for segment/utterance accumulation.
        const stableSegments = this.utteranceBuffer.addResult(result);
        if (stableSegments.length > 0) {
          this._segments = [...this._segments, ...stableSegments];
          this._currentUtteranceSegmentCount += stableSegments.length;
        }

        this.notify();
        this.onResult?.(result);
      },

      endpoint: () => {
        this._prevResultTokens = [];
        this._flushedText = '';
        this._windowFinalText = '';
        const utterance = this.utteranceBuffer.markEndpoint();
        if (utterance !== undefined) {
          this._utterances = [...this._utterances, utterance];
          this._finalText += utterance.text;
          // Append trailing segments from this utterance that weren't already
          // flushed as stable during result events.  The per-utterance counter
          // tracks how many of this utterance's segments are already in _segments.
          const trailingSegments = utterance.segments.slice(this._currentUtteranceSegmentCount);
          if (trailingSegments.length > 0) {
            this._segments = [...this._segments, ...trailingSegments];
          }
        }
        this._currentUtteranceSegmentCount = 0;
        this._partialText = '';
        this._partialTokens = [];

        // Move any remaining partial tokens' text to finalText in groups
        // (defensive: the server normally finalizes before endpoint).
        for (const group of this._groupsByKey.values()) {
          if (group.partial.length > 0) {
            group.finalText += group.partial.map((t) => t.text).join('');
            group.partial = [];
          }
        }

        this.notify();
        this.onEndpoint?.();
      },

      finished: () => {
        // Flush remaining window text into final.
        this._finalText += this._flushedText + this._windowFinalText;
        if (this._partialText.trim()) {
          this._finalText += this._partialText;
        }
        this._flushedText = '';
        this._windowFinalText = '';
        this._partialText = '';
        this._partialTokens = [];
        this._prevResultTokens = [];

        // Move remaining partial tokens' text to finalText in groups.
        for (const group of this._groupsByKey.values()) {
          if (group.partial.length > 0) {
            group.finalText += group.partial.map((t) => t.text).join('');
            group.partial = [];
          }
        }

        this.notify();
        this.onFinished?.();
      },

      error: (error: Error) => {
        this._error = error;
        this.notify();
        this.onError?.(error);
      },

      state_change: (update: { old_state: RecordingState; new_state: RecordingState; reason?: StateChangeReason }) => {
        this._state = update.new_state;
        this.notify();
        this.onStateChange?.(update);
      },

      connected: () => {
        this.onConnected?.();
      },

      reconnecting: (event: ReconnectingEvent) => {
        this._reconnectAttempt = event.attempt;
        this.notify();
        this.onReconnecting?.(event);
      },

      reconnected: (event: { attempt: number; resumed: boolean }) => {
        this._reconnectAttempt = 0;
        this.notify();
        this.onReconnected?.(event);
      },

      session_restart: (event: { reset_transcript: boolean }) => {
        // The old session can no longer send an endpoint to commit these final words.
        if (!event.reset_transcript) {
          this._finalText += this._flushedText + this._windowFinalText;
        }

        // Always reset session-local window tracking and partial state so
        // the snapshot never exposes stale data from the dead session.
        this._prevResultTokens = [];
        this._flushedText = '';
        this._windowFinalText = '';
        this._partialText = '';
        this._partialTokens = [];
        this._tokens = [];
        this._result = null;
        this._currentUtteranceSegmentCount = 0;
        this.utteranceBuffer = new RealtimeUtteranceBuffer();

        // Clear partial tokens inside every group.
        for (const group of this._groupsByKey.values()) {
          group.partial = [];
        }

        if (event.reset_transcript) {
          this._finalText = '';
          this._segments = [];
          this._utterances = [];
          this._finalTokens = [];
          this._groupsByKey.clear();
        }

        this.notify();
      },

      source_muted: () => {
        this._isSourceMuted = true;
        this.notify();
        this.onSourceMuted?.();
      },

      source_unmuted: () => {
        this._isSourceMuted = false;
        this.notify();
        this.onSourceUnmuted?.();
      },

      token: (token: RealtimeToken) => {
        this.onToken?.(token);
      },

      finalized: () => {
        this.onFinalized?.();
      },
    };

    recording.on('result', handlers.result);
    recording.on('endpoint', handlers.endpoint);
    recording.on('finished', handlers.finished);
    recording.on('error', handlers.error);
    recording.on('state_change', handlers.state_change);
    recording.on('connected', handlers.connected);
    recording.on('reconnecting', handlers.reconnecting);
    recording.on('reconnected', handlers.reconnected);
    recording.on('session_restart', handlers.session_restart);
    recording.on('source_muted', handlers.source_muted);
    recording.on('source_unmuted', handlers.source_unmuted);
    recording.on('token', handlers.token);
    recording.on('finalized', handlers.finalized);

    this.boundHandlers = handlers;
  }

  /** Remove all event listeners from the current recording. */
  detach(): void {
    if (this.recording !== null && this.boundHandlers !== null) {
      const r = this.recording;
      const h = this.boundHandlers;
      r.off('result', h.result);
      r.off('endpoint', h.endpoint);
      r.off('finished', h.finished);
      r.off('error', h.error);
      r.off('state_change', h.state_change);
      r.off('connected', h.connected);
      r.off('reconnecting', h.reconnecting);
      r.off('reconnected', h.reconnected);
      r.off('session_restart', h.session_restart);
      r.off('source_muted', h.source_muted);
      r.off('source_unmuted', h.source_unmuted);
      r.off('token', h.token);
      r.off('finalized', h.finalized);
    }
    this.recording = null;
    this.boundHandlers = null;
  }

  // ---------------------------------------------------------------------------
  // Grouping
  // ---------------------------------------------------------------------------

  /**
   * Configure the token grouping strategy.
   * Called from the hook before attaching a new recording.
   */
  setGroupBy(groupByFn: GroupByFn | null): void {
    this._groupByFn = groupByFn;
    this._groupsByKey.clear();
  }

  // ---------------------------------------------------------------------------
  // Reset / Clear
  // ---------------------------------------------------------------------------

  /** Reset all state to defaults (called before a new recording starts). */
  reset(): void {
    this._state = 'idle';
    this._finalText = '';
    this._flushedText = '';
    this._windowFinalText = '';
    this._partialText = '';
    this._segments = [];
    this._utterances = [];
    this._tokens = [];
    this._partialTokens = [];
    this._finalTokens = [];
    this._prevResultTokens = [];
    this._groupsByKey.clear();
    this._result = null;
    this._error = null;
    this._isSourceMuted = false;
    this._reconnectAttempt = 0;
    this._currentUtteranceSegmentCount = 0;
    this.utteranceBuffer = new RealtimeUtteranceBuffer();
    this.notify();
  }

  /** Clear transcript fields only, keeping state and error. */
  clearTranscript(): void {
    this._finalText = '';
    this._flushedText = '';
    this._windowFinalText = '';
    this._partialText = '';
    this._segments = [];
    this._utterances = [];
    this._tokens = [];
    this._partialTokens = [];
    this._finalTokens = [];
    this._prevResultTokens = [];
    this._groupsByKey.clear();
    this._result = null;
    this._currentUtteranceSegmentCount = 0;
    this.utteranceBuffer = new RealtimeUtteranceBuffer();
    this.notify();
  }

  // ---------------------------------------------------------------------------
  // Internal
  // ---------------------------------------------------------------------------

  private notify(): void {
    const isActive = !TERMINAL_STATES.has(this._state);

    // Build frozen groups from mutable group buckets.
    let groups: Readonly<Record<string, TokenGroup>>;
    if (this._groupsByKey.size === 0) {
      groups = EMPTY_GROUPS;
    } else {
      const built: Record<string, TokenGroup> = {};
      for (const [key, { finalText, partial }] of this._groupsByKey) {
        const partialText = partial.map((t) => t.text).join('');
        built[key] = Object.freeze({
          text: finalText + partialText,
          finalText,
          partialText,
          partialTokens: Object.freeze([...partial]),
        });
      }
      groups = Object.freeze(built);
    }

    const next: RecordingSnapshot = Object.freeze({
      state: this._state,
      isActive,
      isRecording: this._state === 'recording',
      text: this._finalText + this._flushedText + this._windowFinalText + this._partialText,
      finalText: this._finalText + this._flushedText + this._windowFinalText,
      partialText: this._partialText,
      segments: Object.freeze([...this._segments]),
      utterances: Object.freeze([...this._utterances]),
      tokens: Object.freeze([...this._tokens]),
      partialTokens: Object.freeze([...this._partialTokens]),
      finalTokens: Object.freeze([...this._finalTokens]),
      groups,
      result: this._result,
      error: this._error,
      isPaused: this._state === 'paused',
      isSourceMuted: this._isSourceMuted,
      isReconnecting: this._state === 'reconnecting',
      reconnectAttempt: this._reconnectAttempt,
    });

    this.snapshot = next;

    for (const listener of this.listeners) {
      listener();
    }
  }
}

interface BoundHandlers {
  result: (result: RealtimeResult) => void;
  endpoint: () => void;
  finished: () => void;
  error: (error: Error) => void;
  state_change: (update: { old_state: RecordingState; new_state: RecordingState; reason?: StateChangeReason }) => void;
  connected: () => void;
  reconnecting: (event: ReconnectingEvent) => void;
  reconnected: (event: { attempt: number; resumed: boolean }) => void;
  session_restart: (event: { reset_transcript: boolean }) => void;
  source_muted: () => void;
  source_unmuted: () => void;
  token: (token: RealtimeToken) => void;
  finalized: () => void;
}

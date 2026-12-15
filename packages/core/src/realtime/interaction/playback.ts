import type {
  AgentAudioFormat,
  AgentAudioReporter,
  AgentAudioSink,
  ConversationPlaybackChoice,
  PacedAudioSinkOptions,
  ReportedAudioSinkOptions,
} from '../../types/interaction-helpers.js';
import type { InteractionAgentOutputAudioMessage, InteractionOutputAudioFormat } from '../../types/interactions.js';

const DEFAULT_IDLE_TIMEOUT_MS = 30000;
const DEFAULT_REPORT_INTERVAL_MS = 250;
const DEFAULT_CANCEL_GRACE_MS = 250;

/** The bytes per sample of each raw output format. An encoded format has no fixed byte rate, and no entry. */
const BYTES_PER_SAMPLE: Partial<Record<InteractionOutputAudioFormat, number>> = {
  pcm_s16le: 2,
  pcm_f32le: 4,
  mulaw: 1,
  alaw: 1,
};

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function seconds(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * The channel through which a playback ledger sends `position` messages. The `reportPosition` method must
 * return whether the session sent the message, and must not throw.
 *
 * @internal
 */
export type PlaybackPort = {
  reportPosition(output_index: number, played_s: number, done: boolean): boolean;
};

/**
 * The options of a {@link PlaybackLedger}.
 *
 * @internal
 */
export type PlaybackLedgerOptions = {
  /**
   * The sink that plays Omnio's audio. Without a sink, the ledger sends no `position` messages, and Omnio
   * assumes that the user heard none of its speech.
   */
  sink?: AgentAudioSink | undefined;
  /**
   * The callback that the ledger calls when an output finishes. With a sink, the ledger calls it after it
   * sends the final position of a playing output. Without a sink, the ledger calls it when the server
   * ends or cancels an output.
   */
  on_finished?: ((output_index: number, how: 'played' | 'cancelled') => void) | undefined;
};

/**
 * The playback bookkeeping of one conversation. The ledger routes Omnio's outputs to the sink, and turns
 * the reports of the sink into `position` messages.
 *
 * - The ledger drops the audio of an output that is not playing: an output that finished, that the sink
 *   cancelled, or that never started.
 * - The ledger sends the final position (`done: true`) of each output exactly once, as the server
 *   requires. The ledger does not pass a cancel of an output that has already finished to the sink, and
 *   drops a later final report of the sink for an output that has already finished.
 * - The ledger sends progress only for a playing output.
 * - The ledger ignores the reports of a reporter from an earlier connection.
 *
 * Output indexes count anew on each connection: `attach()` forgets the outputs of the earlier connection.
 *
 * On a connection where the server plays Omnio's speech, as on the WebRTC transport, the ledger does not use
 * the sink. The ledger then tracks the outputs from the server's `playback_position` reports
 * ({@link PlaybackLedger.serverPosition}), and sends no `position` messages.
 *
 * @internal
 */
export class PlaybackLedger {
  readonly sink: AgentAudioSink | undefined;
  private readonly onFinished: PlaybackLedgerOptions['on_finished'];

  private port: PlaybackPort | null = null;
  /**
   * The generation of the current connection. The ledger increments it on every attach and detach, and
   * ignores the reports of a reporter from an earlier generation.
   */
  private generation = 0;
  private readonly _playing = new Set<number>();
  /** The outputs whose final position the ledger has sent. */
  private readonly reportedDone = new Set<number>();
  /** Whether the server plays the speech of the current connection, and reports its position. */
  private serverPlayback = false;
  /** Whether the sink is attached to the current connection. */
  private sinkAttached = false;
  /** The outputs that the server cancelled, on a connection where the server plays the speech. */
  private readonly cancelled = new Set<number>();
  /** The seconds played of each playing output, from the reports of the sink. */
  private readonly positions = new Map<number, number>();
  private idleWaiters: (() => void)[] = [];

  constructor(options?: PlaybackLedgerOptions) {
    this.sink = options?.sink;
    this.onFinished = options?.on_finished;
  }

  /**
   * The seconds of an output that the user has heard so far: from the reports of the sink, or from the
   * `playback_position` reports of the server when the server plays the speech (WebRTC). `undefined` before the first
   * report of the output, and after it ends.
   */
  positionOf(output_index: number): number | undefined {
    return this.positions.get(output_index);
  }

  /** The outputs that the ledger handed to the sink and that have not finished, in start order. */
  get playing(): readonly number[] {
    return [...this._playing];
  }

  /** Whether no output is playing. */
  get idle(): boolean {
    return this._playing.size === 0;
  }

  /**
   * Attaches a connection, when the session receives `interaction_ready`.
   *
   * The ledger forgets the outputs of the earlier connection, releases the idle waiters, and attaches
   * the sink with a reporter for this connection. With `server_playback`, the server plays the speech
   * of the connection: the ledger does not attach the sink, and tracks the outputs from the reports of
   * the server.
   *
   * @returns A promise that resolves when the sink is attached, at once without a sink. The promise
   * rejects when the sink throws or rejects, for example for an output format that the sink cannot play.
   */
  attach(port: PlaybackPort, format: AgentAudioFormat, options?: { server_playback?: boolean }): Promise<void> {
    this.reset();
    this.port = port;
    this.serverPlayback = options?.server_playback === true;
    if (this.serverPlayback && this.sinkAttached) {
      this.sinkAttached = false;
      this.sink?.detach?.();
    }
    if (this.serverPlayback || !this.sink) return Promise.resolve();
    this.sinkAttached = true;
    const reporter = this.reporter(this.generation);
    try {
      return Promise.resolve(this.sink.attach(reporter, format));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Detaches the current connection. The ledger forgets its outputs, releases the idle waiters, and
   * detaches the sink. The method does nothing when no connection is attached.
   */
  detach(): void {
    if (!this.port) return;
    this.reset();
    this.port = null;
    this.serverPlayback = false;
    if (this.sinkAttached) {
      this.sinkAttached = false;
      this.sink?.detach?.();
    }
  }

  /**
   * Starts an output, on `agent_output_start`. The ledger hands the output to the sink. The ledger
   * ignores the call without a connection or a sink, and for an output that is playing or already has a
   * final position.
   */
  start(output_index: number): void {
    if (!this.port || this._playing.has(output_index) || this.reportedDone.has(output_index)) return;
    if (this.serverPlayback) {
      this._playing.add(output_index);
      return;
    }
    if (!this.sink) return;
    this._playing.add(output_index);
    this.sink.start(output_index);
  }

  /**
   * Writes the decoded audio of an `agent_output_audio` message to the sink. The ledger drops the audio
   * unless the output is playing.
   */
  write(output_index: number, audio: Uint8Array, message: InteractionAgentOutputAudioMessage): void {
    if (this.serverPlayback) return;
    if (this._playing.has(output_index)) this.sink?.write(output_index, audio, message);
  }

  /**
   * Ends an output, on `agent_output_end`. With a sink, the ledger tells the sink that a playing output
   * has no more audio, and the sink later reports that the output played to its end. Without a sink, the
   * output finishes at once as played. The ledger ignores the call without a connection.
   */
  end(output_index: number): void {
    // With server playback, the server reports the end of the output in `playback_position`.
    if (!this.port || this.serverPlayback) return;
    if (!this.sink) {
      this.onFinished?.(output_index, 'played');
      return;
    }
    if (this._playing.has(output_index)) this.sink.end(output_index);
  }

  /**
   * Cancels an output, on `agent_output_cancel`. With a sink, the sink drops the rest of the output and
   * reports its final position. The ledger ignores the call for an output whose final position it has
   * already sent, since the server needs no second final position. Without a sink, the output finishes
   * at once as cancelled. The ledger ignores the call without a connection.
   */
  cancel(output_index: number): void {
    if (!this.port || this.reportedDone.has(output_index)) return;
    if (this.serverPlayback) {
      // The server stops the output, and reports the final position.
      this.cancelled.add(output_index);
      return;
    }
    if (!this.sink) {
      this.onFinished?.(output_index, 'cancelled');
      return;
    }
    this.sink.cancel(output_index);
  }

  /**
   * Cancels every playing output locally, for `stop()` and `stopAgentOutput()`. The sink stops the audio
   * of each output, and reports its final position. The method does nothing without a sink.
   */
  cancelAll(): void {
    if (this.serverPlayback) {
      // The server stops the speech on `stop_agent_output` or `stop`; the outputs finish now.
      for (const index of [...this._playing]) this.finishServerOutput(index, 'cancelled');
      return;
    }
    if (!this.sink) return;
    for (const index of [...this._playing]) this.sink.cancel(index);
  }

  /**
   * Waits until no output is playing. The promise resolves when the last playing output finishes, when
   * the ledger attaches or detaches a connection, or after `timeout_ms` milliseconds, whichever comes
   * first. The promise never rejects.
   *
   * @defaultValue 30000
   */
  waitForIdle(timeout_ms: number = DEFAULT_IDLE_TIMEOUT_MS): Promise<void> {
    if (this.idle) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.idleWaiters = this.idleWaiters.filter((waiter) => waiter !== done);
        resolve();
      };
      const timer = setTimeout(done, Math.max(0, timeout_ms));
      this.idleWaiters.push(done);
    });
  }

  /**
   * Takes a `playback_position` report of the server, on a connection where the server plays the speech: the
   * position counts for {@link PlaybackLedger.positionOf}. The final report (`done: true`) finishes the output: as
   * cancelled after `agent_output_cancel`, and as played otherwise. The ledger ignores the report on other
   * connections, and for an output that is not playing.
   */
  serverPosition(output_index: number, played_s: number, done: boolean): void {
    if (!this.port || !this.serverPlayback || !this._playing.has(output_index)) return;
    if (!done) {
      const position = seconds(played_s);
      this.positions.set(output_index, Math.max(this.positions.get(output_index) ?? 0, position));
      return;
    }
    this.positions.delete(output_index);
    this.finishServerOutput(output_index, this.cancelled.has(output_index) ? 'cancelled' : 'played');
  }

  // ---------------------------------------------------------------------------

  private finishServerOutput(output_index: number, how: 'played' | 'cancelled'): void {
    if (!this._playing.delete(output_index)) return;
    this.reportedDone.add(output_index);
    this.cancelled.delete(output_index);
    this.onFinished?.(output_index, how);
    if (this.idle) this.releaseIdle();
  }

  private reset(): void {
    this.generation++;
    this._playing.clear();
    this.positions.clear();
    this.reportedDone.clear();
    this.cancelled.clear();
    this.releaseIdle();
  }

  private releaseIdle(): void {
    for (const waiter of [...this.idleWaiters]) waiter();
  }

  private reporter(generation: number): AgentAudioReporter {
    return {
      progress: (output_index, played_s) => {
        if (generation !== this.generation || !this._playing.has(output_index)) return;
        this.positions.set(output_index, played_s);
        this.port?.reportPosition(output_index, seconds(played_s), false);
      },
      finished: (output_index, played_s, how) => {
        if (generation !== this.generation) return;
        // The server takes one final position for each output.
        if (this.reportedDone.has(output_index)) return;
        this.reportedDone.add(output_index);
        this.positions.delete(output_index);
        this.port?.reportPosition(output_index, seconds(played_s), true);
        const wasPlaying = this._playing.delete(output_index);
        if (wasPlaying) this.onFinished?.(output_index, how);
        if (wasPlaying && this.idle) this.releaseIdle();
      },
    };
  }
}

type PacedOutput = {
  index: number;
  /** The seconds of audio written for the output. */
  received: number;
  /** The seconds of the output that the clock has played. */
  played: number;
  ended: boolean;
  /**
   * Whether the sink cancelled the output without `clear`, and has reported its final position. The
   * written audio of such an output still plays.
   */
  reported: boolean;
};

/**
 * A playback sink that times playback with a clock instead of playing audio.
 *
 * The sink suits a bridge without playback marks, such as a telephony bridge, a server test, and a
 * backend that uses text only. The sink passes Omnio's audio to `write` as the server sends it, and
 * reports the playback positions from its clock.
 *
 * In real time, the default, the sink assumes that the far end plays the audio at its sample rate,
 * each output right after the previous one. The clock pauses while no audio is left to play. While an
 * output plays, the sink reports its position every `report_interval_ms` milliseconds, 250 by default,
 * minus `latency_s`. The sink reports that an output played to its end `latency_s` seconds after the
 * clock plays its last sample.
 *
 * In real time, a cancel of a playing output depends on the `clear` option:
 *
 * - With `clear`, the sink calls `clear` if audio of the output is left to play, and reports the final
 *   position at once. The sink assumes that `clear` also drops the audio of the other queued
 *   outputs.
 * - Without `clear`, the sink cannot stop the written audio. The sink reports all written audio of the
 *   output as the final position at once, and the clock keeps playing that audio.
 *
 * With `realtime: false`, the sink counts each output as fully heard when the server ends the output
 * and every earlier output, or when the server cancels the output. The sink then reports no progress.
 *
 * In both modes, a cancel of an output that already finished reports its final position at once, and
 * a cancel of an unknown output reports the position 0.
 *
 * The sink accepts only the raw output formats `pcm_s16le`, `pcm_f32le`, `mulaw` and `alaw`. For any
 * other format, the sink throws an `Error` when the conversation attaches it, and the conversation
 * fails.
 *
 * @example Forward to a phone call
 * ```typescript
 * const playback = new PacedAudioSink({
 *   write: (audio) => call.play(audio),
 *   clear: () => call.clearAudio(),
 *   latency_s: 0.1,
 * });
 * ```
 */
export class PacedAudioSink implements AgentAudioSink {
  private readonly onWrite: PacedAudioSinkOptions['write'];
  private readonly onClear: PacedAudioSinkOptions['clear'];
  private readonly latencyS: number;
  private readonly realtime: boolean;
  private readonly reportIntervalMs: number;

  private reporter: AgentAudioReporter | null = null;
  private bytesPerSecond = 0;
  private queue: PacedOutput[] = [];
  /** The seconds played of each output that left the queue, for a cancel after the output finished. */
  private readonly finishedOutputs = new Map<number, number>();
  /** The clock reading, in milliseconds, to which the sink last advanced the queue. */
  private clockAt = 0;
  private reportTimer: ReturnType<typeof setInterval> | null = null;
  private endTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly latencyTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(options?: PacedAudioSinkOptions) {
    this.onWrite = options?.write;
    this.onClear = options?.clear;
    this.latencyS = seconds(options?.latency_s ?? 0);
    this.realtime = options?.realtime ?? true;
    const interval = options?.report_interval_ms ?? DEFAULT_REPORT_INTERVAL_MS;
    this.reportIntervalMs = Number.isFinite(interval) && interval > 0 ? interval : DEFAULT_REPORT_INTERVAL_MS;
  }

  attach(reporter: AgentAudioReporter, format: AgentAudioFormat): void {
    const bytesPerSample = BYTES_PER_SAMPLE[format.format];
    if (!bytesPerSample) {
      throw new Error(`PacedAudioSink cannot time ${format.format} audio. Use pcm_s16le, pcm_f32le, mulaw or alaw.`);
    }
    this.detach();
    this.reporter = reporter;
    this.bytesPerSecond = bytesPerSample * format.sample_rate;
  }

  detach(): void {
    this.reporter = null;
    this.queue = [];
    this.finishedOutputs.clear();
    this.stopTimers();
    for (const timer of this.latencyTimers) clearTimeout(timer);
    this.latencyTimers.clear();
  }

  start(output_index: number): void {
    if (!this.reporter || this.find(output_index) || this.finishedOutputs.has(output_index)) return;
    this.advance();
    this.queue.push({ index: output_index, received: 0, played: 0, ended: false, reported: false });
    this.schedule();
  }

  write(output_index: number, audio: Uint8Array): void {
    const output = this.find(output_index);
    if (!this.reporter || !output || output.ended) return;
    this.advance();
    output.received += audio.byteLength / this.bytesPerSecond;
    this.onWrite?.(audio, output_index);
    this.schedule();
  }

  end(output_index: number): void {
    const output = this.find(output_index);
    if (!this.reporter || !output) return;
    this.advance();
    output.ended = true;
    if (!this.realtime) output.played = output.received;
    this.advance();
    this.schedule();
  }

  cancel(output_index: number): void {
    const reporter = this.reporter;
    if (!reporter) return;
    this.advance();
    const output = this.find(output_index);
    if (!output || output.reported) {
      reporter.finished(output_index, this.finishedOutputs.get(output_index) ?? output?.played ?? 0, 'cancelled');
      return;
    }
    if (!this.realtime) {
      // Audio counts as heard on arrival.
      output.played = output.received;
    }
    if (this.onClear || !this.realtime) {
      this.queue = this.queue.filter((o) => o !== output);
      if (this.realtime && output.played < output.received) {
        this.onClear?.();
        // The far end dropped everything it held, the outputs queued behind this one included.
        for (const o of this.queue) o.received = o.played;
      }
      this.finishedOutputs.set(output_index, output.played);
      reporter.finished(output_index, output.played, 'cancelled');
    } else {
      // Nothing can stop the written audio: it plays out, and the clock keeps counting it.
      output.reported = true;
      output.ended = true;
      this.finishedOutputs.set(output_index, output.received);
      reporter.finished(output_index, output.received, 'cancelled');
    }
    this.schedule();
  }

  // ---------------------------------------------------------------------------

  private find(output_index: number): PacedOutput | undefined {
    return this.queue.find((o) => o.index === output_index);
  }

  /**
   * Moves the clock to the current time. The sink plays the queued outputs in order for the elapsed time,
   * and finishes each output that has ended and played to its end. With `realtime: false`, the clock
   * plays nothing, and the sink only finishes outputs.
   */
  private advance(): void {
    const now = nowMs();
    let available = this.realtime ? (now - this.clockAt) / 1000 : 0;
    this.clockAt = now;
    for (let head = this.queue[0]; head; head = this.queue[0]) {
      const take = Math.min(available, head.received - head.played);
      head.played += take;
      available -= take;
      if (!head.ended || head.played < head.received) break; // Waiting for more audio: the rest is silence.
      this.queue.shift();
      if (!head.reported) this.finishPlayed(head);
    }
  }

  private finishPlayed(output: PacedOutput): void {
    this.finishedOutputs.set(output.index, output.played);
    const report = () => this.reporter?.finished(output.index, output.played, 'played');
    if (!this.realtime || this.latencyS === 0) {
      report();
      return;
    }
    // The last sample reaches the user latency_s after it is played.
    const timer = setTimeout(() => {
      this.latencyTimers.delete(timer);
      report();
    }, this.latencyS * 1000);
    this.latencyTimers.add(timer);
  }

  /**
   * Runs the progress timer while an output is queued, and a timer for the end of the first output once
   * the server has ended it. With `realtime: false`, the method does nothing.
   */
  private schedule(): void {
    if (!this.realtime) return;
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
    const head = this.queue[0];
    if (!head) {
      this.stopTimers();
      return;
    }
    if (!this.reportTimer) {
      this.reportTimer = setInterval(() => this.tick(), this.reportIntervalMs);
    }
    if (head.ended) {
      this.endTimer = setTimeout(
        () => {
          this.endTimer = null;
          this.advance();
          this.schedule();
        },
        (head.received - head.played) * 1000
      );
    }
  }

  private tick(): void {
    this.advance();
    const head = this.queue[0];
    if (head && !head.reported && head.played > 0) {
      this.reporter?.progress(head.index, Math.max(0, head.played - this.latencyS));
    }
    this.schedule();
  }

  private stopTimers(): void {
    if (this.reportTimer) clearInterval(this.reportTimer);
    this.reportTimer = null;
    if (this.endTimer) clearTimeout(this.endTimer);
    this.endTimer = null;
  }
}

/**
 * A playback sink for a bridge where the far end reports playback, such as a handset that sends its
 * play position, or a telephony provider with playback marks.
 *
 * The sink passes Omnio's audio to `write`, with the
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_audio | agent_output_audio}
 * message that carried it. The application must forward the reports of the far end to
 * {@link ReportedAudioSink.progress}, {@link ReportedAudioSink.finished} and
 * {@link ReportedAudioSink.cancelled}, and should call {@link ReportedAudioSink.settleAll} when the far
 * end goes away. The sink accepts any audio format, and ignores a report for an output that is not
 * playing.
 *
 * The sink cancels a playing output when the server sends
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_cancel | agent_output_cancel},
 * and when the application calls `stopAgentOutput()` or `stop()` of the conversation. The sink stops passing the audio of the output to
 * `write`, and calls `clear`. The sink then waits at most `cancel_grace_ms` milliseconds, 250 by
 * default, for the final position from `cancelled()` or `finished()`. During the wait, `progress()`
 * moves the position on without a report. The sink reports the output as cancelled at the final
 * position, or after the wait at the last reported position, which is 0 when the far end reported
 * none. With a `cancel_grace_ms` of 0, the sink reports the cancel at once. A cancel of an output that
 * already finished reports its final position at once, and a cancel of an unknown output reports the
 * position 0.
 *
 * @example Forward handset position messages
 * ```typescript
 * const playback = new ReportedAudioSink({
 *   write: (audio, output_index, message) =>
 *     handset.send({ type: 'audio', output_index, audio, timestamps: message.timestamps }),
 *   clear: () => handset.send({ type: 'clear' }),
 * });
 * handset.on('position', (m) => playback.progress(m.output_index, m.played_s));
 * handset.on('done', (m) => playback.finished(m.output_index, m.played_s));
 * handset.on('cleared', (m) => playback.cancelled(m.output_index, m.played_s));
 * handset.on('close', () => {
 *   playback.settleAll();
 *   void conversation.stop();
 * });
 * ```
 */
export class ReportedAudioSink implements AgentAudioSink {
  private readonly onWrite: ReportedAudioSinkOptions['write'];
  private readonly onClear: ReportedAudioSinkOptions['clear'];
  /**
   * The longest wait, in milliseconds, for the final position of the far end after a cancel: the
   * `cancel_grace_ms` option.
   *
   * @defaultValue 250
   */
  readonly cancel_grace_ms: number;

  private reporter: AgentAudioReporter | null = null;
  /** The last reported seconds of each playing output. */
  private readonly playing = new Map<number, number>();
  /** The timers of the outputs cancelled while playing, which wait for the final position of the far end. */
  private readonly cancelling = new Map<number, ReturnType<typeof setTimeout>>();
  /** The final seconds of each output that finished or that the sink cancelled, for a later cancel. */
  private readonly finishedOutputs = new Map<number, number>();

  constructor(options?: ReportedAudioSinkOptions) {
    this.onWrite = options?.write;
    this.onClear = options?.clear;
    const grace = options?.cancel_grace_ms;
    this.cancel_grace_ms =
      grace !== undefined && Number.isFinite(grace) && grace >= 0 ? grace : DEFAULT_CANCEL_GRACE_MS;
  }

  attach(reporter: AgentAudioReporter): void {
    this.detach();
    this.reporter = reporter;
  }

  detach(): void {
    this.reporter = null;
    for (const timer of this.cancelling.values()) clearTimeout(timer);
    this.cancelling.clear();
    this.playing.clear();
    this.finishedOutputs.clear();
  }

  start(output_index: number): void {
    if (!this.reporter || this.playing.has(output_index) || this.finishedOutputs.has(output_index)) return;
    this.playing.set(output_index, 0);
  }

  write(output_index: number, audio: Uint8Array, message: InteractionAgentOutputAudioMessage): void {
    if (this.playing.has(output_index) && !this.cancelling.has(output_index)) {
      this.onWrite?.(audio, output_index, message);
    }
  }

  end(): void {
    // The far end reports the end of the output through `finished`.
  }

  cancel(output_index: number): void {
    const reporter = this.reporter;
    if (!reporter) return;
    if (this.cancelling.has(output_index)) return;
    const heard = this.playing.get(output_index);
    if (heard === undefined) {
      reporter.finished(output_index, this.finishedOutputs.get(output_index) ?? 0, 'cancelled');
      return;
    }
    this.onClear?.();
    if (this.cancel_grace_ms === 0) {
      this.settleCancel(output_index, heard);
      return;
    }
    this.cancelling.set(
      output_index,
      setTimeout(() => {
        const last = this.playing.get(output_index);
        if (last !== undefined) this.settleCancel(output_index, last);
      }, this.cancel_grace_ms)
    );
  }

  /**
   * Reports that the far end has played `played_s` seconds of an output.
   *
   * The sink ignores the report unless the output is playing, and never moves the position back. While
   * a cancel of the output waits for the final position, the sink records the position without
   * reporting it.
   */
  progress(output_index: number, played_s: number): void {
    const last = this.playing.get(output_index);
    if (last === undefined) return;
    const position = Math.max(last, seconds(played_s));
    this.playing.set(output_index, position);
    // While a cancel waits for the final position, the position moves on silently.
    if (!this.cancelling.has(output_index)) this.reporter?.progress(output_index, position);
  }

  /**
   * Reports that the far end has played an output to its end, `played_s` seconds in all.
   *
   * After a cancel of the output, the sink takes `played_s` as the final position, and reports the
   * output as cancelled. The sink ignores the report unless the output is playing.
   */
  finished(output_index: number, played_s: number): void {
    const last = this.playing.get(output_index);
    if (last === undefined) return;
    const position = Math.max(last, seconds(played_s));
    if (this.cancelling.has(output_index)) {
      this.settleCancel(output_index, position);
      return;
    }
    this.playing.delete(output_index);
    this.finishedOutputs.set(output_index, position);
    this.reporter?.finished(output_index, position, 'played');
  }

  /**
   * Reports the final position of a cancelled output, `played_s` seconds, after the far end has dropped
   * the rest of the output.
   *
   * The sink reports the output as cancelled at that position. The sink ignores the report unless a
   * cancel of the output waits for the final position.
   */
  cancelled(output_index: number, played_s: number): void {
    const last = this.playing.get(output_index);
    if (last === undefined || !this.cancelling.has(output_index)) return;
    this.settleCancel(output_index, Math.max(last, seconds(played_s)));
  }

  /**
   * Reports every playing output as cancelled at its last reported position, for a far end that will
   * report nothing more.
   *
   * The application should call this method when the far end hangs up or disconnects. The sink reports
   * the outputs that wait for a final position after a cancel too. A later `stop()` then does not wait
   * `cancel_grace_ms` for reports from the far end.
   */
  settleAll(): void {
    for (const [output_index, position] of [...this.playing]) this.settleCancel(output_index, position);
  }

  private settleCancel(output_index: number, position: number): void {
    clearTimeout(this.cancelling.get(output_index));
    this.cancelling.delete(output_index);
    this.playing.delete(output_index);
    this.finishedOutputs.set(output_index, position);
    this.reporter?.finished(output_index, position, 'cancelled');
  }
}

/**
 * Returns the sink for a playback choice: a {@link PacedAudioSink} with `realtime: false` for
 * `'assume_heard'`, no sink for `'none'`, and the sink itself for a sink.
 *
 * @internal
 */
export function resolveInteractionPlayback(choice: ConversationPlaybackChoice): AgentAudioSink | undefined {
  if (choice === 'none') return undefined;
  if (choice === 'assume_heard') return new PacedAudioSink({ realtime: false });
  return choice;
}

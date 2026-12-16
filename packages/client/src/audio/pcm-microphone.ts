/**
 * A microphone source for the browser that produces raw PCM through an
 * AudioWorklet.
 */

import { StateError } from '@soniox/core';

import { audioClockOf } from './audio-clock.js';
import { AudioUnavailableError } from './errors.js';
import { acquireMicrophoneStream } from './media-stream.js';
import type { AudioSource, AudioSourceHandlers } from './types.js';
import { loadWorklet } from './worklets/load.js';
import { PCM_MIC_WORKLET_SOURCE } from './worklets/worklets.generated.js';

const PROCESSOR_NAME = 'soniox-pcm-mic';
const DEFAULT_CHUNK_MS = 40;

/**
 * A message of the `soniox-pcm-mic` worklet: a chunk of PCM, the context frame
 * of the first input sample of the chunk, and the context frame of the block
 * that the worklet rendered when it posted the chunk.
 */
type PcmChunkMessage = { pcm: ArrayBuffer; frame: number; block: number };

/**
 * The default microphone constraints of {@link PcmMicrophoneSource} and
 * `BrowserConversation`.
 *
 * @internal
 */
export const DEFAULT_PCM_MICROPHONE_CONSTRAINTS: Readonly<MediaTrackConstraints> = Object.freeze({
  channelCount: 1,
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
});

/**
 * Starts loading the `soniox-pcm-mic` worklet module into an AudioContext,
 * before {@link PcmMicrophoneSource.start} needs it. Each context loads the
 * module once, unless the load fails.
 *
 * @internal
 */
export function preloadPcmMicrophoneWorklet(context: BaseAudioContext, worklet_url?: string): Promise<void> {
  return loadWorklet(context, PROCESSOR_NAME, PCM_MIC_WORKLET_SOURCE, worklet_url);
}

/**
 * The options of a {@link PcmMicrophoneSource}.
 */
export type PcmMicrophoneOptions = {
  /**
   * The `MediaTrackConstraints` of the audio track, for a call of `start()`
   * that opens the microphone itself. The value replaces the default
   * constraints, and is not merged with them.
   *
   * @defaultValue `{ channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false }`
   */
  constraints?: MediaTrackConstraints | undefined;
  /**
   * The length of each PCM chunk, in milliseconds.
   *
   * @defaultValue 40
   */
  chunk_ms?: number | undefined;
  /**
   * The URL of the `soniox-pcm-mic` worklet module. Without this option, the
   * source loads the embedded source of the module from a Blob URL. The
   * application should set the option if the Content Security Policy of the
   * page does not allow `blob:` scripts.
   */
  worklet_url?: string | undefined;
};

/**
 * The handlers of {@link PcmMicrophoneSource.start}.
 */
export type PcmMicrophoneHandlers = AudioSourceHandlers & {
  /**
   * The callback that receives each chunk of PCM, before the source passes
   * the same samples to `onData`.
   *
   * @param pcm - The mono PCM s16 samples, at the sample rate of the source.
   * The samples are zeroes while the source is muted.
   * @param at - The estimated `performance.now()` time, in milliseconds, at
   * which the AudioContext processed the first sample of the chunk. The
   * source derives the time from the clock of the context, so the time does
   * not depend on when the main thread receives the chunk.
   * @param muted - Whether the source zeroed the chunk because `muted` was
   * `true`.
   */
  onPcm?: ((pcm: Int16Array, at: number, muted: boolean) => void) | undefined;
};

/**
 * A microphone source that produces mono PCM s16le at a fixed sample rate.
 *
 * The source converts the audio of the AudioContext to its sample rate in an
 * AudioWorklet, and passes chunks of `chunk_ms` milliseconds to `onData`. The
 * source suits interactions with the
 * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#input_audio_format | input_audio_format}
 * `pcm_s16le`, and speech-to-text with raw PCM.
 *
 * Without a microphone, after `start(handlers, null)` or `setInput(null)`,
 * the source streams silence at the same pace. While `muted` is `true`, the
 * source zeroes the samples, and goes on streaming them.
 *
 * The source owns every stream that it plays: `stop()` and `setInput()` stop
 * the tracks of the stream that they release. The source does not close the
 * AudioContext. The application, as the owner of the context, should close
 * it.
 *
 * @example
 * ```typescript
 * const context = createInteractionAudioContext(); // in the click handler
 * const mic = new PcmMicrophoneSource(context, 16000);
 * await mic.start({
 *   onData: (chunk) => session.sendAudio(chunk),
 *   onError: (err) => console.error(err),
 * });
 * mic.muted = true; // sends silence
 * mic.stop();
 * ```
 */
export class PcmMicrophoneSource implements AudioSource {
  /** The sample rate of the PCM that the source produces, in Hz. */
  readonly sample_rate: number;
  /** If `true`, the source zeroes the samples before it passes them on. The source goes on streaming while muted. */
  muted = false;

  private readonly context: AudioContext;
  private readonly constraints: MediaTrackConstraints;
  private readonly chunkMs: number;
  private readonly workletUrl: string | undefined;

  private node: AudioWorkletNode | null = null;
  private input: AudioNode | null = null;
  private _stream: MediaStream | null = null;
  private handlers: PcmMicrophoneHandlers | null = null;
  private startGeneration = 0;

  private boundOnMute: (() => void) | null = null;
  private boundOnUnmute: (() => void) | null = null;

  constructor(context: AudioContext, sample_rate: number, options: PcmMicrophoneOptions = {}) {
    if (!(sample_rate > 0)) throw new RangeError(`Invalid sample rate: ${sample_rate}`);
    this.context = context;
    this.sample_rate = sample_rate;
    this.constraints = options.constraints ?? DEFAULT_PCM_MICROPHONE_CONSTRAINTS;
    this.chunkMs = options.chunk_ms ?? DEFAULT_CHUNK_MS;
    this.workletUrl = options.worklet_url;
  }

  /** The microphone stream that the source plays, or `null` while the source streams silence or has stopped. */
  get stream(): MediaStream | null {
    return this._stream;
  }

  /** The settings that the browser applied to the microphone track, or `null` without a microphone stream. */
  get trackSettings(): MediaTrackSettings | null {
    return this._stream?.getAudioTracks()[0]?.getSettings() ?? null;
  }

  /**
   * Starts producing PCM.
   *
   * The browser must support AudioWorklet. The source first stops an earlier
   * start, as `stop()` does. The source then loads the worklet module and, if
   * `stream` is `undefined`, opens the microphone with the `constraints`
   * option at the same time. The source connects the stream, or silence, to
   * the worklet, and calls `onPcm` and `onData` for each chunk. If the worklet
   * fails while it runs, the source calls `onError` with an
   * {@link AudioUnavailableError}. The source calls `onMuted` and `onUnmuted`
   * when the browser mutes or unmutes the microphone track.
   *
   * When the promise resolves, the source produces PCM and owns the stream,
   * unless a call of `stop()` or a later call of `start()` has superseded this
   * call during the load. In that case, the source has stopped the tracks of
   * the stream, including a stream that the application passed, and produces
   * nothing.
   *
   * When the promise rejects, the source produces nothing. The source has
   * stopped the tracks of a stream that it opened itself, and the application
   * keeps a stream that it passed.
   *
   * @param handlers - The callbacks for PCM chunks, errors and mute changes of
   * the track.
   * @param stream - A microphone stream that the application has opened,
   * `null` to stream silence, or `undefined` to open the microphone with the
   * `constraints` option.
   * @throws {@link AudioUnavailableError} If the browser does not support
   * AudioWorklet or `getUserMedia`, or the microphone cannot be opened for
   * another reason.
   * @throws {@link AudioPermissionError} If the user or the browser denies
   * access to the microphone.
   * @throws {@link AudioDeviceError} If no microphone is found, or the
   * microphone is in use or not readable.
   */
  async start(handlers: PcmMicrophoneHandlers, stream?: MediaStream | null): Promise<void> {
    this.stop();
    const generation = ++this.startGeneration;

    if (typeof AudioWorkletNode === 'undefined') {
      throw new AudioUnavailableError('AudioWorkletNode is not available');
    }

    // The permission prompt and the worklet load run in parallel.
    const ownsAcquired = stream === undefined;
    const [acquiredResult, workletResult] = await Promise.allSettled([
      ownsAcquired ? acquireMicrophoneStream(this.constraints) : Promise.resolve(stream),
      loadWorklet(this.context, PROCESSOR_NAME, PCM_MIC_WORKLET_SOURCE, this.workletUrl),
    ]);
    const acquired = acquiredResult.status === 'fulfilled' ? acquiredResult.value : null;
    const release = () => {
      if (ownsAcquired) acquired?.getTracks().forEach((track) => track.stop());
    };

    if (acquiredResult.status === 'rejected') throw acquiredResult.reason;
    if (workletResult.status === 'rejected') {
      release();
      throw workletResult.reason;
    }
    if (generation !== this.startGeneration) {
      // A newer start() or stop() superseded this one: the stream is released either way.
      acquired?.getTracks().forEach((track) => track.stop());
      return;
    }

    const node = new AudioWorkletNode(this.context, PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      processorOptions: { targetRate: this.sample_rate, chunkMs: this.chunkMs },
    });
    node.port.onmessage = (event: MessageEvent<PcmChunkMessage>) => this.onChunk(event.data);
    node.onprocessorerror = () => {
      this.handlers?.onError(new AudioUnavailableError('The microphone worklet failed'));
    };
    // The worklet outputs silence; connecting it keeps the graph rendering.
    node.connect(this.context.destination);

    this.node = node;
    this.handlers = handlers;
    this.connectInput(acquired);
  }

  /**
   * Replaces the input of the source without restarting the worklet.
   *
   * The source must have started. If `stream` is the current stream, the
   * method does nothing. Otherwise, the source connects the new input, and
   * only then disconnects the current input and stops the tracks of the
   * current stream. The source owns the new stream.
   *
   * If the source cannot connect the new stream, for example because the
   * stream has no audio track, the method throws, and the source keeps its
   * current input. The application then keeps the new stream, and should stop
   * its tracks.
   *
   * @param stream - A microphone stream, for example after a start without a
   * microphone, or `null` for silence.
   * @throws `StateError` If the source has not started, or has stopped.
   * @throws The error of the browser if it cannot connect the new stream.
   */
  setInput(stream: MediaStream | null): void {
    if (!this.node) throw new StateError('PcmMicrophoneSource is not started');
    if (stream === this._stream && this.input) return;
    // A new input that cannot be made leaves the current one playing.
    const input = this.createInput(stream);
    this.releaseInput(stream);
    this.useInput(input, stream);
  }

  /**
   * Stops producing PCM, and releases the microphone.
   *
   * The source cancels a pending start, disconnects the input and the
   * worklet, and stops the tracks of its stream. The AudioContext stays open.
   * The application can call the method more than once.
   */
  stop(): void {
    this.startGeneration++;
    this.releaseInput(null);
    if (this.node) {
      // The worklet would go on streaming silence without an input until the node is collected.
      this.node.port.postMessage({ type: 'stop' });
      this.node.port.onmessage = null;
      this.node.onprocessorerror = null;
      this.node.disconnect();
      this.node = null;
    }
    this.handlers = null;
  }

  private onChunk({ pcm: data, frame, block }: PcmChunkMessage): void {
    const handlers = this.handlers;
    if (!handlers) return;
    const clock = audioClockOf(this.context);
    clock.observe(block);
    const muted = this.muted;
    const pcm = muted ? new Int16Array(data.byteLength >> 1) : new Int16Array(data);
    const at = clock.time(frame);
    handlers.onPcm?.(pcm, at, muted);
    handlers.onData(pcm.buffer);
  }

  private connectInput(stream: MediaStream | null): void {
    this.useInput(this.createInput(stream), stream);
  }

  /** Creates the input node for a stream, or a silent source for `null`. The node is not connected yet. */
  private createInput(stream: MediaStream | null): AudioNode {
    if (stream) return this.context.createMediaStreamSource(stream);
    // Without a microphone, a silent source keeps the stream going at the same pace.
    const silence = this.context.createConstantSource();
    silence.offset.value = 0;
    silence.start();
    return silence;
  }

  /** Makes an input node from {@link createInput} the input of the source, and connects it to the worklet. */
  private useInput(input: AudioNode, stream: MediaStream | null): void {
    this.input = input;
    this._stream = stream;
    if (stream) this.attachTrackListeners(stream);
    if (this.node) input.connect(this.node);
  }

  /** Disconnects the input, and stops the tracks of its stream unless the stream is `keep`. */
  private releaseInput(keep: MediaStream | null): void {
    const input = this.input;
    this.input = null;
    if (input) {
      input.disconnect();
      if (isConstantSource(input)) {
        try {
          input.stop();
        } catch {
          // already stopped
        }
      }
    }
    const stream = this._stream;
    this._stream = null;
    if (stream) {
      this.detachTrackListeners(stream);
      if (stream !== keep) stream.getTracks().forEach((track) => track.stop());
    }
  }

  private attachTrackListeners(stream: MediaStream): void {
    const track = stream.getAudioTracks()[0];
    const handlers = this.handlers;
    if (!track || !handlers) return;
    const { onMuted, onUnmuted } = handlers;
    this.boundOnMute = onMuted ? () => onMuted() : null;
    this.boundOnUnmute = onUnmuted ? () => onUnmuted() : null;
    if (this.boundOnMute) track.addEventListener('mute', this.boundOnMute);
    if (this.boundOnUnmute) track.addEventListener('unmute', this.boundOnUnmute);
  }

  private detachTrackListeners(stream: MediaStream): void {
    const track = stream.getAudioTracks()[0];
    if (track) {
      if (this.boundOnMute) track.removeEventListener('mute', this.boundOnMute);
      if (this.boundOnUnmute) track.removeEventListener('unmute', this.boundOnUnmute);
    }
    this.boundOnMute = null;
    this.boundOnUnmute = null;
  }
}

function isConstantSource(node: AudioNode): node is ConstantSourceNode {
  return typeof (node as Partial<ConstantSourceNode>).stop === 'function' && 'offset' in node;
}

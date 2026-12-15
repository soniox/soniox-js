/**
 * An AudioWorklet player for Omnio's audio, with playback position reports.
 */

import type { AgentAudioFormat, AgentAudioReporter, AgentAudioSink } from '@soniox/core';
import type { InteractionOutputAudioFormat } from '@soniox/core/interactions-wire';

import { audioClockOf } from './audio-clock.js';
import { AudioUnavailableError } from './errors.js';
import { estimateOutputLatency } from './interaction-audio.js';
import { loadWorklet } from './worklets/load.js';
import { AGENT_PLAYER_WORKLET_SOURCE } from './worklets/worklets.generated.js';

const PROCESSOR_NAME = 'soniox-agent-player';
const DEFAULT_PREROLL_S = 0.3;
const DEFAULT_CANCEL_FADE_S = 0.1;

/**
 * Starts loading the `soniox-agent-player` worklet module into an AudioContext,
 * before {@link AgentAudioPlayer.attach} needs it. Each context loads the
 * module once, unless the load fails.
 *
 * @internal
 */
export function preloadAgentPlayerWorklet(context: BaseAudioContext, worklet_url?: string): Promise<void> {
  return loadWorklet(context, PROCESSOR_NAME, AGENT_PLAYER_WORKLET_SOURCE, worklet_url);
}

/**
 * The output audio formats that {@link AgentAudioPlayer} plays: the raw formats
 * of the
 * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#output_audio_format | output_audio_format}
 * field.
 */
export type AgentAudioPlayerFormat = Extract<
  InteractionOutputAudioFormat,
  'pcm_s16le' | 'pcm_f32le' | 'mulaw' | 'alaw'
>;

const PLAYABLE_FORMATS: readonly string[] = ['pcm_s16le', 'pcm_f32le', 'mulaw', 'alaw'];

/**
 * The options of an {@link AgentAudioPlayer}.
 */
export type AgentAudioPlayerOptions = {
  /**
   * The seconds of each output that the player buffers before it plays the
   * output. If an output ends before the player has buffered this much, the
   * player plays the output after it ends.
   *
   * The application should raise the value on a network with jitter, where
   * playback stutters, and can lower it for less latency.
   *
   * @defaultValue 0.3
   */
  preroll_s?: number | undefined;
  /**
   * The seconds over which the player fades out an output that `cancel()`
   * stops while the output plays. Audio that stops at full volume is heard as
   * a click, and a short fade avoids the click. The player reports the output
   * as finished when the fade ends, and the report counts the audio of the
   * fade, which the user hears. The value `0` stops the output at once.
   *
   * @defaultValue 0.1
   */
  cancel_fade_s?: number | undefined;
  /**
   * The seconds between the moment the player hands audio to the output and
   * the moment the user hears it. If the value is a function, the player calls
   * the function each time it needs the latency.
   *
   * @defaultValue The result of {@link estimateOutputLatency}.
   */
  latency_s?: number | ((context: AudioContext) => number) | undefined;
  /**
   * The URL of the `soniox-agent-player` worklet module. Without this option,
   * the player loads the embedded source of the module from a Blob URL. The
   * application should set the option if the Content Security Policy of the
   * page does not allow `blob:` scripts.
   */
  worklet_url?: string | undefined;
};

type PlayerCommand =
  { type: 'start' | 'end' | 'cancel'; index: number } | { type: 'audio'; index: number; samples: Float32Array };

type PlayerEvent =
  | { type: 'position'; index: number; played: number; done: boolean; cancelled?: boolean }
  | { type: 'rec'; samples: Float32Array; frame: number; block: number };

/**
 * A player that plays Omnio's audio through an AudioWorklet, and reports the
 * part of each output the user has heard. The player implements
 * {@link AgentAudioSink}.
 *
 * - The player plays the outputs one after another, in the order in which
 *   they start.
 * - The player resamples the audio linearly from the output sample rate of
 *   the interaction to the sample rate of the AudioContext. The player can
 *   therefore share the AudioContext of the microphone, so that the browser
 *   can cancel the echo of Omnio's audio.
 * - The player buffers `preroll_s` seconds of each output before it plays the
 *   output.
 * - About every 250 milliseconds, the player reports the position of the
 *   playing output: the seconds that it has handed to the output, minus
 *   `latency_s`. The player reports a played-out output as finished
 *   `latency_s` seconds after it has handed over the last sample. When a call
 *   of `cancel()` stops an output that plays, the player fades the output out
 *   over `cancel_fade_s` seconds. The player reports a cancelled output as
 *   finished when the fade ends, with the seconds that it has handed over,
 *   because that audio still sounds.
 * - The player ignores audio for an output that has finished or that a call
 *   of `cancel()` has stopped.
 * - The player decodes `pcm_s16le`, `pcm_f32le`, `mulaw` and `alaw` on the
 *   main thread. {@link AgentAudioPlayer.attach} rejects every other format.
 *
 * A {@link Conversation} sends the reports to the server in
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#position | position}
 * messages.
 *
 * @example
 * ```typescript
 * const context = createInteractionAudioContext(); // in the click handler
 * const player = new AgentAudioPlayer(context);
 * await player.attach(reporter, { format: 'pcm_s16le', sample_rate: 24000 });
 * player.start(0);
 * player.write(0, bytes);
 * player.end(0);
 * ```
 */
export class AgentAudioPlayer implements AgentAudioSink {
  /**
   * The callback that receives the played audio: every sample that the player
   * hands to the output, silence included, in chunks of about 250
   * milliseconds.
   *
   * The `samples` are at the output sample rate of the interaction
   * (`sample_rate`), not at the sample rate of the AudioContext. `at` is the
   * estimated `performance.now()` time, in milliseconds, at which the player
   * handed the first sample of the chunk to the output. The player derives the
   * time from the clock of the AudioContext, so the time does not depend on
   * when the main thread receives the chunk. The chunk sounds `latency_s`
   * seconds later.
   */
  onPlayed: ((samples: Float32Array, at: number, sample_rate: number) => void) | null = null;

  private readonly context: AudioContext;
  private readonly prerollS: number;
  private readonly cancelFadeS: number;
  private readonly latencyOption: number | ((context: AudioContext) => number) | undefined;
  private readonly workletUrl: string | undefined;

  private _speakerMuted = false;
  private reporter: AgentAudioReporter | null = null;
  private format: AgentAudioPlayerFormat | null = null;
  private sampleRate = 0;
  private node: AudioWorkletNode | null = null;
  private gain: GainNode | null = null;
  /** The commands that the player received before the worklet was ready. */
  private pending: PlayerCommand[] = [];
  /** The bytes of an incomplete sample at the end of the latest write, by output index. */
  private remainders = new Map<number, Uint8Array>();
  /** The finish reports of played-out outputs that wait for the output latency, by output index. */
  private finishTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private attachGeneration = 0;

  /**
   * Creates a player that plays through an AudioContext.
   *
   * @param context - The AudioContext that the player plays through.
   * @param options - The options of the player.
   * @throws {RangeError} If `cancel_fade_s` is negative or is not a finite
   * number.
   */
  constructor(context: AudioContext, options: AgentAudioPlayerOptions = {}) {
    this.context = context;
    this.prerollS = options.preroll_s ?? DEFAULT_PREROLL_S;
    const fade = options.cancel_fade_s ?? DEFAULT_CANCEL_FADE_S;
    if (!(fade >= 0 && Number.isFinite(fade))) throw new RangeError(`Invalid cancel_fade_s: ${fade}`);
    this.cancelFadeS = fade;
    this.latencyOption = options.latency_s;
    this.workletUrl = options.worklet_url;
  }

  /** The seconds between the moment the player hands audio to the output and the moment the user hears it. */
  get latency_s(): number {
    const option = this.latencyOption;
    if (typeof option === 'number') return option;
    if (typeof option === 'function') return option(this.context);
    return estimateOutputLatency(this.context);
  }

  /** Whether the player plays silently. Muting does not change the playback timing or the position reports. */
  get speakerMuted(): boolean {
    return this._speakerMuted;
  }

  set speakerMuted(muted: boolean) {
    this._speakerMuted = muted;
    if (this.gain) this.gain.gain.value = muted ? 0 : 1;
  }

  /**
   * Prepares the player for the output format of an interaction.
   *
   * The format must be `pcm_s16le`, `pcm_f32le`, `mulaw` or `alaw`, and the
   * sample rate must be positive. The browser must support AudioWorklet.
   *
   * The player takes the reporter and the format, and drops the incomplete
   * samples that earlier writes left. If the worklet is already running at
   * the same sample rate, the player keeps the worklet. Otherwise, the player
   * discards the earlier worklet and its pending finish reports, loads the
   * worklet module, and creates a new worklet. The player then sends the
   * worklet the commands that it received before the worklet was ready.
   *
   * When the promise resolves, the player is ready to play, unless a call of
   * `detach()` or a later call of `attach()` has superseded this call during
   * the load.
   *
   * @throws {@link AudioUnavailableError} If the format is an encoded format,
   * such as `wav` or `mp3`, or the browser does not support AudioWorklet.
   * @throws {RangeError} If the sample rate is not positive.
   * @throws The error of the worklet module, if the module fails to load.
   */
  async attach(reporter: AgentAudioReporter, format: AgentAudioFormat): Promise<void> {
    if (!PLAYABLE_FORMATS.includes(format.format)) {
      throw new AudioUnavailableError(
        `AgentAudioPlayer plays raw audio (pcm_s16le, pcm_f32le, mulaw, alaw), not "${format.format}"`
      );
    }
    if (!(format.sample_rate > 0)) throw new RangeError(`Invalid sample rate: ${format.sample_rate}`);
    if (typeof AudioWorkletNode === 'undefined') {
      throw new AudioUnavailableError('AudioWorkletNode is not available');
    }

    this.reporter = reporter;
    this.format = format.format as AgentAudioPlayerFormat;
    this.remainders.clear();
    if (this.node && this.sampleRate === format.sample_rate) return;

    this.releaseNode();
    this.sampleRate = format.sample_rate;
    const generation = ++this.attachGeneration;
    await loadWorklet(this.context, PROCESSOR_NAME, AGENT_PLAYER_WORKLET_SOURCE, this.workletUrl);
    if (generation !== this.attachGeneration) return;

    const node = new AudioWorkletNode(this.context, PROCESSOR_NAME, {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: {
        sourceRate: format.sample_rate,
        prerollSeconds: this.prerollS,
        fadeSeconds: this.cancelFadeS,
      },
    });
    node.port.onmessage = (event: MessageEvent<PlayerEvent>) => this.onWorkletMessage(event.data, generation);
    // Through a gain, so the speaker can be muted without changing playback timing.
    const gain = this.context.createGain();
    gain.gain.value = this._speakerMuted ? 0 : 1;
    node.connect(gain).connect(this.context.destination);
    this.node = node;
    this.gain = gain;
    for (const command of this.pending.splice(0)) this.post(command);
  }

  /**
   * Starts an output. The player plays the output after the outputs that
   * started before it. The player ignores the call before the first call of
   * `attach()`, and after `detach()`.
   *
   * @param output_index - The index of the output.
   */
  start(output_index: number): void {
    this.post({ type: 'start', index: output_index });
  }

  /**
   * Decodes audio bytes of an output in the attached format, and queues the
   * samples.
   *
   * The player keeps the bytes of an incomplete sample at the end of a write,
   * and prefixes them to the next write of the same output. The player ignores
   * audio before the first call of `attach()`, and after `detach()`.
   *
   * @param output_index - The index of the output.
   * @param audio - The audio bytes, in the attached format.
   */
  write(output_index: number, audio: Uint8Array): void {
    if (!this.format) return;
    const samples = this.decode(output_index, audio);
    if (samples.length) this.post({ type: 'audio', index: output_index, samples });
  }

  /**
   * Marks the end of the audio of an output. The output finishes after the
   * player has played its buffered audio. The player ignores the call before
   * the first call of `attach()`, and after `detach()`.
   *
   * @param output_index - The index of the output.
   */
  end(output_index: number): void {
    this.remainders.delete(output_index);
    this.post({ type: 'end', index: output_index });
  }

  /**
   * Stops an output. If the output plays, the player fades it out over
   * `cancel_fade_s` seconds, and then drops the rest of its audio. The player
   * drops an output that does not play at once. The player then reports the
   * output as finished, and ignores later audio for it.
   *
   * The report holds the seconds that the player has handed to the output.
   * For an output that has already finished, the report holds the seconds
   * that the player played. For an output that has not started playing, the
   * report holds 0.
   *
   * The player ignores the call before the first call of `attach()`, and
   * after `detach()`, and then sends no report.
   *
   * @param output_index - The index of the output.
   */
  cancel(output_index: number): void {
    this.remainders.delete(output_index);
    this.post({ type: 'cancel', index: output_index });
  }

  /**
   * Disconnects the worklet, and drops the reporter, the queued commands and
   * the pending finish reports. The AudioContext stays open, and the
   * application can attach the player again.
   */
  detach(): void {
    this.attachGeneration++;
    this.releaseNode();
    this.reporter = null;
    this.format = null;
    this.sampleRate = 0;
    this.pending = [];
    this.remainders.clear();
  }

  private releaseNode(): void {
    for (const timer of this.finishTimers.values()) clearTimeout(timer);
    this.finishTimers.clear();
    if (this.node) {
      this.node.port.onmessage = null;
      this.node.disconnect();
      this.node = null;
    }
    if (this.gain) {
      this.gain.disconnect();
      this.gain = null;
    }
  }

  /**
   * Sends a command to the worklet, or queues the command until the worklet is ready. The player drops
   * the command if it is not attached.
   */
  private post(command: PlayerCommand): void {
    if (!this.format) return;
    if (!this.node) {
      this.pending.push(command);
      return;
    }
    if (command.type === 'audio') {
      this.node.port.postMessage(command, [command.samples.buffer]);
    } else {
      this.node.port.postMessage(command);
    }
  }

  // Position reports tell Omnio what the user has heard, which is what it
  // continues from after an interruption. The worklet counts the samples it
  // handed to the output; the speaker is `latency_s` behind that.
  private onWorkletMessage(event: PlayerEvent, generation: number): void {
    if (generation !== this.attachGeneration) return;
    const sampleRate = this.sampleRate;
    if (event.type === 'rec') {
      const clock = audioClockOf(this.context);
      clock.observe(event.block);
      this.onPlayed?.(event.samples, clock.time(event.frame), sampleRate);
      return;
    }
    const reporter = this.reporter;
    if (!reporter) return;
    const handed = event.played / sampleRate;
    const index = event.index;
    if (!event.done) {
      // Still playing: the audio that has sounded so far.
      reporter.progress(index, Math.max(0, handed - this.latency_s));
    } else if (event.cancelled) {
      // Stopped: nothing more is handed over, and the audio already handed over still sounds.
      const timer = this.finishTimers.get(index);
      if (timer !== undefined) clearTimeout(timer);
      this.finishTimers.delete(index);
      reporter.finished(index, handed, 'cancelled');
    } else {
      // Played out: its last samples sound `latency_s` from now.
      const timer = setTimeout(() => {
        this.finishTimers.delete(index);
        if (generation === this.attachGeneration) this.reporter?.finished(index, handed, 'played');
      }, this.latency_s * 1000);
      this.finishTimers.set(index, timer);
    }
  }

  private decode(index: number, audio: Uint8Array): Float32Array<ArrayBuffer> {
    const format = this.format;
    if (format === 'mulaw' || format === 'alaw') {
      const table = format === 'mulaw' ? MULAW_TABLE : ALAW_TABLE;
      const out = new Float32Array(audio.length);
      for (let i = 0; i < audio.length; i++) out[i] = table[audio[i] ?? 0] ?? 0;
      return out;
    }

    const width = format === 'pcm_f32le' ? 4 : 2;
    const bytes = this.withRemainder(index, audio, width);
    const count = Math.floor(bytes.length / width);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Float32Array(count);
    if (width === 2) {
      for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true) / 0x8000;
    } else {
      for (let i = 0; i < count; i++) out[i] = view.getFloat32(i * 4, true);
    }
    return out;
  }

  /**
   * Prefixes the incomplete sample that the previous write of the output left,
   * and keeps the incomplete sample at the end of this write for the next one.
   */
  private withRemainder(index: number, audio: Uint8Array, width: number): Uint8Array {
    const previous = this.remainders.get(index);
    let bytes = audio;
    if (previous) {
      bytes = new Uint8Array(previous.length + audio.length);
      bytes.set(previous);
      bytes.set(audio, previous.length);
    }
    const tail = bytes.length % width;
    if (tail) {
      this.remainders.set(index, bytes.slice(bytes.length - tail));
      return bytes.subarray(0, bytes.length - tail);
    }
    this.remainders.delete(index);
    return bytes;
  }
}

/** The linear sample in [-1, 1] of each G.711 μ-law byte. */
const MULAW_TABLE = buildTable((byte) => {
  const u = ~byte & 0xff;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  const magnitude = (((mantissa << 3) + 0x84) << exponent) - 0x84;
  return u & 0x80 ? 0 - magnitude : magnitude; // 0 - 0 is +0
});

/** The linear sample in [-1, 1] of each G.711 A-law byte. */
const ALAW_TABLE = buildTable((byte) => {
  const a = byte ^ 0x55;
  const exponent = (a >> 4) & 0x07;
  const mantissa = a & 0x0f;
  const magnitude = exponent === 0 ? (mantissa << 4) + 8 : ((mantissa << 4) + 0x108) << (exponent - 1);
  return a & 0x80 ? magnitude : -magnitude;
});

function buildTable(decode: (byte: number) => number): Float32Array {
  const table = new Float32Array(256);
  for (let i = 0; i < 256; i++) table[i] = decode(i) / 0x8000;
  return table;
}

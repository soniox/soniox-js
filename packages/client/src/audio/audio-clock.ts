/**
 * The clock of an AudioContext, converted to `performance.now()` time from the
 * messages of its AudioWorklets.
 */

/**
 * How fast the estimate of the offset between the two clocks may grow, in
 * milliseconds per millisecond. The estimate falls at once to a smaller
 * offset, and grows only this fast, so that it follows a drift between the
 * clocks of up to 1000 parts per million, and a burst of late messages moves
 * it by at most 1 millisecond per second of the burst.
 */
const DRIFT_PER_MS = 0.001;

/**
 * A converter from the frames of an AudioContext to `performance.now()` times.
 *
 * A worklet renders the frames of the context in blocks, and can post a
 * message while it renders a block. The message reaches the main thread some
 * time after the worklet rendered the block, never before. The converter
 * observes the frame of the block for each message when the message arrives,
 * and estimates the offset between the two clocks as the smallest offset that
 * it has observed. A message that arrives late, because the main thread was
 * busy, therefore does not change the estimate.
 *
 * The microphone source and the agent player of one context share one
 * converter, so that their times are comparable.
 *
 * @internal
 */
export class AudioClock {
  /** The estimated `performance.now()` time of frame 0, in milliseconds, or `null` before the first observation. */
  private origin: number | null = null;
  /** The `performance.now()` time of the latest observation, in milliseconds. */
  private observedAt = 0;

  /**
   * Creates a converter for a context.
   *
   * @param sampleRate - The sample rate of the context, in Hz.
   */
  constructor(private readonly sampleRate: number) {}

  /**
   * Records that a message, which a worklet posted while it rendered the block
   * that starts at `frame`, has arrived on the main thread.
   *
   * @param frame - The frame of the block, the `currentFrame` of the worklet.
   * @param now - The `performance.now()` time of the arrival, in milliseconds.
   */
  observe(frame: number, now: number = performance.now()): void {
    const origin = now - this.ms(frame);
    this.origin =
      this.origin === null ? origin : Math.min(origin, this.origin + (now - this.observedAt) * DRIFT_PER_MS);
    this.observedAt = now;
  }

  /**
   * Returns the estimated `performance.now()` time of a frame, in milliseconds.
   * Before the first observation, the converter takes the frame for the
   * current time.
   *
   * @param frame - A frame of the context.
   */
  time(frame: number): number {
    return this.origin === null ? performance.now() : this.origin + this.ms(frame);
  }

  private ms(frame: number): number {
    return (frame / this.sampleRate) * 1000;
  }
}

const clocks = new WeakMap<BaseAudioContext, AudioClock>();

/**
 * Returns the converter of a context, and creates the converter on the first
 * call for the context.
 *
 * @internal
 */
export function audioClockOf(context: BaseAudioContext): AudioClock {
  let clock = clocks.get(context);
  if (!clock) {
    clock = new AudioClock(context.sampleRate);
    clocks.set(context, clock);
  }
  return clock;
}

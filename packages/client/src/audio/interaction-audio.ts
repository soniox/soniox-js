/**
 * AudioContext helpers for the audio of interactions in the browser.
 */

import { AudioUnavailableError } from './errors.js';

const DEFAULT_RESUME_TIMEOUT_MS = 1500;

/**
 * Creates the AudioContext for the microphone and the player of an
 * interaction.
 *
 * The application should call this function synchronously in the handler of
 * the user gesture that starts the interaction, before any `await`. Safari
 * starts an AudioContext only from a user gesture.
 *
 * The context runs at the sample rate of the device. The application should
 * use one context for both the microphone and the player: Firefox cancels the
 * echo only of audio that plays in the same graph as the microphone, and a
 * context at another sample rate is another graph. The player resamples
 * Omnio's audio to the sample rate of the context. The application should
 * therefore not set `sampleRate` in `options`.
 *
 * @param options - The options of the AudioContext constructor.
 * @returns The new AudioContext.
 * @throws {@link AudioUnavailableError} If the browser does not support Web Audio.
 */
export function createInteractionAudioContext(options?: AudioContextOptions): AudioContext {
  if (typeof AudioContext === 'undefined') {
    throw new AudioUnavailableError('AudioContext is not available');
  }
  return options ? new AudioContext(options) : new AudioContext();
}

/**
 * The options of {@link resumeAudioContext}.
 */
export type ResumeAudioContextOptions = {
  /**
   * The longest time, in milliseconds, that the function waits for `resume()`
   * before it falls back to the next user gesture.
   *
   * @defaultValue 1500
   */
  timeout_ms?: number | undefined;
  /**
   * The event target that receives the listeners for the user gesture. The
   * function listens for `pointerdown` and `keydown` in the capture phase.
   * Without a target, and outside a browser, the function adds no listeners.
   *
   * @defaultValue globalThis
   */
  target?: EventTarget | undefined;
};

/**
 * The result of {@link resumeAudioContext}.
 */
export type ResumeAudioContextResult = {
  /** Whether the context was in the `running` state when the promise resolved. */
  running: boolean;
  /** Removes the gesture listeners, if any. The application can call this function more than once. */
  dispose(): void;
};

/**
 * Starts an AudioContext, and waits at most `timeout_ms` for it.
 *
 * If the context is in the `running` or `closed` state, the function resolves
 * at once. Otherwise, the function calls `resume()` on the context, and waits
 * until the call settles or `timeout_ms` passes. If the context is still not
 * running, for example because the autoplay policy of the browser requires a
 * user gesture, the function adds `pointerdown` and `keydown` listeners to
 * `target`. Each of these events calls `resume()` again. The function removes
 * the listeners after an event leaves the context in the `running` or
 * `closed` state, or when the application calls `dispose()` on the result.
 *
 * The promise does not reject.
 *
 * @param context - The AudioContext to start.
 * @param options - The timeout and the target of the gesture listeners.
 * @returns Whether the context runs, and a function that removes the gesture
 * listeners.
 */
export async function resumeAudioContext(
  context: AudioContext,
  options: ResumeAudioContextOptions = {}
): Promise<ResumeAudioContextResult> {
  const timeoutMs = options.timeout_ms ?? DEFAULT_RESUME_TIMEOUT_MS;
  const target = options.target ?? (typeof globalThis.addEventListener === 'function' ? globalThis : undefined);
  const noop: ResumeAudioContextResult = { running: context.state === 'running', dispose: () => {} };

  if (context.state === 'running' || context.state === 'closed') return noop;

  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    context.resume().catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);

  // `state` may have changed during the await.
  const state = context.state as AudioContextState;
  if (state === 'running' || state === 'closed' || !target) {
    return { running: state === 'running', dispose: () => {} };
  }

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    target.removeEventListener('pointerdown', wake, true);
    target.removeEventListener('keydown', wake, true);
  };
  const wake = () => {
    if (context.state === 'closed') return dispose();
    void context.resume().then(
      () => {
        if (context.state === 'running' || context.state === 'closed') dispose();
      },
      () => {}
    );
  };
  target.addEventListener('pointerdown', wake, true);
  target.addEventListener('keydown', wake, true);

  return { running: false, dispose };
}

/**
 * Estimates the seconds between the moment the player hands audio to the
 * output and the moment the audio sounds from the speaker.
 *
 * The estimate is the `baseLatency` of the context plus 0.05 seconds for the
 * device, and at most 0.5 seconds. The function does not read
 * `outputLatency`: in Firefox, that getter queries the audio process
 * synchronously and can freeze the tab.
 */
export function estimateOutputLatency(context: BaseAudioContext): number {
  const base = (context as Partial<AudioContext>).baseLatency;
  return Math.min((typeof base === 'number' && base > 0 ? base : 0) + 0.05, 0.5);
}

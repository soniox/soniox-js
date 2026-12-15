/** Signal measurements for the audio that the e2e tests capture. */

/** Amplitude of the `hz` component of `y`, a signal at `rate`. */
export function amplitudeAt(y: ArrayLike<number>, hz: number, rate: number): number {
  let re = 0;
  let im = 0;
  for (let i = 0; i < y.length; i++) {
    re += y[i]! * Math.cos((2 * Math.PI * hz * i) / rate);
    im += y[i]! * Math.sin((2 * Math.PI * hz * i) / rate);
  }
  return (2 * Math.hypot(re, im)) / y.length;
}

export function rms(y: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < y.length; i++) sum += y[i]! * y[i]!;
  return y.length ? Math.sqrt(sum / y.length) : 0;
}

/**
 * The strongest frequency of `y`, a signal at `rate`, between 50 Hz and the Nyquist rate. Each stage scans a longer
 * part of the signal in finer steps around the previous peak: a part of `n` samples resolves about `rate / n` Hz,
 * so a step finer than that on a short part would skip over the peak.
 */
export function dominantFrequency(y: Float32Array, rate: number): number {
  const scan = (part: Float32Array, from: number, to: number, step: number) => {
    let best = from;
    let bestAmplitude = -1;
    for (let hz = Math.max(50, from); hz <= Math.min(rate / 2 - 1, to); hz += step) {
      const a = amplitudeAt(part, hz, rate);
      if (a > bestAmplitude) {
        bestAmplitude = a;
        best = hz;
      }
    }
    return best;
  };
  const coarse = scan(y.subarray(0, Math.round(rate / 50)), 50, rate / 2, 10); // 20 ms, 50 Hz resolution
  const medium = scan(y.subarray(0, Math.round(rate / 2)), coarse - 60, coarse + 60, 1); // 0.5 s, 2 Hz
  return scan(y, medium - 3, medium + 3, 0.1);
}

/** The part of `y` between `from` and `to` seconds. */
export function between(y: Float32Array, rate: number, from: number, to: number): Float32Array {
  return y.subarray(Math.round(from * rate), Math.round(to * rate));
}

/** The index of the first sample whose magnitude reaches `threshold`, or -1. */
export function firstSound(y: ArrayLike<number>, threshold = 0.01): number {
  for (let i = 0; i < y.length; i++) if (Math.abs(y[i]!) >= threshold) return i;
  return -1;
}

/** The index after the last sample whose magnitude reaches `threshold`, or 0. */
export function lastSound(y: ArrayLike<number>, threshold = 0.01): number {
  for (let i = y.length - 1; i >= 0; i--) if (Math.abs(y[i]!) >= threshold) return i + 1;
  return 0;
}

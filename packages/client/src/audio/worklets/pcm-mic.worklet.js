// Microphone encoder: resamples the context's audio to `targetRate` mono
// PCM s16 and posts it in `chunkMs` chunks.
//
// In:  {type: "stop"}  ends the processor
// Out: {pcm: ArrayBuffer (transferred), frame, block}
//      frame = the context frame of the chunk's first sample
//      block = the context frame of the block that posts the chunk (currentFrame)
//
// Resampling uses a windowed-sinc filter evaluated at each output sample's
// position in the input. Its cutoff sits just below the lower of the two
// Nyquist rates, so it removes aliasing when it downsamples (48 kHz or
// 44.1 kHz to 16 kHz) and interpolates cleanly when it upsamples (a Bluetooth
// headset in call mode can run the context at 8 kHz). Any ratio works,
// including non-integer ones.
//
// A render quantum without an input counts as silence, so the chunks keep the pace of the context. Firefox renders
// the source of a microphone track that has ended (a headset unplugged) as no input at all, where Chromium renders
// it as silence.
//
// Embedded into worklets.generated.ts by scripts/embed-worklets.mjs.

// Zero crossings of the sinc on each side of the centre.
const ZERO_CROSSINGS = 10;
// Kernel table entries per input sample of distance.
const TABLE_STEPS = 128;

class SonioxPcmMicProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { targetRate, chunkMs = 40 } = options.processorOptions;
    this.targetRate = targetRate;
    this.chunk = new Int16Array(Math.max(1, Math.round((targetRate * chunkMs) / 1000)));
    this.filled = 0;
    this.frame = 0; // the context frame of the first sample of the chunk being filled

    // Input samples advanced per output sample.
    this.step = sampleRate / targetRate;
    this.same = sampleRate === targetRate;
    // Cutoff, relative to the input's Nyquist rate.
    const cutoff = Math.min(1, targetRate / sampleRate) * 0.95;
    this.cutoff = cutoff;
    // Half the kernel width, in input samples.
    this.half = Math.ceil(ZERO_CROSSINGS / cutoff);
    // Kernel by distance in input samples: cutoff * sinc(cutoff * d) * Blackman window.
    const size = this.half * TABLE_STEPS + 2;
    this.table = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      const d = i / TABLE_STEPS;
      if (d >= this.half) break;
      const x = Math.PI * cutoff * d;
      const sinc = x === 0 ? 1 : Math.sin(x) / x;
      const w = 0.42 + 0.5 * Math.cos((Math.PI * d) / this.half) + 0.08 * Math.cos((2 * Math.PI * d) / this.half);
      this.table[i] = cutoff * sinc * w;
    }

    // Input history: a ring buffer, indexed by absolute input sample number.
    let ring = 1;
    while (ring < 2 * this.half + 256) ring <<= 1;
    this.ring = new Float32Array(ring);
    this.mask = ring - 1;
    this.written = 0;
    // Output samples made so far; the next one sits at outputs * step in the input.
    this.outputs = 0;
    this.pos = 0;

    this.silence = new Float32Array(128);
    this.stopped = false;
    this.port.onmessage = (e) => {
      if (e.data && e.data.type === 'stop') this.stopped = true;
    };
  }

  kernel(d) {
    const a = Math.abs(d) * TABLE_STEPS;
    const i = a | 0;
    const f = a - i;
    return this.table[i] + (this.table[i + 1] - this.table[i]) * f;
  }

  /** Adds an output sample, which sits at `frame` of the context, to the chunk. */
  emit(s, frame) {
    if (this.filled === 0) this.frame = frame;
    s = Math.max(-1, Math.min(1, s));
    this.chunk[this.filled++] = s < 0 ? s * 0x8000 : s * 0x7fff;
    if (this.filled === this.chunk.length) {
      const pcm = this.chunk.slice().buffer;
      this.port.postMessage({ pcm, frame: this.frame, block: currentFrame }, [pcm]);
      this.filled = 0;
    }
  }

  process(inputs) {
    if (this.stopped) return false;
    const input = (inputs[0] && inputs[0][0]) || this.silence;

    if (this.same) {
      for (let i = 0; i < input.length; i++) this.emit(input[i], currentFrame + i);
      return true;
    }

    const ring = this.ring;
    const mask = this.mask;
    const half = this.half;
    // The context frame of input sample 0, as if the input had never paused.
    const origin = currentFrame - this.written;
    for (let i = 0; i < input.length; i++) {
      ring[this.written & mask] = input[i];
      this.written++;
      // Output every sample whose kernel reaches no further than the newest input.
      while (this.pos + half <= this.written - 1) {
        const centre = Math.floor(this.pos);
        let sum = 0;
        for (let j = centre - half + 1; j <= centre + half; j++) {
          if (j < 0) continue;
          sum += ring[j & mask] * this.kernel(this.pos - j);
        }
        this.emit(sum, origin + Math.round(this.pos));
        this.outputs++;
        this.pos = this.outputs * this.step;
      }
    }
    return true;
  }
}

registerProcessor('soniox-pcm-mic', SonioxPcmMicProcessor);

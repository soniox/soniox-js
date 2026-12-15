// Agent audio player. Plays Omnio's outputs in order, resampling them from
// `sourceRate` to the context's rate, and reports per output how much of it
// went to the output. It runs in the same AudioContext as the microphone, so
// the browser's echo canceller hears what it plays.
//
// In:  {type:"start"|"end"|"cancel", index}  {type:"audio", index, samples: Float32Array}
//      A cancel fades the playing output out over `fadeSeconds`, then finishes it; it drops any
//      other output at once.
// Out: {type:"position", index, played, done, cancelled}  played = source samples handed to the output
//      {type:"rec", samples: Float32Array, frame, block}
//                                              everything played, silence included, at sourceRate;
//                                              frame = the context frame at which the first sample went
//                                              to the output, block = currentFrame when posted
//
// Resampling: to a context at `sourceRate` or faster (44.1 and 48 kHz), the player interpolates linearly; its images
// land above the source's Nyquist rate. To a slower context (a Bluetooth headset in call mode runs it at 8 or
// 16 kHz), it uses a windowed-sinc filter with its cutoff just below the context's Nyquist rate, as the microphone
// worklet does, so that the source's audio above that rate does not fold back into the speech band.
//
// Embedded into worklets.generated.ts by scripts/embed-worklets.mjs.

// Zero crossings of the sinc on each side of the centre.
const ZERO_CROSSINGS = 10;
// Kernel table entries per source sample of distance.
const TABLE_STEPS = 128;

class SonioxAgentPlayerProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { sourceRate, prerollSeconds = 0.3, fadeSeconds = 0 } = options.processorOptions;
    this.step = sourceRate / sampleRate; // source samples per output frame
    // The filter, when the player downsamples: half its width in source samples, and its kernel by distance.
    this.half = 0;
    if (sampleRate < sourceRate) {
      const cutoff = (sampleRate / sourceRate) * 0.95; // relative to the source's Nyquist rate
      this.half = Math.ceil(ZERO_CROSSINGS / cutoff);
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
    }
    // Source samples after the read position that an output frame needs.
    this.ahead = this.half || 1;
    // Buffer a little before starting an output, so playback does not stutter.
    this.preroll = Math.round(sourceRate * prerollSeconds);
    // A cancelled output that is playing fades out over this many output frames.
    this.fadeFrames = Math.max(0, Math.round(sampleRate * fadeSeconds));
    this.reportEvery = Math.round(sampleRate / 4);
    this.queue = []; // outputs in order, see entry()
    this.finished = new Map(); // index -> samples played, for a cancel that arrives late
    this.sinceReport = 0;
    this.rec = new Float32Array(Math.round(sourceRate / 4));
    this.recFilled = 0;
    this.recFrame = 0; // the context frame of the first sample in `rec`
    this.silence = 0; // fraction of a source sample of silence not yet recorded
    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  entry(index) {
    let m = this.queue.find((q) => q.index === index);
    if (!m && !this.finished.has(index)) {
      // chunks hold source samples from `base` on; `pos` is the fractional read position.
      m = { index, chunks: [], base: 0, total: 0, pos: 0, started: false, ended: false };
      this.queue.push(m);
    }
    return m;
  }

  played(m) {
    return Math.min(Math.floor(m.pos), m.total);
  }

  finish(m, cancelled) {
    this.finished.set(m.index, this.played(m));
    this.port.postMessage({ type: 'position', index: m.index, played: this.played(m), done: true, cancelled });
  }

  onMessage(msg) {
    if (msg.type === 'cancel') {
      const i = this.queue.findIndex((q) => q.index === msg.index);
      if (i >= 0) {
        const m = this.queue[i];
        if (m.cancelled) return; // already fading out
        if (i === 0 && m.started && this.fadeFrames > 0) {
          // Playing: fade out what is buffered, then finish (in process()). No more audio is taken.
          m.cancelled = true;
          m.ended = true;
          m.fade = this.fadeFrames;
          return;
        }
        this.finish(this.queue.splice(i, 1)[0], true);
      } else {
        const played = this.finished.get(msg.index) ?? 0;
        this.finished.set(msg.index, played);
        this.port.postMessage({ type: 'position', index: msg.index, played, done: true, cancelled: true });
      }
      return;
    }
    const m = this.entry(msg.index);
    if (!m) return;
    if (m.cancelled) return;
    if (msg.type === 'audio') {
      m.chunks.push(msg.samples);
      m.total += msg.samples.length;
    } else if (msg.type === 'end') {
      m.ended = true;
    }
  }

  /** Source sample k of output m (k >= m.base), or undefined if it has not arrived. */
  sample(m, k) {
    let start = m.base;
    for (const chunk of m.chunks) {
      if (k < start + chunk.length) return chunk[k - start];
      start += chunk.length;
    }
    return undefined;
  }

  kernel(d) {
    const a = Math.abs(d) * TABLE_STEPS;
    const i = a | 0;
    const f = a - i;
    return this.table[i] + (this.table[i + 1] - this.table[i]) * f;
  }

  /** The filtered value of output m at its read position. The audio before its start and after its end is silence. */
  filtered(m) {
    const centre = Math.floor(m.pos);
    let sum = 0;
    for (let j = Math.max(0, centre - this.half + 1); j <= centre + this.half && j < m.total; j++) {
      sum += this.sample(m, j) * this.kernel(m.pos - j);
    }
    return sum;
  }

  /** Records a source sample that went to the output at the context frame `frame`. */
  record(value, frame) {
    if (this.recFilled === 0) this.recFrame = Math.round(frame);
    this.rec[this.recFilled++] = value;
    if (this.recFilled === this.rec.length) {
      this.port.postMessage({ type: 'rec', samples: this.rec.slice(), frame: this.recFrame, block: currentFrame });
      this.recFilled = 0;
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    if (!out) return true;
    let i = 0;
    while (i < out.length && this.queue.length) {
      const m = this.queue[0];
      if (!m.started) {
        if (m.total < this.preroll && !m.ended) break;
        m.started = true;
      }
      let gain = 1;
      if (m.cancelled) {
        if (m.fade <= 0) {
          this.queue.shift();
          this.finish(m, true);
          continue;
        }
        // Raised-cosine fade from 1 to 0, one step per output frame.
        gain = 0.5 * (1 + Math.cos(Math.PI * (1 - m.fade / this.fadeFrames)));
        m.fade--;
      }
      const k = Math.floor(m.pos);
      // Keep the source samples that the filter still reaches back to.
      const oldest = this.half ? k - this.half + 1 : k;
      while (m.chunks.length && oldest >= m.base + m.chunks[0].length) {
        m.base += m.chunks[0].length;
        m.chunks.shift();
      }
      if (k >= m.total) {
        if (m.ended) {
          // Played out, or out of audio during a fade.
          this.queue.shift();
          this.finish(m, m.cancelled === true);
          continue;
        }
        break; // waiting for more audio of this output
      }
      if (k + this.ahead >= m.total && !m.ended) break; // waiting for the audio that this frame reaches ahead to
      let value;
      if (this.half) {
        value = this.filtered(m);
      } else {
        const a = this.sample(m, k);
        const b = k + 1 < m.total ? this.sample(m, k + 1) : a;
        value = a + (b - a) * (m.pos - k);
      }
      out[i++] = value * gain;
      m.pos += this.step;
      for (let r = k; r < Math.floor(m.pos); r++) this.record((this.sample(m, r) ?? 0) * gain, currentFrame + i - 1);
    }

    // The rest of the block is silence; keep the recording continuous.
    this.silence += (out.length - i) * this.step;
    while (this.silence >= 1) {
      // The silence ends with the block: this sample starts `silence` source samples before its end.
      this.record(0, currentFrame + out.length - this.silence / this.step);
      this.silence -= 1;
    }

    this.sinceReport += out.length;
    if (this.sinceReport >= this.reportEvery) {
      this.sinceReport = 0;
      const m = this.queue[0];
      if (m && m.pos > 0) {
        this.port.postMessage({ type: 'position', index: m.index, played: this.played(m), done: false });
      }
    }
    return true;
  }
}

registerProcessor('soniox-agent-player', SonioxAgentPlayerProcessor);

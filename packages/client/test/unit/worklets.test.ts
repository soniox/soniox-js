/**
 * @jest-environment node
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

import { AGENT_PLAYER_WORKLET_SOURCE, PCM_MIC_WORKLET_SOURCE } from '../../src/audio/worklets/worklets.generated';

const WORKLET_DIR = join(__dirname, '../../src/audio/worklets');
const BLOCK = 128;

/** Evaluate a worklet source in a fresh context, as an AudioWorkletGlobalScope would, and construct its processor. */
function loadProcessor(source: string, name: string, sampleRate: number, processorOptions: Record<string, unknown>) {
  const registered = new Map<string, new (options: unknown) => any>();
  class AudioWorkletProcessor {
    port = {
      posted: [] as any[],
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage(message: unknown) {
        this.posted.push(message);
      },
    };
  }
  const context = vm.createContext({
    AudioWorkletProcessor,
    registerProcessor: (n: string, ctor: new (options: unknown) => any) => registered.set(n, ctor),
    sampleRate,
    currentFrame: 0,
  });
  vm.runInContext(source, context);
  const Processor = registered.get(name);
  if (!Processor) throw new Error(`${name} was not registered`);
  const processor = new Processor({ processorOptions });
  return {
    processor,
    posted: processor.port.posted as any[],
    send: (data: unknown) => processor.port.onmessage({ data }),
    /** Renders one block, as the audio thread would: `currentFrame` is the block's first frame, and then moves on. */
    render: (inputs: unknown, outputs?: unknown) => {
      const ok = processor.process(inputs, outputs);
      context.currentFrame += BLOCK;
      return ok;
    },
  };
}

describe('embedded worklet sources', () => {
  it.each([
    ['pcm-mic.worklet.js', PCM_MIC_WORKLET_SOURCE],
    ['agent-player.worklet.js', AGENT_PLAYER_WORKLET_SOURCE],
  ])('%s matches worklets.generated.ts (run npm run generate:worklets)', (file, embedded) => {
    expect(embedded).toBe(readFileSync(join(WORKLET_DIR, file), 'utf8'));
  });
});

describe('soniox-pcm-mic processor', () => {
  function mic(sampleRate: number, processorOptions: Record<string, unknown>) {
    const m = loadProcessor(PCM_MIC_WORKLET_SOURCE, 'soniox-pcm-mic', sampleRate, processorOptions);
    const feed = (value: number | ((frame: number) => number), blocks: number) => {
      let frame = 0;
      for (let b = 0; b < blocks; b++) {
        const input = new Float32Array(BLOCK);
        for (let i = 0; i < BLOCK; i++, frame++) input[i] = typeof value === 'number' ? value : value(frame);
        expect(m.render([[input]])).toBe(true);
      }
    };
    const chunks = () => m.posted.map((message: { pcm: ArrayBuffer }) => Array.from(new Int16Array(message.pcm)));
    return { ...m, feed, chunks };
  }

  /** Output samples, as floats, after the filter has warmed up. */
  const settled = (m: ReturnType<typeof mic>) =>
    m
      .chunks()
      .flat()
      .slice(200)
      .map((v) => v / 0x8000);
  const tone =
    (rate: number, hz: number, amplitude = 0.5) =>
    (frame: number) =>
      amplitude * Math.sin((2 * Math.PI * hz * frame) / rate);
  /** Amplitude of `hz` in `y` (a 16 kHz signal), and the power left over, relative to the tone, in dB. */
  function analyse(y: number[], hz: number) {
    let re = 0;
    let im = 0;
    let power = 0;
    y.forEach((v, i) => {
      re += v * Math.cos((2 * Math.PI * hz * i) / 16000);
      im += v * Math.sin((2 * Math.PI * hz * i) / 16000);
      power += v * v;
    });
    const amplitude = (2 * Math.hypot(re, im)) / y.length;
    const signal = (amplitude * amplitude) / 2;
    return { amplitude, spurious_db: 10 * Math.log10(Math.max(power / y.length - signal, 1e-12) / signal) };
  }

  it('resamples 48 kHz to 16 kHz and posts 40 ms chunks', () => {
    const m = mic(48000, { targetRate: 16000 });
    m.feed(0.5, 30);
    const chunks = m.chunks();
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks[0]).toHaveLength(640);
    for (const v of chunks[0]!.slice(100)) expect(Math.abs(v - 16383)).toBeLessThanOrEqual(2);
  });

  it.each([48000, 44100, 24000, 8000])('keeps speech-band tones clean from a %i Hz context', (rate) => {
    for (const hz of [300, 1000, 3000].concat(rate > 16000 ? [6000] : [])) {
      const m = mic(rate, { targetRate: 16000 });
      m.feed(tone(rate, hz), Math.ceil(rate / BLOCK / 2)); // half a second
      const { amplitude, spurious_db } = analyse(settled(m), hz);
      expect(amplitude).toBeGreaterThan(0.5 * 0.94);
      expect(amplitude).toBeLessThan(0.5 * 1.06);
      expect(spurious_db).toBeLessThan(-60);
    }
  });

  it('removes audio above 8 kHz instead of folding it into the speech band', () => {
    const m = mic(48000, { targetRate: 16000 });
    m.feed(tone(48000, 10000), 190);
    const y = settled(m);
    const rms = Math.sqrt(y.reduce((sum, v) => sum + v * v, 0) / y.length);
    expect(rms).toBeLessThan(0.001);
  });

  it.each([44100, 24000, 8000])('keeps the output rate exact from a %i Hz context', (rate) => {
    const m = mic(rate, { targetRate: 16000 });
    const blocks = Math.ceil((rate * 2) / BLOCK); // about 2 s
    m.feed(0.1, blocks);
    const produced = m.posted.length * 640 + (m.processor.filled as number);
    const expected = (blocks * BLOCK * 16000) / rate;
    // Only the filter's look-ahead (a few ms) is still pending.
    expect(produced).toBeLessThanOrEqual(Math.ceil(expected));
    expect(produced).toBeGreaterThan(expected - 0.004 * 16000);
  });

  it('honours chunkMs and clips to the PCM s16 range', () => {
    const m = mic(16000, { targetRate: 16000, chunkMs: 20 });
    m.feed(2, 3); // 384 samples
    m.feed(-2, 2); // 256 samples
    const chunks = m.chunks();
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toHaveLength(320);
    expect(chunks[0]).toEqual(new Array(320).fill(32767));
    expect(chunks[1]!.slice(0, 64)).toEqual(new Array(64).fill(32767));
    expect(chunks[1]!.slice(64)).toEqual(new Array(256).fill(-32768));
  });

  it('posts the context frame of each chunk and of the block that posts it', () => {
    const m = mic(48000, { targetRate: 16000 });
    m.feed(0.5, 31); // 3968 frames: two 40 ms chunks of 1920 frames
    expect(m.posted.map(({ frame, block }) => ({ frame, block }))).toEqual([
      // The filter looks 32 input frames ahead of the chunk's last sample (1917 and 3837), so each chunk completes
      // with input frame 1949 in the block from 1920, and 3869 in the block from 3840.
      { frame: 0, block: 1920 },
      { frame: 1920, block: 3840 },
    ]);
  });

  it.each([48000, 44100, 24000, 16000, 8000])('times chunks to the nearest context frame at %i Hz', (rate) => {
    const m = mic(rate, { targetRate: 16000 });
    m.feed(0.1, Math.ceil(rate / BLOCK)); // about 1 s
    expect(m.posted.length).toBeGreaterThan(20);
    m.posted.forEach(({ frame }, i) => expect(frame).toBe(Math.round((i * 640 * rate) / 16000)));
  });

  it.each([48000, 16000, 8000])(
    'streams silence at the pace of a %i Hz context while it has no input (an ended track in Firefox)',
    (rate) => {
      const m = mic(rate, { targetRate: 16000 });
      const blocks = (seconds: number) => Math.round((rate * seconds) / BLOCK);
      m.feed(0.1, blocks(0.25));
      const before = m.posted.length;
      // No input for half a second: an input without channels, then no input at all.
      for (let b = 0; b < blocks(0.25); b++) m.render([[]]);
      for (let b = 0; b < blocks(0.25); b++) m.render([]);
      m.feed(0.1, blocks(0.25));
      // The chunks go on, one every 40 ms of the context, through the gap.
      m.posted.forEach(({ frame }, i) => expect(frame).toBe(Math.round((i * 640 * rate) / 16000)));
      expect(m.posted.length).toBeGreaterThanOrEqual(Math.floor((0.75 * 16000) / 640) - 1);
      // The middle of the gap is silent.
      const gap = m
        .chunks()
        .slice(before + 2, before + 10)
        .flat();
      expect(gap.length).toBeGreaterThan(0);
      expect(gap.every((v) => v === 0)).toBe(true);
    }
  );

  it('ends when the main thread sends stop', () => {
    const m = mic(48000, { targetRate: 16000 });
    m.send({ type: 'stop' });
    expect(m.processor.process([[new Float32Array(BLOCK)]])).toBe(false);
    expect(m.posted).toHaveLength(0);
  });
});

describe('soniox-agent-player processor', () => {
  const CONTEXT_RATE = 48000;
  const SOURCE_RATE = 24000;

  function player(prerollSeconds = 0.2, fadeSeconds?: number) {
    const p = loadProcessor(AGENT_PLAYER_WORKLET_SOURCE, 'soniox-agent-player', CONTEXT_RATE, {
      sourceRate: SOURCE_RATE,
      prerollSeconds,
      ...(fadeSeconds !== undefined && { fadeSeconds }),
    });
    const output: number[] = [];
    const run = (blocks: number) => {
      for (let b = 0; b < blocks; b++) {
        const out = new Float32Array(BLOCK);
        expect(p.render([], [[out]])).toBe(true);
        output.push(...out);
      }
    };
    const positions = () => p.posted.filter((m) => m.type === 'position');
    const recs = () => p.posted.filter((m) => m.type === 'rec');
    const audio = (index: number, samples: number[] | Float32Array) =>
      p.send({ type: 'audio', index, samples: Float32Array.from(samples) });
    return { ...p, run, output, positions, recs, audio };
  }

  const ramp = (n: number, scale = n) => Array.from({ length: n }, (_, k) => k / scale);

  it('waits for the preroll before starting an output', () => {
    const p = player(0.2); // 4800 source samples
    p.send({ type: 'start', index: 0 });
    p.audio(0, new Array(4000).fill(0.5));
    p.run(4);
    expect(p.output.every((v) => v === 0)).toBe(true);
    p.audio(0, new Array(800).fill(0.5));
    p.run(1);
    expect(p.output.slice(-BLOCK).every((v) => v === 0.5)).toBe(true);
  });

  it('starts an output shorter than the preroll once it has ended', () => {
    const p = player(0.2);
    p.send({ type: 'start', index: 0 });
    p.audio(0, new Array(100).fill(0.25));
    p.run(1);
    expect(p.output.every((v) => v === 0)).toBe(true);
    p.send({ type: 'end', index: 0 });
    p.run(2);
    expect(p.output.filter((v) => v === 0.25)).toHaveLength(200);
    expect(p.positions()).toEqual([{ type: 'position', index: 0, played: 100, done: true, cancelled: false }]);
  });

  it('resamples linearly to the context rate and reports the output finished', () => {
    const p = player(0);
    p.send({ type: 'start', index: 0 });
    p.audio(0, ramp(2400, 4800));
    p.send({ type: 'end', index: 0 });
    p.run(40); // 5120 frames; the output takes 4800
    const played = p.output.slice(0, 4800);
    // Frame j reads source position j/2: halfway frames interpolate between neighbours.
    expect(played[0]).toBeCloseTo(0);
    expect(played[1]).toBeCloseTo(0.5 / 4800);
    expect(played[2]).toBeCloseTo(1 / 4800);
    expect(played[4799]).toBeCloseTo(2399 / 4800); // the last sample holds
    expect(p.output.slice(4800).every((v) => v === 0)).toBe(true);
    expect(p.positions()).toEqual([{ type: 'position', index: 0, played: 2400, done: true, cancelled: false }]);
  });

  it('plays outputs in order', () => {
    const p = player(0);
    p.send({ type: 'start', index: 0 });
    p.send({ type: 'start', index: 1 });
    p.audio(1, new Array(64).fill(-0.5));
    p.audio(0, new Array(64).fill(0.5));
    p.send({ type: 'end', index: 0 });
    p.send({ type: 'end', index: 1 });
    p.run(3);
    expect(p.output.slice(0, 128).every((v) => v === 0.5)).toBe(true);
    expect(p.output.slice(128, 256).every((v) => v === -0.5)).toBe(true);
    expect(p.positions().map((m) => [m.index, m.played, m.done])).toEqual([
      [0, 64, true],
      [1, 64, true],
    ]);
  });

  it('reports progress about every 250 ms of output', () => {
    const p = player(0);
    p.send({ type: 'start', index: 0 });
    p.audio(0, new Array(SOURCE_RATE).fill(0.1));
    p.run(93);
    expect(p.positions()).toHaveLength(0);
    p.run(1); // 94 blocks = 12032 frames >= 12000
    expect(p.positions()).toEqual([{ type: 'position', index: 0, played: (94 * BLOCK) / 2, done: false }]);
    p.run(94);
    expect(p.positions().map((m) => m.played)).toEqual([6016, 12032]);
  });

  it('does not report progress while nothing plays', () => {
    const p = player(0.2);
    p.run(200);
    p.send({ type: 'start', index: 0 });
    p.audio(0, [0.1]); // below the preroll
    p.run(200);
    expect(p.positions()).toHaveLength(0);
  });

  it('cancels with the amount handed over and ignores later audio for that output', () => {
    const p = player(0);
    p.send({ type: 'start', index: 0 });
    p.audio(0, new Array(4800).fill(0.5));
    p.run(10); // 1280 frames = 640 source samples
    p.send({ type: 'cancel', index: 0 });
    expect(p.positions()).toEqual([{ type: 'position', index: 0, played: 640, done: true, cancelled: true }]);
    p.audio(0, new Array(4800).fill(0.5));
    p.send({ type: 'end', index: 0 });
    p.run(10);
    expect(p.output.slice(1280).every((v) => v === 0)).toBe(true);
    expect(p.positions()).toHaveLength(1);
  });

  describe('fade on cancel', () => {
    const FADE = 0.01; // 480 frames at 48 kHz = 240 source samples

    it('fades a playing output out over fadeSeconds, then reports it with the faded audio', () => {
      const p = player(0, FADE);
      p.send({ type: 'start', index: 0 });
      p.audio(0, new Array(24000).fill(0.5));
      p.run(10); // 1280 frames = 640 source samples
      p.send({ type: 'cancel', index: 0 });
      expect(p.positions()).toEqual([]); // not before the fade ends
      p.run(10);
      const fade = p.output.slice(1280, 1280 + 480);
      expect(fade[0]).toBeCloseTo(0.5);
      expect(fade.every((v, i) => i === 0 || v <= fade[i - 1]!)).toBe(true);
      expect(fade[479]).toBeLessThan(0.001);
      expect(fade[479]).toBeGreaterThan(0);
      expect(p.output.slice(1280 + 480).every((v) => v === 0)).toBe(true);
      expect(p.positions()).toEqual([{ type: 'position', index: 0, played: 640 + 240, done: true, cancelled: true }]);
    });

    it('records the faded samples in the played-audio tap', () => {
      const p = player(0, FADE);
      p.send({ type: 'start', index: 0 });
      p.audio(0, new Array(24000).fill(0.5));
      p.run(10);
      p.send({ type: 'cancel', index: 0 });
      p.run(100); // 12800 frames in all: one rec chunk of 6000 source samples
      const rec = Array.from(p.recs()[0]!.samples as Float32Array);
      expect(rec.slice(0, 640).every((v) => v === 0.5)).toBe(true);
      expect(rec[640]).toBeCloseTo(0.5);
      expect(rec[640 + 239]).toBeLessThan(0.01);
      expect(rec.slice(640 + 240).every((v) => v === 0)).toBe(true);
    });

    it('takes no more audio for an output that fades, and ignores a second cancel', () => {
      const p = player(0, FADE);
      p.send({ type: 'start', index: 0 });
      p.audio(0, new Array(4800).fill(0.5));
      p.run(10);
      p.send({ type: 'cancel', index: 0 });
      p.audio(0, new Array(48000).fill(0.5));
      p.send({ type: 'cancel', index: 0 });
      p.run(20);
      expect(p.positions()).toEqual([{ type: 'position', index: 0, played: 880, done: true, cancelled: true }]);
      expect(p.output.slice(1280 + 480).every((v) => v === 0)).toBe(true);
    });

    it('ends the fade early when the output runs out of audio', () => {
      const p = player(0, FADE);
      p.send({ type: 'start', index: 0 });
      p.audio(0, new Array(700).fill(0.5));
      p.run(10); // 640 of 700 source samples played
      p.send({ type: 'cancel', index: 0 });
      p.run(10);
      expect(p.positions()).toEqual([{ type: 'position', index: 0, played: 700, done: true, cancelled: true }]);
    });

    it('drops an output that has not started at once, without a fade', () => {
      const p = player(0.5, FADE);
      p.send({ type: 'start', index: 0 });
      p.audio(0, new Array(1000).fill(0.5)); // under the preroll
      p.run(2);
      p.send({ type: 'cancel', index: 0 });
      expect(p.positions()).toEqual([{ type: 'position', index: 0, played: 0, done: true, cancelled: true }]);
    });

    it('plays the next output after the fade', () => {
      const p = player(0, FADE);
      p.send({ type: 'start', index: 0 });
      p.audio(0, new Array(24000).fill(0.5));
      p.send({ type: 'start', index: 1 });
      p.audio(1, new Array(2400).fill(0.25));
      p.send({ type: 'end', index: 1 });
      p.run(10);
      p.send({ type: 'cancel', index: 0 });
      p.run(20);
      expect(p.output.slice(1280 + 480, 1280 + 480 + 4800).every((v) => v === 0.25)).toBe(true);
    });
  });

  it('answers a late cancel with the final amount of a finished output', () => {
    const p = player(0);
    p.send({ type: 'start', index: 3 });
    p.audio(3, new Array(100).fill(0.5));
    p.send({ type: 'end', index: 3 });
    p.run(3);
    p.send({ type: 'cancel', index: 3 });
    expect(p.positions()).toEqual([
      { type: 'position', index: 3, played: 100, done: true, cancelled: false },
      { type: 'position', index: 3, played: 100, done: true, cancelled: true },
    ]);
  });

  it('answers a cancel for an output it never saw with 0 and ignores its audio', () => {
    const p = player(0);
    p.send({ type: 'cancel', index: 7 });
    expect(p.positions()).toEqual([{ type: 'position', index: 7, played: 0, done: true, cancelled: true }]);
    p.send({ type: 'start', index: 7 });
    p.audio(7, new Array(500).fill(0.5));
    p.send({ type: 'end', index: 7 });
    p.run(10);
    expect(p.output.every((v) => v === 0)).toBe(true);
    expect(p.positions()).toHaveLength(1);
  });

  it('waits for more audio of an output that has not ended (underrun), then continues', () => {
    const p = player(0);
    p.send({ type: 'start', index: 0 });
    p.audio(0, new Array(32).fill(0.5));
    p.run(1); // 63 frames: the last sample waits for its neighbour
    expect(p.output.filter((v) => v === 0.5)).toHaveLength(62);
    p.audio(0, new Array(32).fill(0.5));
    p.send({ type: 'end', index: 0 });
    p.run(1);
    expect(p.output.filter((v) => v === 0.5)).toHaveLength(128);
    expect(p.positions()).toEqual([{ type: 'position', index: 0, played: 64, done: true, cancelled: false }]);
  });

  it('records everything played at the source rate, silence included', () => {
    const p = player(0);
    p.run(10); // silence first
    p.send({ type: 'start', index: 0 });
    p.audio(0, new Array(2400).fill(0.5));
    p.send({ type: 'end', index: 0 });
    p.run(190); // 200 blocks in all = 25600 frames = 12800 source samples
    const recs = p.recs();
    expect(recs).toHaveLength(2);
    expect(recs.every((r) => r.samples.length === SOURCE_RATE / 4)).toBe(true);
    expect(recs.length * 6000 + (p.processor.recFilled as number)).toBe(12800);
    const recorded = recs.flatMap((r) => Array.from(r.samples as Float32Array));
    expect(recorded.slice(0, 640).every((v) => v === 0)).toBe(true);
    expect(recorded.slice(640, 640 + 2400).every((v) => v === 0.5)).toBe(true);
    expect(recorded.slice(640 + 2400).every((v) => v === 0)).toBe(true);
  });

  it('posts the context frame of each recording chunk, continuous across silence and audio', () => {
    const p = player(0);
    p.run(10);
    p.send({ type: 'start', index: 0 });
    p.audio(0, new Array(2400).fill(0.5));
    p.send({ type: 'end', index: 0 });
    p.run(190);
    // Source sample n goes to the output at frame 2n, silence or not. The worklet posts each chunk from
    // the block in which its last sample went to the output.
    expect(p.recs().map(({ frame, block }) => ({ frame, block }))).toEqual([
      { frame: 0, block: 11904 },
      { frame: 12000, block: 23936 },
    ]);
  });
});

/**
 * The player at the context rates that real devices run: a Bluetooth headset in call mode (HFP) runs the
 * AudioContext at 8 or 16 kHz, some sound cards at 22.05 or 44.1 kHz, and studio interfaces at 96 kHz. Omnio's
 * audio arrives at 24 kHz, so the player upsamples on most devices and downsamples on a headset.
 */
describe('soniox-agent-player processor at other context rates', () => {
  const SOURCE_RATE = 24000;
  const RATES = [8000, 16000, 22050, 44100, 48000, 96000];

  function player(contextRate: number) {
    const p = loadProcessor(AGENT_PLAYER_WORKLET_SOURCE, 'soniox-agent-player', contextRate, {
      sourceRate: SOURCE_RATE,
      prerollSeconds: 0,
    });
    const output: number[] = [];
    const run = (blocks: number) => {
      for (let b = 0; b < blocks; b++) {
        const out = new Float32Array(BLOCK);
        p.render([], [[out]]);
        output.push(...out);
      }
    };
    /** Plays `samples` as output 0 to the end, and a little silence after it. */
    const play = (samples: Float32Array) => {
      p.send({ type: 'start', index: 0 });
      p.send({ type: 'audio', index: 0, samples });
      p.send({ type: 'end', index: 0 });
      run(Math.ceil(((samples.length / SOURCE_RATE) * contextRate) / BLOCK) + 4);
    };
    const positions = () => p.posted.filter((m) => m.type === 'position');
    return { ...p, run, play, output, positions };
  }

  const tone = (hz: number, seconds: number, amplitude = 0.5) =>
    Float32Array.from(
      { length: Math.round(SOURCE_RATE * seconds) },
      (_, k) => amplitude * Math.sin((2 * Math.PI * hz * k) / SOURCE_RATE)
    );
  /** Amplitude of `hz` in `y`, a signal at `rate`. */
  function amplitudeOf(y: number[], hz: number, rate: number) {
    let re = 0;
    let im = 0;
    y.forEach((v, i) => {
      re += v * Math.cos((2 * Math.PI * hz * i) / rate);
      im += v * Math.sin((2 * Math.PI * hz * i) / rate);
    });
    return (2 * Math.hypot(re, im)) / y.length;
  }
  const rms = (y: number[]) => Math.sqrt(y.reduce((sum, v) => sum + v * v, 0) / y.length);

  it.each(RATES)('plays one second of audio in one second of a %i Hz context', (rate) => {
    const p = player(rate);
    p.play(new Float32Array(SOURCE_RATE).fill(0.5));
    // The end of the step: the last frame at half its level or more. A filter rings around the step, so the
    // frames do not all equal 0.5, but its middle stays in place.
    let sounding = p.output.length;
    while (sounding > 0 && p.output[sounding - 1]! < 0.25) sounding--;
    expect(Math.abs(sounding - rate)).toBeLessThanOrEqual(Math.ceil(rate / SOURCE_RATE) + 1);
    expect(p.positions().at(-1)).toEqual({
      type: 'position',
      index: 0,
      played: SOURCE_RATE,
      done: true,
      cancelled: false,
    });
  });

  it.each(RATES)('keeps a speech-band tone at its level in a %i Hz context', (rate) => {
    for (const hz of [300, 1000, 3000]) {
      const p = player(rate);
      p.play(tone(hz, 0.5));
      // The middle of the output, away from its start and end.
      const y = p.output.slice(Math.round(rate * 0.1), Math.round(rate * 0.4));
      expect(amplitudeOf(y, hz, rate)).toBeGreaterThan(0.5 * 0.94);
      expect(amplitudeOf(y, hz, rate)).toBeLessThan(0.5 * 1.06);
    }
  });

  it.each(RATES)('reports exact positions, about every 250 ms, in a %i Hz context', (rate) => {
    const p = player(rate);
    p.send({ type: 'start', index: 0 });
    p.send({ type: 'audio', index: 0, samples: new Float32Array(SOURCE_RATE * 2).fill(0.1) });
    const reports: { played: number; frames: number }[] = [];
    for (let b = 1; b <= Math.ceil(rate / BLOCK); b++) {
      p.run(1);
      for (const m of p.positions().slice(reports.length)) reports.push({ played: m.played, frames: b * BLOCK });
    }
    expect(reports.length).toBeGreaterThanOrEqual(3);
    for (const [i, { played, frames }] of reports.entries()) {
      // What the context has played by the end of the block, in source samples.
      expect(played).toBe(Math.floor((frames * SOURCE_RATE) / rate));
      // The first block boundary at or after each 250 ms.
      if (i > 0) expect(frames - reports[i - 1]!.frames).toBe(Math.ceil(Math.round(rate / 4) / BLOCK) * BLOCK);
    }
  });

  it.each(RATES)('times the played-audio tap by the frames of a %i Hz context', (rate) => {
    const p = player(rate);
    p.play(tone(1000, 2));
    const recs = p.posted.filter((m) => m.type === 'rec');
    expect(recs.length).toBeGreaterThanOrEqual(7);
    // Each tap chunk holds 250 ms of source samples, so it starts 250 ms of context frames after the previous one.
    // The tap stamps a source sample with the frame where the player moves past it, which is up to one source
    // sample (rate / 24000 frames) after the frame where it started to sound.
    const slack = Math.max(1, Math.ceil(rate / SOURCE_RATE));
    recs.forEach(({ frame }, i) => expect(Math.abs(frame - (i * rate) / 4)).toBeLessThanOrEqual(slack));
  });

  // Below 24 kHz the player filters, so the source's audio above the context's Nyquist rate does not fold back
  // into the speech band, which a Bluetooth headset in call mode would play as tones between 0 and 4 kHz.
  it.each([
    [8000, 6000],
    [16000, 10000],
  ])(
    'removes source audio above the Nyquist rate of a %i Hz context (a %i Hz tone) instead of folding it',
    (rate, hz) => {
      const p = player(rate);
      p.play(tone(hz, 0.5));
      const y = p.output.slice(Math.round(rate * 0.1), Math.round(rate * 0.4));
      // -40 dB below the 0.5 tone, as the mic worklet achieves.
      expect(rms(y)).toBeLessThan(0.5 * 0.01);
    }
  );

  it('attenuates what folds at 22.05 kHz, where only 11-12 kHz can fold, to above 10 kHz', () => {
    // An 11.5 kHz tone sits in the filter's transition band (its cutoff is at 0.95 of 11.025 kHz), so it is only
    // attenuated, by about 17 dB. Whatever folds at this rate lands above 10 kHz, outside the speech band.
    const p = player(22050);
    p.play(tone(11500, 0.5));
    const y = p.output.slice(Math.round(22050 * 0.1), Math.round(22050 * 0.4));
    expect(rms(y)).toBeLessThan(0.5 * 0.2);
  });
});

import { AgentAudioPlayer } from '../../src/audio/agent-player';
import { AudioUnavailableError } from '../../src/audio/errors';
import { MockAudioContext, MockAudioWorkletNode, MockGainNode, installWebAudio, playedChunk } from '../utils/web-audio';

function reporter() {
  return { progress: jest.fn(), finished: jest.fn() };
}

function s16(values: number[]): Uint8Array {
  return new Uint8Array(Int16Array.from(values).buffer);
}

describe('AgentAudioPlayer', () => {
  let restore: () => void;
  let ctx: MockAudioContext;

  beforeEach(() => {
    restore = installWebAudio();
    ctx = new MockAudioContext();
  });

  afterEach(() => {
    restore();
    jest.useRealTimers();
  });

  function lastNode(): MockAudioWorkletNode {
    const node = MockAudioWorkletNode.instances.at(-1);
    if (!node) throw new Error('no worklet node');
    return node;
  }

  /** Commands posted to the worklet, without transfer lists. */
  function commands(node = lastNode()) {
    return node.port.sent.map((s) => s.message);
  }

  async function attached(format = 'pcm_s16le', options = {}) {
    const player = new AgentAudioPlayer(ctx.asAudioContext(), options);
    const r = reporter();
    await player.attach(r, { format: format as any, sample_rate: 24000 });
    return { player, r, node: lastNode() };
  }

  describe('attach', () => {
    it.each(['wav', 'mp3', 'opus', 'aac', 'flac'])('rejects the encoded format %s', async (format) => {
      const player = new AgentAudioPlayer(ctx.asAudioContext());
      await expect(player.attach(reporter(), { format: format as any, sample_rate: 24000 })).rejects.toThrow(
        AudioUnavailableError
      );
      expect(ctx.audioWorklet.addModule).not.toHaveBeenCalled();
    });

    it('creates the player worklet through a gain into the destination', async () => {
      const { node } = await attached('pcm_s16le', { preroll_s: 0.5 });
      expect(node.name).toBe('soniox-agent-player');
      expect(node.options).toMatchObject({
        numberOfInputs: 0,
        outputChannelCount: [1],
        processorOptions: { sourceRate: 24000, prerollSeconds: 0.5 },
      });
      const gain = node.connections[0] as MockGainNode;
      expect(gain).toBeInstanceOf(MockGainNode);
      expect(gain.gain.value).toBe(1);
      expect(gain.connections).toEqual([ctx.destination]);
    });

    it('defaults the preroll to 0.3 s and the cancel fade to 0.1 s', async () => {
      const { node } = await attached();
      expect(node.options.processorOptions).toEqual({ sourceRate: 24000, prerollSeconds: 0.3, fadeSeconds: 0.1 });
    });

    it('passes cancel_fade_s to the worklet, 0 included', async () => {
      const { node } = await attached('pcm_s16le', { cancel_fade_s: 0 });
      expect(node.options.processorOptions).toMatchObject({ fadeSeconds: 0 });
    });

    it.each([-0.1, Number.NaN, Number.POSITIVE_INFINITY])('rejects cancel_fade_s %p', (value) => {
      expect(() => new AgentAudioPlayer(ctx.asAudioContext(), { cancel_fade_s: value })).toThrow(RangeError);
    });

    it('loads the worklet from worklet_url when given', async () => {
      await attached('pcm_s16le', { worklet_url: '/player.js' });
      expect(ctx.modules).toEqual(['/player.js']);
    });

    it('sends commands issued while the worklet loads once it is ready', async () => {
      const player = new AgentAudioPlayer(ctx.asAudioContext());
      const attaching = player.attach(reporter(), { format: 'pcm_s16le', sample_rate: 24000 });
      player.start(0);
      player.write(0, s16([0, 16384]));
      player.end(0);
      await attaching;
      expect(commands().map((c) => c.type)).toEqual(['start', 'audio', 'end']);
    });

    it('keeps the worklet when attached again at the same rate, and swaps the reporter', async () => {
      const { player, r, node } = await attached();
      const next = reporter();
      await player.attach(next, { format: 'pcm_s16le', sample_rate: 24000 });
      expect(MockAudioWorkletNode.instances).toHaveLength(1);
      node.port.emit({ type: 'position', index: 0, played: 2400, done: false });
      expect(r.progress).not.toHaveBeenCalled();
      expect(next.progress).toHaveBeenCalled();
    });

    it('builds a new worklet for another sample rate', async () => {
      const { player, node } = await attached();
      await player.attach(reporter(), { format: 'pcm_s16le', sample_rate: 16000 });
      expect(MockAudioWorkletNode.instances).toHaveLength(2);
      expect(node.disconnect).toHaveBeenCalled();
      expect(lastNode().options.processorOptions).toMatchObject({ sourceRate: 16000 });
    });
  });

  describe('decoding', () => {
    function samples(node: MockAudioWorkletNode) {
      return node.port.sent.filter((s) => s.message.type === 'audio').map((s) => Array.from(s.message.samples));
    }

    it('decodes pcm_s16le and transfers the samples', async () => {
      const { player, node } = await attached('pcm_s16le');
      player.write(0, s16([0, 16384, -32768, 32767]));
      expect(samples(node)).toEqual([[0, 0.5, -1, 32767 / 32768]]);
      const sent = node.port.sent[0]!;
      expect(sent.message).toMatchObject({ type: 'audio', index: 0 });
      expect(sent.transfer).toEqual([sent.message.samples.buffer]);
    });

    it('carries an incomplete pcm_s16le sample over to the next write', async () => {
      const { player, node } = await attached('pcm_s16le');
      const bytes = s16([1000, -1000]);
      player.write(0, bytes.subarray(0, 3));
      player.write(0, bytes.subarray(3));
      expect(samples(node)).toEqual([[1000 / 32768], [-1000 / 32768]]);
    });

    it('decodes pcm_f32le, also from an unaligned view', async () => {
      const { player, node } = await attached('pcm_f32le');
      const values = Float32Array.from([0.25, -0.75, 1]);
      const padded = new Uint8Array(values.byteLength + 1);
      padded.set(new Uint8Array(values.buffer), 1);
      player.write(0, padded.subarray(1));
      expect(samples(node)).toEqual([[0.25, -0.75, 1]]);
    });

    it('decodes G.711 mulaw', async () => {
      const { player, node } = await attached('mulaw');
      player.write(0, Uint8Array.from([0xff, 0x7f, 0x80, 0x00, 0xfe]));
      expect(samples(node)).toEqual([[0, 0, 32124 / 32768, -32124 / 32768, 8 / 32768].map((v) => Math.fround(v))]);
    });

    it('decodes G.711 alaw', async () => {
      const { player, node } = await attached('alaw');
      player.write(0, Uint8Array.from([0xd5, 0x55, 0xaa, 0x2a]));
      expect(samples(node)).toEqual([
        [8 / 32768, -8 / 32768, 32256 / 32768, -32256 / 32768].map((v) => Math.fround(v)),
      ]);
    });
  });

  describe('commands', () => {
    it('forwards start, end and cancel', async () => {
      const { player } = await attached();
      player.start(2);
      player.end(2);
      player.cancel(2);
      expect(commands()).toEqual([
        { type: 'start', index: 2 },
        { type: 'end', index: 2 },
        { type: 'cancel', index: 2 },
      ]);
    });
  });

  describe('before attach and after detach', () => {
    it('ignores every command, so a later attach does not replay stale ones', async () => {
      const player = new AgentAudioPlayer(ctx.asAudioContext());
      player.start(1);
      player.write(1, s16([1, 2]));
      player.end(1);
      player.cancel(1);
      await player.attach(reporter(), { format: 'pcm_s16le', sample_rate: 24000 });
      expect(commands()).toEqual([]);

      player.detach();
      player.start(2);
      player.end(2);
      await player.attach(reporter(), { format: 'pcm_s16le', sample_rate: 24000 });
      expect(commands()).toEqual([]);
    });
  });

  describe('position reports', () => {
    it('reports progress as handed seconds minus the latency', async () => {
      const { r, node } = await attached('pcm_s16le', { latency_s: 0.1 });
      node.port.emit({ type: 'position', index: 0, played: 12000, done: false });
      expect(r.progress).toHaveBeenCalledWith(0, 0.4);
      node.port.emit({ type: 'position', index: 0, played: 1200, done: false });
      expect(r.progress).toHaveBeenLastCalledWith(0, 0);
    });

    it('uses baseLatency + 0.05 s by default, without reading outputLatency', async () => {
      ctx.baseLatency = 0.02;
      const { player, r, node } = await attached();
      expect(player.latency_s).toBeCloseTo(0.07);
      node.port.emit({ type: 'position', index: 0, played: 24000, done: false });
      expect(r.progress.mock.calls[0][1]).toBeCloseTo(0.93);
      expect(ctx.outputLatencyReads).toBe(0);
    });

    it('accepts a latency function', async () => {
      const latency = jest.fn(() => 0.25);
      const { player } = await attached('pcm_s16le', { latency_s: latency });
      expect(player.latency_s).toBe(0.25);
      expect(latency).toHaveBeenCalledWith(ctx);
    });

    it('reports a played-out output finished after the latency', async () => {
      jest.useFakeTimers();
      const { r, node } = await attached('pcm_s16le', { latency_s: 0.2 });
      node.port.emit({ type: 'position', index: 1, played: 36000, done: true, cancelled: false });
      jest.advanceTimersByTime(199);
      expect(r.finished).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(r.finished).toHaveBeenCalledWith(1, 1.5, 'played');
    });

    it('reports a cancelled output at once with the amount handed over', async () => {
      const { r, node } = await attached('pcm_s16le', { latency_s: 0.2 });
      node.port.emit({ type: 'position', index: 0, played: 4800, done: true, cancelled: true });
      expect(r.finished).toHaveBeenCalledWith(0, 0.2, 'cancelled');
    });

    it('drops a pending natural finish when a cancel reports first', async () => {
      jest.useFakeTimers();
      const { r, node } = await attached('pcm_s16le', { latency_s: 0.2 });
      node.port.emit({ type: 'position', index: 0, played: 24000, done: true, cancelled: false });
      node.port.emit({ type: 'position', index: 0, played: 24000, done: true, cancelled: true });
      jest.advanceTimersByTime(1000);
      expect(r.finished.mock.calls).toEqual([[0, 1, 'cancelled']]);
    });

    it('stops reporting after detach', async () => {
      jest.useFakeTimers();
      const { player, r, node } = await attached('pcm_s16le', { latency_s: 0.2 });
      node.port.emit({ type: 'position', index: 0, played: 24000, done: true, cancelled: false });
      player.detach();
      jest.advanceTimersByTime(1000);
      node.port.emit({ type: 'position', index: 1, played: 100, done: false });
      expect(r.finished).not.toHaveBeenCalled();
      expect(r.progress).not.toHaveBeenCalled();
      expect(node.disconnect).toHaveBeenCalled();
      expect(ctx.close).not.toHaveBeenCalled();
    });
  });

  describe('speaker mute', () => {
    it('sets the gain without touching the worklet', async () => {
      const { player, node } = await attached();
      const gain = node.connections[0] as MockGainNode;
      player.speakerMuted = true;
      expect(gain.gain.value).toBe(0);
      expect(player.speakerMuted).toBe(true);
      player.speakerMuted = false;
      expect(gain.gain.value).toBe(1);
      expect(node.port.sent).toHaveLength(0);
    });

    it('applies a mute set before attach', async () => {
      const player = new AgentAudioPlayer(ctx.asAudioContext());
      player.speakerMuted = true;
      await player.attach(reporter(), { format: 'pcm_s16le', sample_rate: 24000 });
      expect((lastNode().connections[0] as MockGainNode).gain.value).toBe(0);
    });
  });

  describe('onPlayed tap', () => {
    it('passes the played samples with their hand-off time and the source rate', async () => {
      const { player, node } = await attached();
      const onPlayed = jest.fn();
      player.onPlayed = onPlayed;
      const samples = new Float32Array(6000);
      const before = performance.now();
      // 6000 samples at 24 kHz span 12000 frames of the 48 kHz context.
      node.port.emit(playedChunk(samples, 0, 12000));
      const [got, at, rate] = onPlayed.mock.calls[0];
      expect(got).toBe(samples);
      expect(rate).toBe(24000);
      expect(at).toBeGreaterThanOrEqual(before - 251);
      expect(at).toBeLessThanOrEqual(performance.now() - 249);
    });
  });
});

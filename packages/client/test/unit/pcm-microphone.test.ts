import { StateError } from '@soniox/core';

import { AgentAudioPlayer } from '../../src/audio/agent-player';
import { AudioPermissionError, AudioUnavailableError } from '../../src/audio/errors';
import { PcmMicrophoneSource } from '../../src/audio/pcm-microphone';
import { PCM_MIC_WORKLET_SOURCE } from '../../src/audio/worklets/worklets.generated';
import {
  MockAudioContext,
  MockAudioWorkletNode,
  MockConstantSourceNode,
  MockMediaStreamSourceNode,
  createMockStream,
  createMockTrack,
  installWebAudio,
  micChunk,
  mockGetUserMedia,
} from '../utils/web-audio';

function handlers() {
  return { onData: jest.fn(), onError: jest.fn(), onPcm: jest.fn(), onMuted: jest.fn(), onUnmuted: jest.fn() };
}

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function pcmBuffer(values: number[]): ArrayBuffer {
  return Int16Array.from(values).buffer;
}

describe('PcmMicrophoneSource', () => {
  let restore: () => void;
  let ctx: MockAudioContext;

  beforeEach(() => {
    restore = installWebAudio();
    ctx = new MockAudioContext();
  });

  afterEach(() => {
    restore();
  });

  function node(): MockAudioWorkletNode {
    expect(MockAudioWorkletNode.instances).toHaveLength(1);
    return MockAudioWorkletNode.instances[0]!;
  }

  it('streams silence through the worklet without a microphone', async () => {
    const getUserMedia = mockGetUserMedia(jest.fn());
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(handlers(), null);

    expect(getUserMedia).not.toHaveBeenCalled();
    const n = node();
    expect(n.name).toBe('soniox-pcm-mic');
    expect(n.options.processorOptions).toEqual({ targetRate: 16000, chunkMs: 40 });
    // The worklet outputs silence into the destination, which keeps the graph rendering.
    expect(n.connections).toEqual([ctx.destination]);
    expect(mic.stream).toBeNull();
    expect(mic.trackSettings).toBeNull();

    const silence = (mic as any).input as MockConstantSourceNode;
    expect(silence).toBeInstanceOf(MockConstantSourceNode);
    expect(silence.offset.value).toBe(0);
    expect(silence.started).toBe(true);
    expect(silence.connections).toEqual([n]);
  });

  it('loads the embedded worklet from a Blob URL, once per context', async () => {
    const first = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    const second = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await first.start(handlers(), null);
    await second.start(handlers(), null);

    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(1);
    expect(ctx.modules[0]).toMatch(/^blob:/);
    const blob = (URL.createObjectURL as jest.Mock).mock.calls[0][0] as Blob;
    expect(blob.type).toBe('text/javascript');
    expect(await readBlob(blob)).toBe(PCM_MIC_WORKLET_SOURCE);
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(ctx.modules[0]);
  });

  it('shares one context with the player: each worklet module is loaded once', async () => {
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    const player = new AgentAudioPlayer(ctx.asAudioContext());
    await Promise.all([
      mic.start(handlers(), null),
      player.attach({ progress: jest.fn(), finished: jest.fn() }, { format: 'pcm_s16le', sample_rate: 24000 }),
    ]);
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(2);
    expect(MockAudioWorkletNode.instances.map((n) => n.name).sort()).toEqual(['soniox-agent-player', 'soniox-pcm-mic']);
    expect(MockAudioWorkletNode.instances.every((n) => n.context === ctx)).toBe(true);
  });

  it('loads one worklet module into a context at a time (overlapping loads freeze WebKitGTK)', async () => {
    const pending: (() => void)[] = [];
    ctx.audioWorklet.addModule.mockImplementation(() => new Promise<void>((resolve) => pending.push(resolve)));
    const other = new MockAudioContext();
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    const player = new AgentAudioPlayer(ctx.asAudioContext());
    const otherMic = new PcmMicrophoneSource(other.asAudioContext(), 16000);
    const started = Promise.all([
      mic.start(handlers(), null),
      player.attach({ progress: jest.fn(), finished: jest.fn() }, { format: 'pcm_s16le', sample_rate: 24000 }),
      otherMic.start(handlers(), null),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(1);
    // Another context does not wait.
    expect(other.audioWorklet.addModule).toHaveBeenCalledTimes(1);

    pending.shift()!();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(2);
    pending.shift()!();
    await started;
  });

  it('loads the next worklet module after a load fails', async () => {
    ctx.audioWorklet.addModule.mockRejectedValueOnce(new Error('CSP')).mockRejectedValueOnce(new Error('data'));
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    const player = new AgentAudioPlayer(ctx.asAudioContext());
    const [micResult, playerResult] = await Promise.allSettled([
      mic.start(handlers(), null),
      player.attach({ progress: jest.fn(), finished: jest.fn() }, { format: 'pcm_s16le', sample_rate: 24000 }),
    ]);
    expect(micResult.status).toBe('rejected');
    expect(playerResult.status).toBe('fulfilled');
    expect(MockAudioWorkletNode.instances.map((n) => n.name)).toEqual(['soniox-agent-player']);
  });

  it('loads the worklet from worklet_url when given', async () => {
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000, { worklet_url: '/static/pcm-mic.js' });
    await mic.start(handlers(), null);
    expect(ctx.modules).toEqual(['/static/pcm-mic.js']);
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('retries a failed worklet load on the next start', async () => {
    // The Blob URL and the data: URL both fail.
    ctx.audioWorklet.addModule.mockRejectedValueOnce(new Error('CSP')).mockRejectedValueOnce(new Error('data'));
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await expect(mic.start(handlers(), null)).rejects.toThrow('CSP');
    expect(MockAudioWorkletNode.instances).toHaveLength(0);
    await mic.start(handlers(), null);
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(3);
  });

  it('loads the worklet from a data: URL when the browser refuses the Blob URL', async () => {
    ctx.audioWorklet.addModule.mockRejectedValueOnce(new Error('blob refused'));
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(handlers(), null);
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(2);
    const url = ctx.audioWorklet.addModule.mock.calls[1]![0];
    const prefix = 'data:text/javascript;charset=utf-8,';
    expect(url.startsWith(prefix)).toBe(true);
    expect(decodeURIComponent(url.slice(prefix.length))).toBe(PCM_MIC_WORKLET_SOURCE);
    expect(MockAudioWorkletNode.instances.map((n) => n.name)).toEqual(['soniox-pcm-mic']);
  });

  it('opens the microphone without echo cancellation, noise suppression and auto gain by default', async () => {
    const track = createMockTrack({ sampleRate: 48000, echoCancellation: true });
    const stream = createMockStream(track);
    const getUserMedia = mockGetUserMedia(jest.fn().mockResolvedValue(stream));
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(handlers());

    expect(getUserMedia).toHaveBeenCalledWith({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    expect(mic.stream).toBe(stream);
    expect(mic.trackSettings).toEqual({ sampleRate: 48000, echoCancellation: true });
    const input = (mic as any).input as MockMediaStreamSourceNode;
    expect(input).toBeInstanceOf(MockMediaStreamSourceNode);
    expect(input.mediaStream).toBe(stream);
    expect(input.connections).toEqual([node()]);
  });

  it('uses custom constraints', async () => {
    const getUserMedia = mockGetUserMedia(jest.fn().mockResolvedValue(createMockStream()));
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000, { constraints: { deviceId: 'x' } });
    await mic.start(handlers());
    expect(getUserMedia).toHaveBeenCalledWith({ audio: { deviceId: 'x' } });
  });

  it('plays a stream it is given without asking for the microphone', async () => {
    const getUserMedia = mockGetUserMedia(jest.fn());
    const stream = createMockStream();
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(handlers(), stream);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(mic.stream).toBe(stream);
  });

  it('throws typed errors and creates no node when the microphone is refused', async () => {
    mockGetUserMedia(jest.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError')));
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await expect(mic.start(handlers())).rejects.toThrow(AudioPermissionError);
    expect(MockAudioWorkletNode.instances).toHaveLength(0);
  });

  it('throws AudioUnavailableError without AudioWorkletNode', async () => {
    delete (globalThis as any).AudioWorkletNode;
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await expect(mic.start(handlers(), null)).rejects.toThrow(AudioUnavailableError);
  });

  it('releases the acquired microphone when the worklet fails to load', async () => {
    const track = createMockTrack();
    mockGetUserMedia(jest.fn().mockResolvedValue(createMockStream(track)));
    ctx.audioWorklet.addModule.mockRejectedValueOnce(new Error('CSP')).mockRejectedValueOnce(new Error('CSP'));
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await expect(mic.start(handlers())).rejects.toThrow('CSP');
    expect(track.stop).toHaveBeenCalled();
  });

  it('delivers PCM chunks and taps them', async () => {
    const h = handlers();
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(h, null);
    const before = performance.now();
    // 640 samples at 16 kHz span 1920 frames of the 48 kHz context: the worklet posts the chunk from the block after them.
    node().port.emit(micChunk(pcmBuffer(new Array(640).fill(1000)), 0, 1920));

    expect(h.onData).toHaveBeenCalledTimes(1);
    const sent = new Int16Array(h.onData.mock.calls[0][0] as ArrayBuffer);
    expect(sent).toHaveLength(640);
    expect(sent[0]).toBe(1000);
    const [pcm, at, muted] = h.onPcm.mock.calls[0] as [Int16Array, number, boolean];
    expect(pcm.buffer).toBe(h.onData.mock.calls[0][0]);
    expect(muted).toBe(false);
    // `at` is when the context processed the chunk's first sample: 40 ms of the context's clock before the block that posted it.
    expect(at).toBeGreaterThanOrEqual(before - 41);
    expect(at).toBeLessThanOrEqual(performance.now() - 39);
  });

  it('zeroes samples while muted and keeps streaming', async () => {
    const h = handlers();
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(h, createMockStream());
    mic.muted = true;
    node().port.emit(micChunk(pcmBuffer([1, -2, 3, -4])));
    mic.muted = false;
    node().port.emit(micChunk(pcmBuffer([5, 6])));

    expect(h.onData).toHaveBeenCalledTimes(2);
    expect(Array.from(new Int16Array(h.onData.mock.calls[0][0] as ArrayBuffer))).toEqual([0, 0, 0, 0]);
    expect(Array.from(new Int16Array(h.onData.mock.calls[1][0] as ArrayBuffer))).toEqual([5, 6]);
    expect(h.onPcm.mock.calls.map((c) => c[2])).toEqual([true, false]);
  });

  it('setInput() swaps silence for a microphone stream without a new node', async () => {
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(handlers(), null);
    const n = node();
    const silence = (mic as any).input as MockConstantSourceNode;

    const stream = createMockStream();
    mic.setInput(stream);
    expect(silence.stop).toHaveBeenCalled();
    expect(silence.disconnect).toHaveBeenCalled();
    expect(mic.stream).toBe(stream);
    const input = (mic as any).input as MockMediaStreamSourceNode;
    expect(input.mediaStream).toBe(stream);
    expect(input.connections).toEqual([n]);
    expect(MockAudioWorkletNode.instances).toHaveLength(1);
  });

  it('setInput(null) releases the microphone and streams silence', async () => {
    const track = createMockTrack();
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(handlers(), createMockStream(track));
    mic.setInput(null);
    expect(track.stop).toHaveBeenCalled();
    expect(mic.stream).toBeNull();
    expect((mic as any).input).toBeInstanceOf(MockConstantSourceNode);
    expect(MockAudioWorkletNode.instances).toHaveLength(1);
  });

  it('setInput() keeps the current microphone when the new stream cannot be connected', async () => {
    const track = createMockTrack();
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(handlers(), createMockStream(track));
    const before = (mic as any).input as MockMediaStreamSourceNode;
    jest.spyOn(ctx, 'createMediaStreamSource').mockImplementationOnce(() => {
      throw new Error('MediaStream has no audio track');
    });
    const other = createMockTrack();
    expect(() => mic.setInput(createMockStream(other))).toThrow('no audio track');
    expect(track.stop).not.toHaveBeenCalled();
    expect(before.disconnect).not.toHaveBeenCalled();
    expect((mic as any).input).toBe(before);
    expect(mic.stream?.getAudioTracks()[0]).toBe(track);
  });

  it('setInput() before start throws StateError', () => {
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    expect(() => mic.setInput(null)).toThrow(StateError);
  });

  it('forwards track mute and unmute', async () => {
    const h = handlers();
    const track = createMockTrack();
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(h, createMockStream(track));
    track.fire('mute');
    track.fire('unmute');
    expect(h.onMuted).toHaveBeenCalledTimes(1);
    expect(h.onUnmuted).toHaveBeenCalledTimes(1);
    mic.stop();
    track.fire('mute');
    expect(h.onMuted).toHaveBeenCalledTimes(1);
  });

  it('stop() releases the microphone and the node and delivers nothing more', async () => {
    const h = handlers();
    const track = createMockTrack();
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(h, createMockStream(track));
    const n = node();
    mic.stop();
    mic.stop();
    expect(track.stop).toHaveBeenCalled();
    expect(n.disconnect).toHaveBeenCalled();
    expect(n.port.onmessage).toBeNull();
    // Without an input, the worklet would stream silence until the node is collected; stop ends it.
    expect(n.port.sent.map((s) => s.message)).toEqual([{ type: 'stop' }]);
    expect(mic.stream).toBeNull();
    expect(ctx.close).not.toHaveBeenCalled();
    n.port.emit(micChunk(pcmBuffer([1])));
    expect(h.onData).not.toHaveBeenCalled();
  });

  it('stop() during the permission prompt releases the late stream', async () => {
    const track = createMockTrack();
    let grant!: (s: MediaStream) => void;
    mockGetUserMedia(jest.fn(() => new Promise<MediaStream>((resolve) => (grant = resolve))));
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    const started = mic.start(handlers());
    mic.stop();
    grant(createMockStream(track));
    await started;
    expect(track.stop).toHaveBeenCalled();
    expect(MockAudioWorkletNode.instances).toHaveLength(0);
  });

  it('reports a processor error through onError', async () => {
    const h = handlers();
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 16000);
    await mic.start(h, null);
    node().onprocessorerror?.();
    expect(h.onError).toHaveBeenCalledWith(expect.any(AudioUnavailableError));
  });

  it('passes chunk_ms to the worklet', async () => {
    const mic = new PcmMicrophoneSource(ctx.asAudioContext(), 8000, { chunk_ms: 20 });
    await mic.start(handlers(), null);
    expect(node().options.processorOptions).toEqual({ targetRate: 8000, chunkMs: 20 });
    expect(mic.sample_rate).toBe(8000);
  });
});

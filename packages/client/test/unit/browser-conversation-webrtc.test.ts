import { MockFetch, MockPeerConnection, lastPeerConnection } from '../../../core/test/utils/mock-webrtc';
import {
  getLastMockWebSocket,
  installMockWebSocket,
  restoreMockWebSocket,
} from '../../../core/test/utils/mock-websocket';
import { BrowserConversation, type InteractionClientGrant } from '../../src';
import { MockAudioWorkletNode, createMockTrack, installWebAudio, micChunk, mockGetUserMedia } from '../utils/web-audio';

const GRANT: InteractionClientGrant = {
  interaction_id: 'int-1',
  ws_url: 'wss://interactions.test/ws/int-1',
  temp_api_key: 'temp-key',
  expires_at: '2026-12-03T12:00:00Z',
  webrtc_url: 'https://interactions.test/v1/interactions-webrtc/int-1',
  ice_servers: [{ urls: ['turn:turn.test:3478'], username: 'u', credential: 'c' }],
};
const READY = {
  type: 'interaction_ready',
  interaction_id: 'int-1',
  input_format: 'pcm_s16le',
  input_sample_rate: 16000,
  input_num_channels: 1,
  output_format: 'pcm_s16le',
  output_sample_rate: 48000,
};

/** A microphone track that can be cloned, as the WebRTC path needs. */
function cloneableTrack() {
  const clones: (ReturnType<typeof createMockTrack> & { enabled: boolean })[] = [];
  const track = Object.assign(createMockTrack(), {
    enabled: true,
    kind: 'audio',
    clone: () => {
      const clone = Object.assign(createMockTrack(), { enabled: true, kind: 'audio' });
      clones.push(clone);
      return clone;
    },
  });
  return { track, clones };
}

describe('BrowserConversation over WebRTC', () => {
  let restoreAudio: () => void;
  let fetcher: MockFetch;
  let mic: ReturnType<typeof cloneableTrack>;
  let play: jest.SpyInstance;
  let remote: ReturnType<typeof cloneableTrack> & { stream: MediaStream };
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    jest.useFakeTimers();
    restoreAudio = installWebAudio();
    installMockWebSocket();
    MockPeerConnection.instances = [];
    (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection = MockPeerConnection;
    fetcher = new MockFetch();
    globalThis.fetch = fetcher.fetch;
    play = jest.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => Promise.resolve());
    jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    mic = cloneableTrack();
    const remoteTrack = cloneableTrack();
    remote = {
      ...remoteTrack,
      stream: {
        getAudioTracks: () => [remoteTrack.track],
        getTracks: () => [remoteTrack.track],
      } as unknown as MediaStream,
    };
    (globalThis as { MediaStream?: unknown }).MediaStream = class {
      constructor(private readonly tracks: unknown[]) {}
      getAudioTracks() {
        return this.tracks;
      }
      getTracks() {
        return this.tracks;
      }
    };
    mockGetUserMedia(
      jest.fn(
        async () => ({ getTracks: () => [mic.track], getAudioTracks: () => [mic.track] }) as unknown as MediaStream
      )
    );
  });

  afterEach(() => {
    delete (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection;
    delete (globalThis as { MediaStream?: unknown }).MediaStream;
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
    restoreMockWebSocket();
    restoreAudio();
    jest.useRealTimers();
  });

  async function startOverWebRtc(interaction: BrowserConversation) {
    fetcher.answer(201, 'answer-sdp', { Location: '/v1/interactions-webrtc/int-1/sessions/s-1' });
    const started = interaction.start();
    await jest.advanceTimersByTimeAsync(0);
    const pc = lastPeerConnection();
    pc.channel.open();
    pc.channel.receive(READY);
    await jest.advanceTimersByTimeAsync(0);
    await started;
    return pc;
  }

  it('sends a clone of the microphone track, plays the remote track, and mutes the clone', async () => {
    const interaction = new BrowserConversation({ get_grant: async () => GRANT });
    const pc = await startOverWebRtc(interaction);

    expect(interaction.getSnapshot().transport).toBe('webrtc');
    expect(pc.senders[0]!.track).toBe(mic.clones[0]);
    expect(getLastMockWebSocket()).toBeUndefined();

    pc.remoteTrack(remote.track, remote.stream);
    await jest.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenCalled();

    interaction.setMicrophoneMuted(true);
    expect(mic.clones[0]!.enabled).toBe(false);
    expect(mic.track.enabled).toBe(true);
  });

  it('taps the microphone track and the remote track for microphone_audio and played_audio', async () => {
    const interaction = new BrowserConversation({ get_grant: async () => GRANT });
    const micAudio = jest.fn();
    const played = jest.fn();
    interaction.on('microphone_audio', micAudio);
    interaction.on('played_audio', played);
    const pc = await startOverWebRtc(interaction);
    pc.remoteTrack(remote.track, remote.stream);
    await jest.advanceTimersByTimeAsync(0);

    const taps = MockAudioWorkletNode.instances.filter((n) => n.name === 'soniox-pcm-mic');
    expect(taps.map((n) => (n.options.processorOptions as { targetRate: number }).targetRate)).toEqual([16000, 48000]);
    taps[0]!.port.onmessage?.({ data: micChunk(new Int16Array([16384, 0]).buffer) });
    taps[1]!.port.onmessage?.({ data: micChunk(new Int16Array([-16384]).buffer) });

    expect(micAudio).toHaveBeenCalledWith(
      new Int16Array([16384, 0]),
      expect.objectContaining({ sample_rate: 16000, sent: true, muted: false })
    );
    expect(played).toHaveBeenCalledWith(new Float32Array([-0.5]), expect.objectContaining({ sample_rate: 48000 }));
    // The taps play copies: the microphone and the remote track are not theirs to stop.
    expect(remote.clones).toHaveLength(1);

    interaction.dispose();
    expect(mic.clones.every((t) => t.stop.mock.calls.length > 0)).toBe(true);
    expect(remote.clones[0]!.stop).toHaveBeenCalled();
  });

  it('runs each tap only while its event has a listener', async () => {
    const interaction = new BrowserConversation({ get_grant: async () => GRANT });
    const pc = await startOverWebRtc(interaction);
    pc.remoteTrack(remote.track, remote.stream);
    await jest.advanceTimersByTimeAsync(0);
    const taps = () => MockAudioWorkletNode.instances.filter((n) => n.name === 'soniox-pcm-mic');
    expect(taps()).toHaveLength(0);

    const played = jest.fn();
    interaction.on('played_audio', played);
    await jest.advanceTimersByTimeAsync(0);
    expect(taps()).toHaveLength(1);
    expect((taps()[0]!.options.processorOptions as { targetRate: number }).targetRate).toBe(48000);

    interaction.off('played_audio', played);
    expect(remote.clones[0]!.stop).toHaveBeenCalled();
    expect(taps()[0]!.port.onmessage).toBeNull();
  });

  it('restarts ICE one second after the last online event', async () => {
    const interaction = new BrowserConversation({ get_grant: async () => GRANT });
    const pc = await startOverWebRtc(interaction);
    fetcher.answer(200, 'restart-answer');

    window.dispatchEvent(new Event('online'));
    await jest.advanceTimersByTimeAsync(600);
    window.dispatchEvent(new Event('online'));
    await jest.advanceTimersByTimeAsync(999);
    expect(fetcher.calls).toHaveLength(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(fetcher.calls.map((c) => c.method)).toEqual(['POST', 'PATCH']);
    expect(pc.offers.at(-1)).toEqual({ iceRestart: true });

    interaction.dispose();
    window.dispatchEvent(new Event('online'));
    await jest.advanceTimersByTimeAsync(2000);
    expect(fetcher.calls).toHaveLength(2);
  });

  it('reports the connection as interrupted from the offline event to the end of the ICE restart', async () => {
    const interaction = new BrowserConversation({ get_grant: async () => GRANT });
    const pc = await startOverWebRtc(interaction);
    pc.setConnectionState('connected');
    const health = () => interaction.getSnapshot().connection_health;
    fetcher.answer(200, 'restart-answer');

    expect(health()).toBe('ok');
    window.dispatchEvent(new Event('offline'));
    expect(health()).toBe('interrupted');
    window.dispatchEvent(new Event('online'));
    await jest.advanceTimersByTimeAsync(999);
    expect(health()).toBe('interrupted');
    await jest.advanceTimersByTimeAsync(1);
    expect(fetcher.calls.at(-1)?.method).toBe('PATCH');
    expect(health()).toBe('ok');

    pc.setConnectionState('disconnected');
    expect(health()).toBe('interrupted');
    pc.setConnectionState('connected');
    expect(health()).toBe('ok');

    // A restart that the server asks for moves a connection that works.
    const changes = jest.fn();
    interaction.on('connection_health_change', changes);
    fetcher.answer(200, 'restart-answer');
    pc.channel.receive({ type: 'ice_restart', reason: 'turn_draining' });
    await jest.advanceTimersByTimeAsync(100);
    expect(fetcher.calls.at(-1)?.method).toBe('PATCH');
    expect(changes).not.toHaveBeenCalled();

    pc.setConnectionState('disconnected');
    pc.channel.close();
    expect(changes.mock.calls.map(([update]) => update.new_health)).toEqual(['interrupted', null]);
  });

  it('sends stop on the data channel and closes the peer connection when the page goes away', async () => {
    const interaction = new BrowserConversation({ get_grant: async () => GRANT });
    const pc = await startOverWebRtc(interaction);

    window.dispatchEvent(new Event('pagehide'));

    expect(pc.channel.json().at(-1)).toEqual({ type: 'stop' });
    expect(pc.channel.readyState).toBe('closed');
    expect(pc.closed).toBe(true);
    expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'closed' } });
    expect(mic.clones.every((t) => t.stop.mock.calls.length > 0)).toBe(true);
  });

  it('takes the playback from playback_position, and stops the tracks at the end', async () => {
    const interaction = new BrowserConversation({ get_grant: async () => GRANT });
    const pc = await startOverWebRtc(interaction);

    pc.channel.receive({ type: 'agent_output_start', output_index: 0 });
    expect(interaction.getSnapshot().playing).toEqual([0]);
    pc.channel.receive({ type: 'agent_output_end', output_index: 0 });
    pc.channel.receive({ type: 'playback_position', output_index: 0, played_s: 1, done: true });
    expect(interaction.getSnapshot().playing).toEqual([]);

    const stopping = interaction.stop();
    await jest.advanceTimersByTimeAsync(0);
    expect(pc.channel.json().map((m) => m.type)).toEqual(['stop']);
    pc.channel.receive({ type: 'interaction_ended', reason: 'client_stop', message: null });
    await stopping;
    expect(mic.track.stop).toHaveBeenCalled();
    expect(mic.clones[0]!.stop).toHaveBeenCalled();
  });

  it('falls back to the WebSocket with the microphone source when the offer fails', async () => {
    fetcher.fail().fail().fail();
    const interaction = new BrowserConversation({ get_grant: async () => GRANT });
    const warnings = jest.fn();
    interaction.on('warning', warnings);
    const started = interaction.start();
    await jest.advanceTimersByTimeAsync(2000);
    expect(warnings).toHaveBeenCalledWith(expect.objectContaining({ name: 'ConnectionError' }));
    const ws = getLastMockWebSocket()!;
    ws.open();
    ws.message(JSON.stringify(READY));
    await jest.advanceTimersByTimeAsync(0);
    await started;

    expect(interaction.getSnapshot().transport).toBe('websocket');
    expect(MockAudioWorkletNode.instances.some((n) => n.name === 'soniox-pcm-mic')).toBe(true);
  });

  it('connects over the WebSocket with webrtc: false', async () => {
    const interaction = new BrowserConversation({ get_grant: async () => GRANT, webrtc: false, microphone: false });
    void interaction.start();
    await jest.advanceTimersByTimeAsync(0);

    expect(MockPeerConnection.instances).toHaveLength(0);
    expect(getLastMockWebSocket()).toBeDefined();
  });
});

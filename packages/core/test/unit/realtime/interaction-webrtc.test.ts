import { ConnectionError, Conversation, InteractionSession, type InteractionWebRtcOptions } from '@soniox/core';

import { FakeAudioSink } from '../../utils/fake-audio-sink';

import { ICE_SERVERS, MockFetch, MockPeerConnection, WEBRTC_GRANT, lastPeerConnection } from '../../utils/mock-webrtc';
import { getLastMockWebSocket, installMockWebSocket, restoreMockWebSocket } from '../../utils/mock-websocket';

const READY = {
  type: 'interaction_ready',
  interaction_id: 'int-1',
  input_format: 'pcm_s16le',
  input_sample_rate: 16000,
  input_num_channels: 1,
  output_format: 'pcm_s16le',
  output_sample_rate: 48000,
};
const SESSION_LOCATION = '/v1/interactions-webrtc/int-1/sessions/s-1';
const SESSION_URL = `https://interactions${SESSION_LOCATION}`;

const flush = () => jest.advanceTimersByTimeAsync(0);

function webrtcSession(fetcher: MockFetch, options: Partial<InteractionWebRtcOptions> = {}) {
  return InteractionSession.join(WEBRTC_GRANT, {
    webrtc: {
      peer_connection: (configuration) => new MockPeerConnection(configuration) as unknown as RTCPeerConnection,
      fetch: fetcher.fetch,
      ...options,
    },
  });
}

/** A session that joined over WebRTC, after `interaction_ready`. */
async function readyWebRtcSession(fetcher = new MockFetch(), options: Partial<InteractionWebRtcOptions> = {}) {
  fetcher.answer(201, 'answer-sdp', { Location: SESSION_LOCATION });
  const session = webrtcSession(fetcher, options);
  const connecting = session.connect();
  await flush();
  const pc = lastPeerConnection();
  pc.channel.open();
  pc.setConnectionState('connected');
  pc.channel.receive(READY);
  await connecting;
  return { session, pc, fetcher };
}

beforeEach(() => {
  jest.useFakeTimers();
  installMockWebSocket();
  MockPeerConnection.instances = [];
});

afterEach(() => {
  restoreMockWebSocket();
  jest.useRealTimers();
});

describe('InteractionSession over WebRTC', () => {
  it('uses the WebSocket for a grant without a webrtc_url, and without the webrtc option', () => {
    const fetcher = new MockFetch();
    expect(InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'k' }, { webrtc: {} }).transport).toBe(
      'websocket'
    );
    expect(InteractionSession.join(WEBRTC_GRANT).transport).toBe('websocket');
    expect(webrtcSession(fetcher).transport).toBe('webrtc');
  });

  it('sends the offer to the webrtc_url with the temporary key, through relay candidates on one transport', async () => {
    const { session, pc, fetcher } = await readyWebRtcSession();

    expect(pc.configuration).toEqual({
      iceServers: ICE_SERVERS,
      iceTransportPolicy: 'relay',
      bundlePolicy: 'max-bundle',
    });
    expect(pc.channel.label).toBe('interactions');
    expect(fetcher.calls).toEqual([
      {
        url: WEBRTC_GRANT.webrtc_url,
        method: 'POST',
        headers: { Authorization: 'Bearer temp', 'Content-Type': 'application/sdp' },
        body: 'offer-1',
      },
    ]);
    expect(pc.remoteDescription).toEqual({ type: 'answer', sdp: 'answer-sdp' });
    expect(session.state).toBe('ready');
    expect(session.transport).toBe('webrtc');
    expect(session.peerConnection).toBe(pc);
    expect(getLastMockWebSocket()).toBeUndefined();
  });

  it('sends messages on the data channel, and no audio or position messages', async () => {
    const { session, pc } = await readyWebRtcSession();

    expect(session.sendUserText('hello')).toBe(true);
    expect(session.sendAudio(new Uint8Array(320))).toBe(false);
    expect(session.reportPosition(0, 1, true)).toBe(false);
    expect(pc.channel.json()).toEqual([{ type: 'user_text', text: 'hello' }]);
  });

  it('sends the audio track, hands over the remote track, and replaces the track', async () => {
    const mic = { kind: 'audio', id: 'mic' } as unknown as MediaStreamTrack;
    const onTrack = jest.fn();
    const { session, pc } = await readyWebRtcSession(new MockFetch(), { audio_track: mic, on_audio_track: onTrack });

    expect(pc.senders[0]!.track).toBe(mic);
    pc.remoteTrack();
    expect(onTrack).toHaveBeenCalledWith({ kind: 'audio' }, { id: 'remote' });

    await session.setAudioTrack(null);
    expect(pc.senders[0]!.track).toBeNull();
  });

  it('emits playback_position and ice_restart as server messages', async () => {
    const { session, pc } = await readyWebRtcSession();
    const positions = jest.fn();
    session.on('playback_position', positions);

    pc.channel.receive({ type: 'playback_position', output_index: 0, played_s: 0.5, done: false });

    expect(positions).toHaveBeenCalledWith({ type: 'playback_position', output_index: 0, played_s: 0.5, done: false });
  });

  it('falls back to the ws_url when the offer cannot reach the server', async () => {
    const fetcher = new MockFetch().fail().fail().fail();
    const session = webrtcSession(fetcher);
    const changes = jest.fn();
    session.on('transport_change', changes);
    const connecting = session.connect();
    await jest.advanceTimersByTimeAsync(2000);

    expect(fetcher.calls).toHaveLength(3);
    expect(lastPeerConnection().closed).toBe(true);
    expect(changes).toHaveBeenCalledWith({ transport: 'websocket', cause: expect.any(ConnectionError) });
    const ws = getLastMockWebSocket()!;
    expect(ws.url).toBe(WEBRTC_GRANT.ws_url);
    ws.open();
    ws.message(JSON.stringify(READY));
    await connecting;
    expect(session.transport).toBe('websocket');
    expect(session.sendAudio(new Uint8Array(4))).toBe(true);
  });

  it('calls the global fetch with the global this, as a browser requires', async () => {
    const fetcher = new MockFetch().answer(201, 'answer-sdp', { Location: SESSION_LOCATION });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = function (this: unknown, ...args: Parameters<typeof fetch>) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      return fetcher.fetch(...args);
    };
    try {
      const session = InteractionSession.join(WEBRTC_GRANT, {
        webrtc: { peer_connection: (c) => new MockPeerConnection(c) as unknown as RTCPeerConnection },
      });
      void session.connect();
      await flush();
      expect(fetcher.calls).toHaveLength(1);
      expect(session.transport).toBe('webrtc');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('falls back when the data channel does not open in time', async () => {
    const fetcher = new MockFetch().answer(201, 'answer-sdp', { Location: SESSION_LOCATION });
    const session = webrtcSession(fetcher, { connect_timeout_ms: 3000 });
    void session.connect();
    await jest.advanceTimersByTimeAsync(3000);

    expect(session.transport).toBe('websocket');
    expect(getLastMockWebSocket()).toBeDefined();
  });

  it("fails without a fallback when the server refuses the offer and fallback is 'none'", async () => {
    const fetcher = new MockFetch().answer(400, JSON.stringify({ error_type: 'invalid_request', message: 'No relay' }));
    const session = webrtcSession(fetcher, { fallback: 'none' });
    const errors = jest.fn();
    session.on('error', errors);

    await expect(session.connect()).rejects.toThrow(
      'The server refused the WebRTC offer: 400 invalid_request: No relay'
    );
    expect(session.state).toBe('error');
    expect(getLastMockWebSocket()).toBeUndefined();
  });

  it('fails on an error message on the data channel, without a fallback', async () => {
    const fetcher = new MockFetch().answer(201, 'answer-sdp', { Location: SESSION_LOCATION });
    const session = webrtcSession(fetcher);
    session.on('error', () => {});
    const connecting = session.connect();
    await flush();
    const pc = lastPeerConnection();
    pc.channel.open();
    pc.channel.receive({ type: 'error', error_code: 401, error_type: 'unauthenticated', error_message: 'Used key.' });

    await expect(connecting).rejects.toThrow('Used key.');
    expect(pc.closed).toBe(true);
    expect(getLastMockWebSocket()).toBeUndefined();
  });

  it('restarts ICE on the ice_restart message, with a PATCH to the session URL', async () => {
    const { session, pc, fetcher } = await readyWebRtcSession();
    const restarts = jest.fn();
    session.on('ice_restart', restarts);
    fetcher.answer(200, 'restart-answer');

    pc.channel.receive({ type: 'ice_restart', reason: 'turn_draining' });
    await flush();

    expect(restarts).toHaveBeenCalledWith({ type: 'ice_restart', reason: 'turn_draining' });
    expect(pc.offers.at(-1)).toEqual({ iceRestart: true });
    expect(fetcher.calls.at(-1)).toEqual({
      url: SESSION_URL,
      method: 'PATCH',
      headers: { Authorization: 'Bearer temp', 'Content-Type': 'application/sdp' },
      body: 'offer-2-restart',
    });
    expect(pc.remoteDescription).toEqual({ type: 'answer', sdp: 'restart-answer' });
  });

  it('restarts ICE after 2 seconds disconnected, retries a refused restart, and recovers', async () => {
    const { session, pc, fetcher } = await readyWebRtcSession();
    fetcher.answer(503, '').answer(200, 'restart-answer');

    pc.setConnectionState('disconnected');
    await jest.advanceTimersByTimeAsync(1999);
    expect(fetcher.calls).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(fetcher.calls).toHaveLength(2);
    expect(pc.signalingState).toBe('stable');
    await jest.advanceTimersByTimeAsync(500);
    expect(fetcher.calls).toHaveLength(3);
    pc.setConnectionState('connected');

    await jest.advanceTimersByTimeAsync(20000);
    expect(session.state).toBe('ready');
  });

  it('sends the restart offer after the new ICE gathering completes, not on the state left from the first', async () => {
    const { pc, fetcher } = await readyWebRtcSession();
    expect(pc.iceGatheringState).toBe('complete');
    pc.gatheringMs = 300;
    fetcher.answer(200, 'restart-answer');

    pc.channel.receive({ type: 'ice_restart', reason: 'turn_draining' });
    await jest.advanceTimersByTimeAsync(299);
    expect(fetcher.calls).toHaveLength(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(fetcher.calls.map((c) => c.method)).toEqual(['POST', 'PATCH']);
    expect(pc.remoteDescription).toEqual({ type: 'answer', sdp: 'restart-answer' });
  });

  it('doubles the wait between the attempts of a restart, up to 2 seconds', async () => {
    const { pc, fetcher } = await readyWebRtcSession();
    for (let i = 0; i < 5; i++) fetcher.answer(503, '');
    fetcher.answer(200, 'restart-answer');

    pc.setConnectionState('failed');
    const at: number[] = [];
    for (let t = 0; t <= 8000; t += 100) {
      const before = fetcher.calls.length;
      await jest.advanceTimersByTimeAsync(t === 0 ? 0 : 100);
      if (fetcher.calls.length > before) at.push(t);
    }

    // The restart attempts after the first offer: at once, then after 0.5, 1, 2 and 2 seconds.
    expect(at).toEqual([0, 500, 1500, 3500, 5500, 7500]);
    expect(pc.remoteDescription).toEqual({ type: 'answer', sdp: 'restart-answer' });
  });

  it('ends with a ConnectionError when the restart finds the interaction ended', async () => {
    const { session, pc, fetcher } = await readyWebRtcSession();
    const errors = jest.fn();
    session.on('error', errors);
    fetcher.answer(404, '');

    pc.setConnectionState('failed');
    await flush();

    expect(session.state).toBe('error');
    expect(errors).toHaveBeenCalledWith(expect.any(ConnectionError));
    expect(pc.closed).toBe(true);
  });

  it('ends with a ConnectionError when the connection does not recover within 15 seconds', async () => {
    const fetcher = new MockFetch();
    const { session, pc } = await readyWebRtcSession(fetcher);
    session.on('error', () => {});
    for (let i = 0; i < 40; i++) fetcher.answer(502, '');

    pc.setConnectionState('failed');
    await jest.advanceTimersByTimeAsync(15000);

    expect(session.state).toBe('error');
  });

  it('closes the peer connection after interaction_ended', async () => {
    const { session, pc } = await readyWebRtcSession();
    const stopping = session.stop();
    expect(pc.channel.json()).toEqual([{ type: 'stop' }]);
    pc.channel.receive({ type: 'interaction_ended', reason: 'client_stop', message: null });

    await expect(stopping).resolves.toMatchObject({ reason: 'client_stop' });
    expect(pc.closed).toBe(true);
  });
});

describe('Conversation over WebRTC', () => {
  it('takes the playback from the server, and reports the transport', async () => {
    const sink = new FakeAudioSink();
    const conversation = new Conversation({ playback: sink });
    const fetcher = new MockFetch().answer(201, 'answer-sdp', { Location: SESSION_LOCATION });
    const starting = conversation.start(() => ({ session: webrtcSession(fetcher) }));
    await flush();
    const pc = lastPeerConnection();
    pc.channel.open();
    pc.channel.receive(READY);
    await starting;
    expect(conversation.getSnapshot().transport).toBe('webrtc');
    expect(sink.format).toBeNull();

    pc.channel.receive({ type: 'agent_output_start', output_index: 0 });
    pc.channel.receive({ type: 'agent_output_text', output_index: 0, text: 'Hello.' });
    pc.channel.receive({ type: 'agent_output_end', output_index: 0 });
    expect(conversation.getSnapshot().playing).toEqual([0]);
    pc.channel.receive({ type: 'playback_position', output_index: 0, played_s: 0.8, done: true });

    expect(conversation.getSnapshot().playing).toEqual([]);
    expect(conversation.getSnapshot().transcript).toEqual([
      expect.objectContaining({ type: 'agent_output', text: 'Hello.', state: 'done' }),
    ]);
    expect(pc.channel.json().filter((m) => m.type === 'position')).toEqual([]);
  });
});

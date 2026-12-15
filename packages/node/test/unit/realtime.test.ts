import { SonioxNodeClient } from '../../src/client';
import {
  installMockWebSocket,
  restoreMockWebSocket,
  getLastMockWebSocket,
} from '../../../core/test/utils/mock-websocket';

describe('SonioxRealtimeApi handshake auth', () => {
  const API_KEY = 'test-api-key';
  const expectedHeaders = { headers: { Authorization: `Bearer ${API_KEY}` } };

  beforeEach(() => {
    installMockWebSocket();
  });

  afterEach(() => {
    restoreMockWebSocket();
  });

  it('STT sessions send the api key as an Authorization header', async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const session = client.realtime.stt({ model: 'stt-rt-v6' });

    const connectPromise = session.connect();
    const ws = getLastMockWebSocket()!;
    ws.open();
    await connectPromise;

    expect(ws.protocols).toEqual(expectedHeaders);
    session.close();
  });

  it('TTS connections send the api key as an Authorization header', async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });

    const connectPromise = client.realtime.tts.multiStream();
    const ws = getLastMockWebSocket()!;
    ws.open();
    const connection = await connectPromise;

    expect(ws.protocols).toEqual(expectedHeaders);
    connection.close();
  });

  it('a caller-provided auth_transport overrides the node default', async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const session = client.realtime.stt({ model: 'stt-rt-v6' }, { auth_transport: 'protocol-list' });

    const connectPromise = session.connect();
    const ws = getLastMockWebSocket()!;
    ws.open();
    await connectPromise;

    expect(ws.protocols).toEqual(['soniox-api-key', API_KEY]);
    session.close();
  });

  it('interactions are created with the project key as a header, sending create first', () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const session = client.realtime.interactionSession({
      type: 'create',
      model: 'omnio-v1',
      voice: 'Emma',
      instructions: 'Be brief.',
    });

    void session.connect().catch(() => {});
    const ws = getLastMockWebSocket()!;
    ws.open();

    expect(ws.url).toBe('wss://interactions-rt.soniox.com/v1/interactions-websocket');
    expect(ws.protocols).toEqual(expectedHeaders);
    expect(ws.sent).toEqual([
      JSON.stringify({ type: 'create', model: 'omnio-v1', voice: 'Emma', instructions: 'Be brief.' }),
    ]);
    session.close();
  });

  it('joining an interaction uses its ws_url and temporary key, as a header', () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const session = client.realtime.joinInteractionSession({
      ws_url: 'wss://joined/ws?interaction_id=1',
      temp_api_key: 'temp',
    });

    void session.connect().catch(() => {});
    const ws = getLastMockWebSocket()!;
    ws.open();

    expect(ws.url).toBe('wss://joined/ws?interaction_id=1');
    expect(ws.protocols).toEqual({ headers: { Authorization: 'Bearer temp' } });
    expect(ws.sent).toEqual([]);
    session.close();
  });
});

describe('SonioxRealtimeApi relative ws_url', () => {
  const API_KEY = 'test-api-key';

  beforeEach(() => {
    installMockWebSocket();
  });

  afterEach(() => {
    restoreMockWebSocket();
  });

  it('refuses a relative ws_url with a clear error, and maps an https one to wss', () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    expect(() => client.realtime.joinInteractionSession({ ws_url: '/api/ws', temp_api_key: 'temp' })).toThrow(
      /not an absolute URL/
    );
    const session = client.realtime.joinInteractionSession({ ws_url: 'https://proxy.test/ws', temp_api_key: 'temp' });
    void session.connect().catch(() => {});
    expect(getLastMockWebSocket()!.url).toBe('wss://proxy.test/ws');
    session.close();
  });
});

describe('SonioxRealtimeApi interactions URL', () => {
  const urlOf = (client: SonioxNodeClient): string => {
    const session = client.realtime.interactionSession({ type: 'resume', interaction_id: 'old' });
    void session.connect().catch(() => {});
    const url = getLastMockWebSocket()!.url;
    session.close();
    return url;
  };

  beforeEach(() => {
    installMockWebSocket();
  });

  afterEach(() => {
    restoreMockWebSocket();
    delete process.env['SONIOX_INTERACTIONS_WS_URL'];
  });

  it('follows the region', () => {
    expect(urlOf(new SonioxNodeClient({ api_key: 'k', region: 'eu' }))).toBe(
      'wss://interactions-rt.eu.soniox.com/v1/interactions-websocket'
    );
  });

  it('takes SONIOX_INTERACTIONS_WS_URL over the region', () => {
    process.env['SONIOX_INTERACTIONS_WS_URL'] = 'wss://from-env/ws';
    expect(urlOf(new SonioxNodeClient({ api_key: 'k', region: 'eu' }))).toBe('wss://from-env/ws');
  });

  it('takes the realtime option over the environment', () => {
    process.env['SONIOX_INTERACTIONS_WS_URL'] = 'wss://from-env/ws';
    const client = new SonioxNodeClient({ api_key: 'k', realtime: { interactions_ws_url: 'wss://from-option/ws' } });
    expect(urlOf(client)).toBe('wss://from-option/ws');
  });
});

describe('SonioxRealtimeApi stream reconnect', () => {
  const API_KEY = 'test-api-key';
  const RECONNECT_URL = 'wss://stt-rt.soniox.com/transcribe-websocket?reconnect=true&r=Qx7mT2kV';

  beforeEach(() => {
    installMockWebSocket();
  });

  afterEach(() => {
    restoreMockWebSocket();
  });

  it('continues the stream on a new connection, authenticated the same way', async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const session = client.realtime.stt({ model: 'stt-rt-v5', enable_reconnect: true });

    const connectPromise = session.connect();
    const ws = getLastMockWebSocket()!;
    ws.open();
    await connectPromise;
    ws.message(JSON.stringify({ type: 'reconnect', reconnect_token: 'token-1', reconnect_url: RECONNECT_URL }));

    expect(JSON.parse(ws.sent[0] as string).enable_reconnect).toBe(true);

    session.sendAudio(new Uint8Array([1]));
    session.sendAudio(new Uint8Array([2]));
    ws.close('server_crash');

    const dial = getLastMockWebSocket()!;
    expect(dial.url).toBe(RECONNECT_URL);
    expect(dial.protocols).toEqual({ headers: { Authorization: `Bearer ${API_KEY}` } });

    dial.open();
    dial.message(JSON.stringify({ type: 'reconnected', reconnect_token: 'token-2', last_request: 1 }));
    await Promise.resolve();

    expect(JSON.parse(dial.sent[0] as string)).toEqual({
      type: 'reconnect',
      reconnect_token: 'token-1',
      last_seq: 0,
    });
    expect(dial.sent.slice(1)).toEqual([new Uint8Array([2])]);
    expect(session.state).toBe('connected');

    session.close();
  });
});

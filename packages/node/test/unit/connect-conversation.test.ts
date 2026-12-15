import { PacedAudioSink, ReportedAudioSink } from '@soniox/core';

import { SonioxNodeClient } from '../../src/client';
import { connectConversation } from '../../src';
import { FakeServer } from '../../../core/test/utils/interaction-server';
import { installMockWebSocket, restoreMockWebSocket } from '../../../core/test/utils/mock-websocket';

const API_KEY = 'test-api-key';
const CREATE = { type: 'create', model: 'omnio-v1', voice: 'Emma', instructions: 'Be brief.' } as const;

const settle = (): Promise<unknown> => jest.advanceTimersByTimeAsync(0);
const toolCall = (call_id: string, name: string, args = '{}') => ({
  type: 'tool_call',
  call_id,
  name,
  arguments: args,
});

describe('SonioxRealtimeApi.connectConversation', () => {
  beforeEach(() => {
    installMockWebSocket();
    jest.useFakeTimers();
  });

  afterEach(() => {
    restoreMockWebSocket();
    jest.useRealTimers();
  });

  it('creates with the project key as a header and resolves at ready', async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const connecting = client.realtime.connectConversation(CREATE, { playback: 'none' });
    const server = await FakeServer.latest();
    expect(server.ws.url).toBe('wss://interactions-rt.soniox.com/v1/interactions-websocket');
    expect(server.ws.protocols).toEqual({ headers: { Authorization: `Bearer ${API_KEY}` } });

    server.ready();
    const conversation = await connecting;
    expect(server.sent()[0]).toEqual(CREATE);
    expect(conversation.getSnapshot().status).toBe('live');
    expect(conversation.interactionId).toBe('int-1');
    conversation.close();
  });

  it('resumes, counting initial_state as already sent', async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const connecting = client.realtime.connectConversation(
      { type: 'resume', interaction_id: 'old', initial_state: { page: 'home' } },
      { playback: 'none' }
    );
    const server = await FakeServer.latest();
    server.ready();
    const conversation = await connecting;
    expect(server.sent()[0]).toMatchObject({ type: 'resume', interaction_id: 'old' });
    conversation.setAppState('page', 'home');
    await settle();
    expect(server.types()).toEqual(['resume']);
    conversation.close();
  });

  it('joins a grant with its temporary key and sends no start message', async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const connecting = client.realtime.connectConversation(
      { ws_url: 'wss://joined/ws', temp_api_key: 'temp' },
      { playback: 'none' }
    );
    const server = await FakeServer.latest();
    expect(server.ws.url).toBe('wss://joined/ws');
    expect(server.ws.protocols).toEqual({ headers: { Authorization: 'Bearer temp' } });
    server.ready();
    const conversation = await connecting;
    expect(server.types()).toEqual([]);
    server.send({ type: 'tool_start', call_id: 'w', name: 'lookup', arguments: '{}' });
    expect(conversation.getSnapshot().transcript.at(-1)).toMatchObject({ type: 'tool_call', name: 'lookup' });
    conversation.close();
  });

  it('runs a function tool on the server', async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const handler = jest.fn((args: { city: string }) => `sunny in ${args.city}`);
    const connecting = client.realtime.connectConversation(
      {
        ...CREATE,
        tools: [{ type: 'function', name: 'weather', description: 'Weather', parameters: { type: 'object' } }],
      },
      { playback: 'none', tool_handlers: { weather: handler } }
    );
    const server = await FakeServer.latest();
    server.ready();
    const conversation = await connecting;

    server.send(toolCall('c1', 'weather', '{"city":"Oslo"}'));
    await settle();
    expect(handler).toHaveBeenCalledWith({ city: 'Oslo' }, expect.objectContaining({ call_id: 'c1', name: 'weather' }));
    expect(server.sent().at(-1)).toEqual({ type: 'tool_result', call_id: 'c1', result: 'sunny in Oslo' });
    conversation.close();
  });

  it("'none' sends no playback positions", async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const connecting = client.realtime.connectConversation(CREATE, { playback: 'none' });
    const server = await FakeServer.latest();
    server.ready();
    const conversation = await connecting;
    server.send({ type: 'agent_output_start', output_index: 0 });
    server.send({ type: 'agent_output_audio', output_index: 0, audio: btoa('\x01\x02'), timestamps: null });
    server.send({ type: 'agent_output_end', output_index: 0 });
    await jest.advanceTimersByTimeAsync(2000);
    expect(server.types()).toEqual(['create']);
    conversation.close();
  });

  it("'assume_heard' reports each output as fully heard", async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const connecting = client.realtime.connectConversation(CREATE, { playback: 'assume_heard' });
    const server = await FakeServer.latest();
    server.ready();
    const conversation = await connecting;
    server.send({ type: 'agent_output_start', output_index: 0 });
    server.send({ type: 'agent_output_audio', output_index: 0, audio: btoa('\x01\x02\x03\x04'), timestamps: null });
    server.send({ type: 'agent_output_end', output_index: 0 });
    await settle();
    expect(server.sent().filter((m) => m.type === 'position')).toEqual([
      { type: 'position', output_index: 0, played_s: expect.any(Number), done: true },
    ]);
    conversation.close();
  });

  it('a PacedAudioSink forwards audio and reports positions as it plays', async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const written: number[] = [];
    const sink = new PacedAudioSink({ write: (audio) => written.push(audio.byteLength) });
    const connecting = client.realtime.connectConversation(CREATE, { playback: sink });
    const server = await FakeServer.latest();
    server.ready();
    const conversation = await connecting;

    // 24 kHz pcm_s16le: 48,000 bytes are one second.
    server.send({ type: 'agent_output_start', output_index: 0 });
    server.send({ type: 'agent_output_audio', output_index: 0, audio: btoa('\0'.repeat(48000)), timestamps: null });
    server.send({ type: 'agent_output_end', output_index: 0 });
    expect(written).toEqual([48000]);

    await jest.advanceTimersByTimeAsync(600);
    const partial = server.sent().filter((m) => m.type === 'position');
    expect(partial.length).toBeGreaterThan(0);
    expect(partial.at(-1)).toMatchObject({ output_index: 0, done: false });

    await jest.advanceTimersByTimeAsync(1500);
    expect(
      server
        .sent()
        .filter((m) => m.type === 'position')
        .at(-1)
    ).toMatchObject({
      output_index: 0,
      played_s: 1,
      done: true,
    });
    conversation.close();
  });

  it('a hang-up tool sends the final position, then the result, then stop', async () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    const sink = new PacedAudioSink({});
    const connecting = client.realtime.connectConversation(CREATE, {
      playback: sink,
      tool_handlers: {
        hang_up: (_args, call) => {
          call.stopAfterPlayback();
          return 'ok';
        },
      },
    });
    const server = await FakeServer.latest();
    server.ready();
    const conversation = await connecting;
    const onEnded = jest.fn();
    conversation.on('ended', onEnded);

    server.send({ type: 'agent_output_start', output_index: 0 });
    server.send({ type: 'agent_output_audio', output_index: 0, audio: btoa('\0'.repeat(24000)), timestamps: null });
    server.send({ type: 'agent_output_end', output_index: 0 });
    server.send(toolCall('c1', 'hang_up'));
    await settle();
    expect(server.types()).toEqual(['create']);

    await jest.advanceTimersByTimeAsync(1000);
    const types = server.types();
    expect(types.slice(-3)).toEqual(['position', 'tool_result', 'stop']);
    expect(server.sent().find((m) => m.type === 'position' && m.done === true)).toMatchObject({ played_s: 0.5 });

    server.send({ type: 'interaction_ended', reason: 'client_stop', message: null });
    expect(onEnded).toHaveBeenCalled();
  });

  it('requires playback', () => {
    const client = new SonioxNodeClient({ api_key: API_KEY });
    // @ts-expect-error playback is required: there is no silent default
    void client.realtime.connectConversation(CREATE, {}).catch(() => {});
    // @ts-expect-error options are required
    void client.realtime.connectConversation(CREATE).catch(() => {});
  });
});

describe('connectConversation (standalone)', () => {
  const saved = { ...process.env };

  beforeEach(() => {
    installMockWebSocket();
    jest.useFakeTimers();
    delete process.env['SONIOX_API_KEY'];
    delete process.env['SONIOX_INTERACTIONS_WS_URL'];
    delete process.env['SONIOX_REGION'];
    delete process.env['SONIOX_BASE_DOMAIN'];
  });

  afterEach(() => {
    process.env = { ...saved };
    restoreMockWebSocket();
    jest.useRealTimers();
  });

  it('joins a grant without an API key', async () => {
    const connecting = connectConversation(
      { ws_url: 'wss://joined/ws', temp_api_key: 'temp', initial_state: { page: 'home' } },
      { playback: 'none' }
    );
    const server = await FakeServer.latest();
    expect(server.ws.url).toBe('wss://joined/ws');
    expect(server.ws.protocols).toEqual({ headers: { Authorization: 'Bearer temp' } });
    server.ready();
    const conversation = await connecting;
    expect(conversation.getSnapshot().status).toBe('live');
    conversation.setAppState('page', 'home');
    await settle();
    expect(server.types()).toEqual([]);
    conversation.close();
  });

  it('gives the on listeners ready and the messages that come with it, before it resolves', async () => {
    const seen: string[] = [];
    const connecting = connectConversation(
      { ws_url: 'wss://joined/ws', temp_api_key: 'temp' },
      {
        playback: 'none',
        on: {
          ready: (ready, info) => seen.push(`ready ${ready.interaction_id} #${info.connection}`),
          message: ({ dir, message }) => seen.push(`${dir} ${message.type}`),
          agent_output_audio: (audio, message) => seen.push(`audio ${message.output_index} ${audio.byteLength}`),
        },
      }
    );
    const server = await FakeServer.latest();
    // The opening output arrives right behind interaction_ready, before the promise settles.
    server.ready();
    server.send({ type: 'agent_output_start', output_index: 0 });
    server.send({ type: 'agent_output_audio', output_index: 0, audio: btoa('\x01\x02'), timestamps: null });
    expect(seen).toEqual([
      'in interaction_ready',
      'ready int-1 #1',
      'in agent_output_start',
      'in agent_output_audio',
      'audio 0 2',
    ]);
    const conversation = await connecting;
    conversation.close();
  });

  it('gives an on function the controller, so a ready listener can close it', async () => {
    let seen: unknown = null;
    const connecting = connectConversation(
      { ws_url: 'wss://joined/ws', temp_api_key: 'temp' },
      {
        playback: 'none',
        on: (controller) => {
          seen = controller;
          return {
            ready: (ready) => {
              if (ready.output_format !== 'mulaw') controller.close();
            },
          };
        },
      }
    );
    const server = await FakeServer.latest();
    server.ready();
    const conversation = await connecting;
    expect(seen).toBe(conversation);
    expect(conversation.getSnapshot()).toMatchObject({
      status: 'ended',
      end: { cause: 'closed', reason: null, message: null },
    });
  });

  it('takes a top-level signal for the session, below session_options.signal', async () => {
    const abort = new AbortController();
    const connecting = connectConversation(
      { ws_url: 'wss://joined/ws', temp_api_key: 'temp' },
      { playback: 'none', signal: abort.signal }
    );
    await FakeServer.latest();
    abort.abort();
    await expect(connecting).rejects.toMatchObject({ name: 'AbortError' });

    const outer = new AbortController();
    const inner = new AbortController();
    const second = connectConversation(
      { ws_url: 'wss://joined/ws', temp_api_key: 'temp' },
      { playback: 'none', signal: outer.signal, session_options: { signal: inner.signal } }
    );
    const server = await FakeServer.latest();
    outer.abort();
    server.ready();
    const conversation = await second;
    expect(conversation.getSnapshot().status).toBe('live');
    conversation.close();
  });

  it('hands a ReportedAudioSink the audio with its message', async () => {
    const written: [number, number, unknown][] = [];
    const playback = new ReportedAudioSink({
      write: (audio, i, message) => written.push([i, audio.byteLength, message.timestamps]),
    });
    const connecting = connectConversation({ ws_url: 'wss://joined/ws', temp_api_key: 'temp' }, { playback });
    const server = await FakeServer.latest();
    server.ready({ output_format: 'mulaw', output_sample_rate: 8000 });
    const conversation = await connecting;
    const timestamps = [{ text: 'Hi', start_s: 0, end_s: 0.2 }];
    server.send({ type: 'agent_output_start', output_index: 0 });
    server.send({ type: 'agent_output_audio', output_index: 0, audio: btoa('\x01\x02\x03'), timestamps });
    expect(written).toEqual([[0, 3, timestamps]]);
    conversation.close();
  });

  it('creates with the given API key at the region URL, and needs a key to create', async () => {
    await expect(connectConversation(CREATE, { playback: 'none' })).rejects.toThrow(/API key/);

    const connecting = connectConversation(CREATE, { playback: 'none', api_key: API_KEY, region: 'eu' });
    const server = await FakeServer.latest();
    expect(server.ws.url).toBe('wss://interactions-rt.eu.soniox.com/v1/interactions-websocket');
    expect(server.ws.protocols).toEqual({ headers: { Authorization: `Bearer ${API_KEY}` } });
    server.ready();
    const conversation = await connecting;
    expect(server.sent()[0]).toEqual(CREATE);
    conversation.close();
  });

  it('reads the API key from SONIOX_API_KEY', async () => {
    process.env['SONIOX_API_KEY'] = 'env-key';
    const connecting = connectConversation(CREATE, { playback: 'none' });
    const server = await FakeServer.latest();
    expect(server.ws.protocols).toEqual({ headers: { Authorization: 'Bearer env-key' } });
    server.ready();
    (await connecting).close();
  });
});

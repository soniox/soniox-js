import {
  InteractionListResult,
  SonioxInteraction,
  SonioxInteractionsAPI,
  toClientGrant,
} from '../../src/async/interactions';
import { SonioxHttpError } from '../../src/http/errors';
import type { HttpClient } from '../../src/http';
import type { SonioxInteractionData } from '../../src/types/public';

const httpError = (statusCode: number, body: object) =>
  new SonioxHttpError({
    code: 'http_error',
    message: `HTTP ${statusCode}`,
    url: 'https://api.soniox.com/v1/interactions/x',
    method: 'DELETE',
    statusCode,
    headers: {},
    bodyText: JSON.stringify(body),
  });

const interactionData = (overrides: Partial<SonioxInteractionData> = {}): SonioxInteractionData => ({
  interaction_id: '3f9d1c2e-7b0a-4f7e-9a51-2c64d0b8e1aa',
  model: 'omnio-v1',
  created_at: '2026-11-18T15:00:00Z',
  connected_at: '2026-11-18T15:00:05Z',
  ended_at: '2026-11-18T15:04:00Z',
  duration_ms: 235000,
  max_duration_ms: 3600000,
  status: 'completed',
  end_reason: 'client_stop',
  end_reason_message: null,
  client_reference_id: 'call_1',
  resumed_from: null,
  ...overrides,
});

const created = {
  interaction_id: 'new',
  model: 'omnio-v1',
  ws_url: 'wss://interactions-rt.soniox.com/v1/interactions-websocket?interaction_id=new',
  temp_api_key: 'temp',
  max_duration_ms: 3600000,
  expires_at: '2026-11-18T15:04:12Z',
  resumed_from: null,
};

const ok = (data: unknown) => ({ status: 200, headers: {}, data });

function setup(...responses: unknown[]): { api: SonioxInteractionsAPI; request: jest.Mock; http: HttpClient } {
  const request = jest.fn();
  for (const r of responses) {
    if (r instanceof Error) request.mockRejectedValueOnce(r);
    else request.mockResolvedValueOnce(ok(r));
  }
  const http: HttpClient = { request };
  return { api: new SonioxInteractionsAPI(http), request, http };
}

describe('SonioxInteractionsAPI', () => {
  it('create posts the payload and returns the grant', async () => {
    const { api, request } = setup(created);
    const payload = {
      model: 'omnio-v1',
      voice: 'Emma',
      instructions: 'Be brief.',
      opening: { mode: 'agent' as const, text: 'Hi!' },
    };

    await expect(api.create(payload)).resolves.toEqual(created);
    expect(request).toHaveBeenCalledWith({ method: 'POST', path: '/v1/interactions', body: payload });
  });

  it('resume posts to the resume path of an id or anything carrying one', async () => {
    const { api, request } = setup(created, created);

    await api.resume('old', { opening: { mode: 'agent' } });
    await api.resume({ interaction_id: 'old2' });

    expect(request.mock.calls.map(([r]) => [r.path, r.body])).toEqual([
      ['/v1/interactions/old/resume', { opening: { mode: 'agent' } }],
      ['/v1/interactions/old2/resume', {}],
    ]);
  });

  describe('resume with wait_for_end_ms', () => {
    const ending = () => httpError(409, { error_type: 'interaction_in_progress' });

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('sends the request again while the interaction is still ending', async () => {
      const { api, request } = setup(ending(), ending(), created);
      const resumed = api.resume('old', {}, { wait_for_end_ms: 5000 });
      await jest.advanceTimersByTimeAsync(200);
      expect(request).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(400);
      await expect(resumed).resolves.toEqual(created);
      expect(request).toHaveBeenCalledTimes(3);
    });

    it('throws the last interaction_in_progress error when the time runs out', async () => {
      const { api, request } = setup(ending(), ending(), ending(), created);
      const resumed = api.resume('old', {}, { wait_for_end_ms: 500 });
      const rejected = expect(resumed).rejects.toMatchObject({ statusCode: 409, errorType: 'interaction_in_progress' });
      await jest.advanceTimersByTimeAsync(1000);
      await rejected;
      // At 0, 200 and 500 ms: the last wait is cut to the time left.
      expect(request).toHaveBeenCalledTimes(3);
    });

    it('does not retry another error, nor without the option', async () => {
      const notFound = setup(httpError(404, { error_type: 'interaction_not_found' }), created);
      await expect(notFound.api.resume('old', {}, { wait_for_end_ms: 5000 })).rejects.toMatchObject({
        statusCode: 404,
      });
      expect(notFound.request).toHaveBeenCalledTimes(1);

      const once = setup(ending(), created);
      await expect(once.api.resume('old')).rejects.toMatchObject({ statusCode: 409 });
      expect(once.request).toHaveBeenCalledTimes(1);
    });

    it('stops waiting when the signal aborts', async () => {
      const { api, request } = setup(ending(), created);
      const abort = new AbortController();
      const resumed = api.resume('old', {}, { wait_for_end_ms: 5000, signal: abort.signal });
      const rejected = expect(resumed).rejects.toThrow('stop');
      await jest.advanceTimersByTimeAsync(50);
      abort.abort(new Error('stop'));
      await rejected;
      expect(request).toHaveBeenCalledTimes(1);
    });

    it('passes the option through resumeGrant, and rejects an invalid one', async () => {
      const { api, request } = setup(ending(), created);
      const grant = api.resumeGrant('old', {}, { wait_for_end_ms: 1000 });
      await jest.advanceTimersByTimeAsync(200);
      await expect(grant).resolves.toMatchObject({ interaction_id: created.interaction_id });
      expect(request).toHaveBeenCalledTimes(2);
      await expect(api.resume('old', {}, { wait_for_end_ms: -1 })).rejects.toThrow(TypeError);
    });
  });

  it('keeps an id from escaping its path segment', async () => {
    const { api, request } = setup(created);
    await api.resume('../files');
    expect(request.mock.calls[0][0].path).toBe('/v1/interactions/..%2Ffiles/resume');
  });

  it('get returns an interaction with its config, or null on 404', async () => {
    const config = { voice: 'Emma' };
    const { api } = setup(interactionData({ config }), httpError(404, { error_type: 'interaction_not_found' }));

    const interaction = await api.get('id');
    expect(interaction).toBeInstanceOf(SonioxInteraction);
    expect(interaction?.config).toEqual(config);
    await expect(api.get('missing')).resolves.toBeNull();
  });

  it('get rethrows other errors', async () => {
    const { api } = setup(httpError(500, { error_type: 'internal_error' }));
    await expect(api.get('id')).rejects.toBeInstanceOf(SonioxHttpError);
  });

  it('list iterates over every page, keeping the limit', async () => {
    const { api, request } = setup(
      { interactions: [interactionData({ interaction_id: 'a' })], next_page_cursor: 'c1' },
      { interactions: [interactionData({ interaction_id: 'b' })], next_page_cursor: null }
    );

    const result = await api.list({ limit: 1 });
    expect(result).toBeInstanceOf(InteractionListResult);
    expect(result.isPaged()).toBe(true);
    const ids: string[] = [];
    for await (const interaction of result) ids.push(interaction.interaction_id);

    expect(ids).toEqual(['a', 'b']);
    expect(request.mock.calls.map(([r]) => r.query)).toEqual([
      { limit: 1, cursor: undefined },
      { limit: 1, cursor: 'c1' },
    ]);
  });

  it('list treats a missing next_page_cursor as the last page', async () => {
    const { api } = setup({ interactions: [] });
    const result = await api.list();
    expect(result.next_page_cursor).toBeNull();
    expect(result.toJSON()).toEqual({ interactions: [], next_page_cursor: null });
  });

  it('transcript iterates over every page, sending sort only first', async () => {
    const { api, request } = setup(
      { transcript: [{ type: 'user_input', text: 'hi' }], next_page_cursor: 'c1' },
      { transcript: [{ type: 'agent_output', text: 'hello' }], next_page_cursor: null }
    );

    const types: string[] = [];
    for await (const item of await api.getTranscript('id', { sort: 'sequence_desc', limit: 1 })) types.push(item.type);

    expect(types).toEqual(['user_input', 'agent_output']);
    expect(request.mock.calls.map(([r]) => [r.path, r.query])).toEqual([
      ['/v1/interactions/id/transcript', { limit: 1, sort: 'sequence_desc', cursor: undefined }],
      ['/v1/interactions/id/transcript', { limit: 1, cursor: 'c1' }],
    ]);
  });

  it('delete sends detach_continuations, and succeeds on 404', async () => {
    const { api, request } = setup(null, httpError(404, { error_type: 'interaction_not_found' }));

    await api.delete('id', { detach_continuations: true });
    await expect(api.delete('gone')).resolves.toBeUndefined();

    expect(request.mock.calls[0][0]).toEqual({
      method: 'DELETE',
      path: '/v1/interactions/id',
      query: { detach_continuations: true },
    });
  });

  it('delete surfaces a conflict with its error type', async () => {
    const { api } = setup(httpError(409, { error_type: 'interaction_has_continuations' }));
    const error = await api.delete('id').catch((e: unknown) => e);
    expect((error as SonioxHttpError).errorType).toBe('interaction_has_continuations');
  });

  it('listModels returns the model list', async () => {
    const models = [{ id: 'omnio-v1', name: 'Omnio v1', voices: [], supports_voice_cloning: false, languages: [] }];
    const { api, request } = setup({ models });

    await expect(api.listModels()).resolves.toEqual(models);
    expect(request.mock.calls[0][0].path).toBe('/v1/interaction-models');
  });

  it('passes the abort signal through', async () => {
    const { api, request } = setup(created);
    const signal = new AbortController().signal;
    await api.create({ model: 'm', voice: 'v', instructions: 'i' }, { signal });
    expect(request.mock.calls[0][0].signal).toBe(signal);
  });
});

describe('SonioxInteraction', () => {
  it('serializes to its data, without the HTTP client', () => {
    const data = interactionData();
    const interaction = new SonioxInteraction(data, { request: jest.fn() });
    expect(JSON.parse(JSON.stringify(interaction))).toEqual(data);
  });

  it('carries every field of its data, those the types do not list yet included', () => {
    const data = { ...interactionData({ config: { voice: 'Emma' } }), future_field: 1 };
    const interaction = new SonioxInteraction(data, { request: jest.fn() });

    expect(interaction.status).toBe('completed');
    expect(interaction.config).toEqual({ voice: 'Emma' });
    expect(interaction.toJSON()).toEqual(data);
    expect(Object.keys(interaction)).not.toContain('_http');
  });

  it('resumes, reads its transcript and deletes itself by its id', async () => {
    const { request, http } = setup(created, { transcript: [] }, null);
    const interaction = new SonioxInteraction(interactionData({ interaction_id: 'self' }), http);

    await interaction.resume();
    await interaction.getTranscript();
    await interaction.delete();

    expect(request.mock.calls.map(([r]) => `${r.method} ${r.path}`)).toEqual([
      'POST /v1/interactions/self/resume',
      'GET /v1/interactions/self/transcript',
      'DELETE /v1/interactions/self',
    ]);
  });
});

describe('grants', () => {
  const base = { model: 'omnio-v1', voice: 'Emma', instructions: 'Help.' };
  const secretTool = {
    type: 'webhook' as const,
    name: 'lookup',
    description: 'd',
    parameters: {},
    url: 'https://example.com/hook',
    headers: { Authorization: 'Bearer secret' },
  };

  it('createGrant pins the browser audio defaults', async () => {
    const { api, request } = setup(created);
    await api.createGrant(base);
    expect(request.mock.calls[0][0].body).toEqual({
      ...base,
      input_audio_format: 'pcm_s16le',
      input_sample_rate: 16000,
      output_audio_format: 'pcm_s16le',
      output_sample_rate: 24000,
    });
  });

  it('createGrant lets user values win and does not pin a rate for another format', async () => {
    const { api, request } = setup(created);
    await api.createGrant({
      ...base,
      input_audio_format: 'mulaw',
      input_sample_rate: undefined,
      output_sample_rate: 16000,
    });
    const body = request.mock.calls[0][0].body;
    expect(body.input_audio_format).toBe('mulaw');
    expect(body).not.toHaveProperty('input_sample_rate');
    expect(body.output_audio_format).toBe('pcm_s16le');
    expect(body.output_sample_rate).toBe(16000);
  });

  it('createGrant returns only browser-safe fields, with initial_state', async () => {
    const { api } = setup(created);
    const grant = await api.createGrant({
      ...base,
      initial_state: { cart: '2 items' },
      tools: [
        secretTool,
        { type: 'function', name: 'open_cart', description: 'd', parameters: {} },
        { type: 'mcp', server_label: 'crm', url: 'https://example.com/mcp' },
      ],
    });
    expect(grant).toEqual({
      interaction_id: 'new',
      ws_url: created.ws_url,
      temp_api_key: 'temp',
      expires_at: created.expires_at,
      model: 'omnio-v1',
      max_duration_ms: 3600000,
      initial_state: { cart: '2 items' },
    });
    expect(JSON.stringify(grant)).not.toContain('secret');
    expect(JSON.stringify(grant)).not.toContain('example.com/hook');
  });

  it('resumeGrant sets resumed_from and echoes initial_state', async () => {
    const { api, request } = setup({ ...created, resumed_from: 'old' });
    const grant = await api.resumeGrant('old', { initial_state: { a: null } });
    expect(request.mock.calls[0][0]).toMatchObject({ path: '/v1/interactions/old/resume' });
    expect(grant.resumed_from).toBe('old');
    expect(grant.initial_state).toEqual({ a: null });
  });

  it('resumeGrant leaves initial_state out when none is given', async () => {
    const { api } = setup({ ...created, resumed_from: 'old' });
    const grant = await api.resumeGrant('old');
    expect(grant).not.toHaveProperty('initial_state');
  });

  it('toClientGrant omits resumed_from for a new interaction', () => {
    expect(toClientGrant(created)).not.toHaveProperty('resumed_from');
  });

  it('createGrant sets no audio formats for the webrtc transport', async () => {
    const { api, request } = setup(created);
    await api.createGrant({ ...base, transport: 'webrtc' });
    expect(request.mock.calls[0][0].body).toEqual({ ...base, transport: 'webrtc' });
  });

  it('toClientGrant carries webrtc_url and ice_servers, and leaves them out when null', () => {
    const ice_servers = [{ urls: ['turn:turn.example:3478'], username: 'u', credential: 'c' }];
    const grant = toClientGrant({ ...created, webrtc_url: 'https://rt.example/webrtc', ice_servers });
    expect(grant.webrtc_url).toBe('https://rt.example/webrtc');
    expect(grant.ice_servers).toEqual(ice_servers);
    const plain = toClientGrant({ ...created, webrtc_url: null, ice_servers: null });
    expect(plain).not.toHaveProperty('webrtc_url');
    expect(plain).not.toHaveProperty('ice_servers');
  });
});

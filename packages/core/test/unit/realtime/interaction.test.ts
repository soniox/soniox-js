import {
  AbortError,
  AuthError,
  ConnectionError,
  INTERACTION_SERVER_MESSAGE_TYPES,
  MAX_AUDIO_MESSAGE_BYTES,
  InteractionSession,
  NetworkError,
  StateError,
  isInteractionServerError,
  resolveInteractionWsUrl,
  type InteractionIteratedMessage,
  type InteractionServerError,
  type InteractionSessionError,
  type InteractionToolResultOutcome,
} from '@soniox/core';
import {
  MockWebSocket,
  getLastMockWebSocket,
  installMockWebSocket,
  restoreMockWebSocket,
} from '../../utils/mock-websocket';

const READY = {
  type: 'interaction_ready',
  interaction_id: 'int-1',
  input_sample_rate: 16000,
  output_sample_rate: 24000,
  output_format: 'pcm_s16le',
};
const ENDED = { type: 'interaction_ended', reason: 'client_stop', message: null };
const AUTH_ERROR = {
  type: 'error',
  error_code: 401,
  error_type: 'unauthenticated',
  error_message: 'Invalid API key.',
};

function serverSends(ws: MockWebSocket, message: object): void {
  ws.message(JSON.stringify(message));
}

function sentJson(ws: MockWebSocket): unknown[] {
  return ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d));
}

/** A joined session that is ready, and its socket. */
async function readySession(): Promise<{ session: InteractionSession; ws: MockWebSocket }> {
  const session = InteractionSession.join({ ws_url: 'wss://interactions/ws?id=1', temp_api_key: 'temp' });
  const connecting = session.connect();
  const ws = getLastMockWebSocket()!;
  ws.open();
  serverSends(ws, READY);
  await connecting;
  return { session, ws };
}

describe('resolveInteractionWsUrl', () => {
  it('keeps an absolute ws(s) URL as it is', () => {
    expect(resolveInteractionWsUrl('wss://api.test/ws?id=1')).toBe('wss://api.test/ws?id=1');
    expect(resolveInteractionWsUrl('ws://api.test/ws', 'https://app.test/')).toBe('ws://api.test/ws');
  });

  it('resolves a relative URL against the base, mapping http(s) to ws(s)', () => {
    expect(resolveInteractionWsUrl('/api/ws?id=1', 'https://app.test/page')).toBe('wss://app.test/api/ws?id=1');
    expect(resolveInteractionWsUrl('ws?id=1', 'http://app.test/a/b')).toBe('ws://app.test/a/ws?id=1');
    expect(resolveInteractionWsUrl('https://proxy.test/ws')).toBe('wss://proxy.test/ws');
  });

  it('throws a TypeError for a relative URL without a base, or another scheme', () => {
    expect(() => resolveInteractionWsUrl('/api/ws')).toThrow(/not an absolute URL/);
    expect(() => resolveInteractionWsUrl('ftp://x.test/ws')).toThrow(TypeError);
  });
});

describe('InteractionSession', () => {
  beforeEach(() => {
    installMockWebSocket();
    jest.useFakeTimers();
  });

  afterEach(() => {
    restoreMockWebSocket();
    jest.useRealTimers();
  });

  describe('connect', () => {
    it('joins a relative ws_url resolved against location.href', () => {
      const session = InteractionSession.join({ ws_url: '/api/ws?id=1', temp_api_key: 'k' });
      void session.connect().catch(() => {});
      const ws = getLastMockWebSocket()!;
      expect(ws.url).toBe(new URL('/api/ws?id=1', location.href).href.replace(/^http/, 'ws'));
      session.close();
    });

    it('joins with the grant and sends nothing first', async () => {
      const { session, ws } = await readySession();

      expect(ws.url).toBe('wss://interactions/ws?id=1');
      expect(ws.protocols).toEqual(['soniox-api-key', 'temp']);
      expect(ws.sent).toEqual([]);
      expect(session.state).toBe('ready');
      expect(session.interactionId).toBe('int-1');
    });

    it('resolves with interaction_ready, keeping fields the types do not list', async () => {
      const session = InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'k' });
      const connecting = session.connect();
      const ws = getLastMockWebSocket()!;
      ws.open();
      serverSends(ws, { ...READY, future_field: 1 });

      await expect(connecting).resolves.toMatchObject({ future_field: 1 });
    });

    it('sends the create message first when creating', async () => {
      const session = new InteractionSession('project-key', 'wss://endpoint', {
        type: 'create',
        model: 'omnio-v1',
        voice: 'Emma',
        instructions: 'Be brief.',
        typing_enabled: true,
      });
      const connecting = session.connect();
      const ws = getLastMockWebSocket()!;
      ws.open();

      expect(sentJson(ws)).toEqual([
        { type: 'create', model: 'omnio-v1', voice: 'Emma', instructions: 'Be brief.', typing_enabled: true },
      ]);
      expect(session.state).toBe('connecting');

      serverSends(ws, READY);
      await connecting;
      expect(session.state).toBe('ready');
    });

    it('sends the resume message first when resuming', async () => {
      const session = new InteractionSession('project-key', 'wss://endpoint', {
        type: 'resume',
        interaction_id: 'old',
        opening: { mode: 'agent' },
      });
      void session.connect();
      const ws = getLastMockWebSocket()!;
      ws.open();

      expect(sentJson(ws)).toEqual([{ type: 'resume', interaction_id: 'old', opening: { mode: 'agent' } }]);
    });

    it('rejects with the mapped error when an error message comes before ready', async () => {
      const session = InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'used' });
      const onError = jest.fn();
      session.on('error', onError);
      const connecting = session.connect();
      const ws = getLastMockWebSocket()!;
      ws.open();
      serverSends(ws, AUTH_ERROR);

      const error = await connecting.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AuthError);
      expect((error as AuthError).errorType).toBe('unauthenticated');
      expect(session.state).toBe('error');
      expect(ws.closeCode).toBe(1000);
      expect(onError).toHaveBeenCalledTimes(1);
    });

    it('reports an error message with the message as typed raw', async () => {
      const { session, ws } = await readySession();
      const errors: InteractionSessionError[] = [];
      session.on('error', (error) => errors.push(error));
      serverSends(ws, {
        type: 'error',
        error_code: 500,
        error_type: 'internal_error',
        error_message: 'Something failed.',
        request_id: 'req-1',
        validation_errors: [{ error_type: 'missing', location: 'voice', message: 'Field required' }],
      });
      expect(errors).toEqual([]);
      serverSends(ws, { type: 'interaction_ended', reason: 'server_error', message: 'Internal.' });

      expect(session.state).toBe('error');
      const [error] = errors;
      expect(error).toBeInstanceOf(NetworkError);
      expect(isInteractionServerError(error)).toBe(true);
      if (!isInteractionServerError(error)) return;
      // Typed: no casts from here on.
      const raw: InteractionServerError['raw'] = error.raw;
      expect(raw.error_type).toBe('internal_error');
      expect(raw.request_id).toBe('req-1');
      expect(raw.validation_errors?.[0]?.location).toBe('voice');
      expect(isInteractionServerError(new ConnectionError('x'))).toBe(false);
      expect(isInteractionServerError(new Error('x'))).toBe(false);
    });

    it('rejects when the socket closes before ready', async () => {
      const session = InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'k' });
      const connecting = session.connect();
      const ws = getLastMockWebSocket()!;
      ws.open();
      ws.close('gone');

      await expect(connecting).rejects.toThrow(
        new ConnectionError('The connection closed before the interaction was ready')
      );
      expect(session.state).toBe('error');
    });

    it('rejects when interaction_ready does not arrive in time', async () => {
      const session = InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'k' }, { ready_timeout_ms: 1000 });
      const connecting = session.connect();
      getLastMockWebSocket()!.open();
      jest.advanceTimersByTime(1000);

      await expect(connecting).rejects.toBeInstanceOf(ConnectionError);
    });

    it('rejects with AbortError when aborted while connecting', async () => {
      const controller = new AbortController();
      const session = InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'k' }, { signal: controller.signal });
      const connecting = session.connect();
      controller.abort();

      await expect(connecting).rejects.toBeInstanceOf(AbortError);
      expect(session.state).toBe('cancelled');
    });

    it('refuses to connect twice', async () => {
      const { session } = await readySession();
      await expect(session.connect()).rejects.toBeInstanceOf(StateError);
    });
  });

  describe('receiving', () => {
    it('emits server messages under their wire type', async () => {
      const { session, ws } = await readySession();
      const onToolCall = jest.fn();
      session.on('tool_call', onToolCall);
      const call = { type: 'tool_call', call_id: 'c1', name: 'show', arguments: '{}' };
      serverSends(ws, call);

      expect(onToolCall).toHaveBeenCalledWith(call);
    });

    it('decodes agent_output_audio', async () => {
      const { session, ws } = await readySession();
      const onAudio = jest.fn();
      session.on('agent_output_audio', onAudio);
      const message = { type: 'agent_output_audio', output_index: 0, audio: btoa('\x01\x02\x03'), timestamps: null };
      serverSends(ws, message);

      expect(onAudio).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]), message);
    });

    it('emits messages of unknown types as unknown', async () => {
      const { session, ws } = await readySession();
      const onUnknown = jest.fn();
      session.on('unknown', onUnknown);
      serverSends(ws, { type: 'brand_new', x: 1 });

      expect(onUnknown).toHaveBeenCalledWith({ type: 'brand_new', x: 1 });
    });

    it('ignores text that is not a typed JSON object', async () => {
      const { session, ws } = await readySession();
      const onUnknown = jest.fn();
      session.on('unknown', onUnknown);
      ws.message('not json');
      ws.message('[1]');
      ws.message('{"no_type":1}');

      expect(onUnknown).not.toHaveBeenCalled();
      expect(session.state).toBe('ready');
    });

    it('knows every server message type of the generated list', async () => {
      const { session, ws } = await readySession();
      const onUnknown = jest.fn();
      session.on('unknown', onUnknown);
      for (const type of INTERACTION_SERVER_MESSAGE_TYPES.filter((t) => t !== 'error' && t !== 'interaction_ended')) {
        serverSends(ws, { type, call_id: 'c', audio: '' });
      }
      expect(onUnknown).not.toHaveBeenCalled();
    });

    it('emits each known server message as message, before its own event', async () => {
      const session = InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'k' });
      const order: string[] = [];
      session.on('message', (message) => order.push(`message:${message.type}`));
      session.on('interaction_ready', () => order.push('interaction_ready'));
      session.on('state_change', ({ new_state }) => order.push(`state:${new_state}`));
      session.on('tool_call', () => order.push('tool_call'));
      session.on('agent_output_audio', () => order.push('agent_output_audio'));
      session.on('unknown', () => order.push('unknown'));
      session.on('error', () => order.push('error'));
      const connecting = session.connect();
      const ws = getLastMockWebSocket()!;
      ws.open();
      serverSends(ws, READY);
      await connecting;
      serverSends(ws, { type: 'tool_call', call_id: 'c1', name: 'show', arguments: '{}' });
      serverSends(ws, { type: 'agent_output_audio', output_index: 0, audio: btoa('\x01'), timestamps: null });
      serverSends(ws, { type: 'brand_new' });
      serverSends(ws, AUTH_ERROR);
      serverSends(ws, { type: 'interaction_ended', reason: 'invalid_request', message: null });

      expect(order).toEqual([
        'state:connecting',
        'message:interaction_ready',
        'state:ready',
        'interaction_ready',
        'message:tool_call',
        'tool_call',
        'message:agent_output_audio',
        'agent_output_audio',
        'unknown',
        'message:error',
        'message:interaction_ended',
        'state:error',
        'error',
      ]);
    });

    it('passes the message event the same object as the typed event', async () => {
      const { session, ws } = await readySession();
      const onMessage = jest.fn();
      const onInput = jest.fn();
      session.on('message', onMessage);
      session.on('user_input', onInput);
      serverSends(ws, { type: 'user_input', text: 'hi', typed: false });

      expect(onMessage).toHaveBeenCalledWith({ type: 'user_input', text: 'hi', typed: false });
      expect(onMessage.mock.calls[0][0]).toBe(onInput.mock.calls[0][0]);
    });

    it('iterates over messages and ends after interaction_ended', async () => {
      const { session, ws } = await readySession();
      const seen: InteractionIteratedMessage['type'][] = [];
      const done = (async () => {
        for await (const message of session) {
          // @ts-expect-error The iterator throws an error message instead of yielding it
          expect(message.type === 'error').toBe(false);
          seen.push(message.type);
        }
      })();
      serverSends(ws, { type: 'user_input', text: 'hi', typed: false });
      serverSends(ws, { type: 'brand_new' });
      serverSends(ws, ENDED);
      await done;

      expect(seen).toEqual(['user_input', 'interaction_ended']);
    });

    it('fails with a server error after ERROR_END_GRACE_MS when no interaction_ended follows it', async () => {
      const { session, ws } = await readySession();
      const onError = jest.fn();
      session.on('error', onError);
      serverSends(ws, { ...AUTH_ERROR, error_code: 500, error_type: 'internal_error' });
      jest.advanceTimersByTime(999);
      expect(session.state).toBe('ready');

      jest.advanceTimersByTime(1);
      expect(session.state).toBe('error');
      expect(onError).toHaveBeenCalledTimes(1);
      expect(isInteractionServerError(onError.mock.calls[0][0])).toBe(true);
    });

    it('fails with a server error, not a connection error, when the socket closes after it', async () => {
      const { session, ws } = await readySession();
      const onError = jest.fn();
      session.on('error', onError);
      serverSends(ws, { ...AUTH_ERROR, error_code: 500, error_type: 'internal_error' });
      ws.close('closed');

      expect(session.state).toBe('error');
      expect(isInteractionServerError(onError.mock.calls[0][0])).toBe(true);
    });

    it('fails on a socket drop after ready', async () => {
      const { session, ws } = await readySession();
      const onError = jest.fn();
      session.on('error', onError);
      ws.close('dropped');

      expect(session.state).toBe('error');
      expect(onError.mock.calls[0][0]).toEqual(new ConnectionError('The connection closed unexpectedly'));
    });

    it('reports an error message once, ignoring the close that follows', async () => {
      const { session, ws } = await readySession();
      const onError = jest.fn();
      session.on('error', onError);
      serverSends(ws, { ...AUTH_ERROR, error_code: 500, error_type: 'internal_error' });
      ws.close(1000);

      expect(onError).toHaveBeenCalledTimes(1);
      expect(session.state).toBe('error');
    });
  });

  describe('sending', () => {
    it('throws before the interaction is ready', () => {
      const session = InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'k' });
      expect(() => session.sendUserText('hi')).toThrow(StateError);
      void session.connect();
      getLastMockWebSocket()!.open();
      expect(() => session.sendAudio(new Uint8Array(2))).toThrow(StateError);
    });

    it('sends each JSON message in its wire shape', async () => {
      const { session, ws } = await readySession();
      session.sendUserText('dana@example.com');
      session.sendEvent('user', '{"id":1}', { allow_interrupting_user: true });
      session.sendEvent('system', 'x');
      session.sendState('page', 'home');
      session.sendState('selection', null);
      session.sendToolResult('c1', { result: 'ok' });
      session.sendToolResult('c2', { error: 'nope' });
      session.reportPosition(4, 1.75, false);
      session.stopAgentOutput();

      expect(sentJson(ws)).toEqual([
        { type: 'user_text', text: 'dana@example.com' },
        { type: 'event', source: 'user', content: '{"id":1}', allow_interrupting_user: true },
        { type: 'event', source: 'system', content: 'x' },
        { type: 'state', name: 'page', content: 'home' },
        { type: 'state', name: 'selection', content: null },
        { type: 'tool_result', call_id: 'c1', result: 'ok' },
        { type: 'tool_result', call_id: 'c2', error: 'nope' },
        { type: 'position', output_index: 4, played_s: 1.75, done: false },
        { type: 'stop_agent_output' },
      ]);
    });

    it('reports each JSON message it sends as sent, and no audio', async () => {
      const { session, ws } = await readySession();
      const onSent = jest.fn();
      session.on('sent', onSent);
      session.sendAudio(new Uint8Array(4));
      session.sendUserText('hi');
      session.sendEvent('user', 'tap');
      session.sendState('page', 'home');
      session.sendToolResult('c1', { result: 'ok' });
      session.reportPosition(0, 1, true);
      session.stopAgentOutput();
      void session.stop();
      session.reportPosition(1, 0.5, true);

      expect(onSent.mock.calls.map(([message]) => message)).toEqual(sentJson(ws));
      expect(onSent.mock.calls.map(([message]) => message.type)).toEqual([
        'user_text',
        'event',
        'state',
        'tool_result',
        'position',
        'stop_agent_output',
        'stop',
        'position',
      ]);
    });

    it('reports the create and resume messages as sent', () => {
      const create = { type: 'create', model: 'omnio-v1', voice: 'Emma' } as const;
      const resume = { type: 'resume', interaction_id: 'old' } as const;
      for (const start of [create, resume]) {
        const session = new InteractionSession('project-key', 'wss://endpoint', start);
        const onSent = jest.fn();
        session.on('sent', onSent);
        void session.connect();
        getLastMockWebSocket()!.open();

        expect(onSent.mock.calls).toEqual([[start]]);
      }
    });

    it('does not report a message whose send failed or was dropped', async () => {
      const { session, ws } = await readySession();
      const onSent = jest.fn();
      session.on('sent', onSent);
      session.on('error', () => {});
      serverSends(ws, { type: 'tool_cancel', call_id: 'late' });
      session.sendToolResult('late', { result: 'x' });
      ws.failSendNumber = 1;
      session.sendUserText('x');
      session.sendUserText('after');

      expect(onSent).not.toHaveBeenCalled();
    });

    it('splits audio larger than the server takes in one message', async () => {
      const { session, ws } = await readySession();
      const audio = new Uint8Array(MAX_AUDIO_MESSAGE_BYTES * 2 + 10).map((_, i) => i % 251);
      session.sendAudio(audio.buffer);

      const chunks = ws.sent as Uint8Array[];
      expect(chunks.map((c) => c.byteLength)).toEqual([MAX_AUDIO_MESSAGE_BYTES, MAX_AUDIO_MESSAGE_BYTES, 10]);
      expect(Uint8Array.from(chunks.flatMap((c) => [...c]))).toEqual(audio);
    });

    it('sends nothing for empty audio', async () => {
      const { session, ws } = await readySession();
      expect(session.sendAudio(new Uint8Array(0))).toBe(true);
      expect(ws.sent).toEqual([]);
    });

    it('takes a result or an error as the outcome of a tool call, never both', async () => {
      const { session, ws } = await readySession();
      const outcomes: InteractionToolResultOutcome[] = [
        { result: 'ok' },
        { result: 'ok', error: null },
        { error: 'nope' },
        { result: null, error: 'nope' },
      ];
      outcomes.forEach((outcome, i) => session.sendToolResult(`c${i}`, outcome));
      // @ts-expect-error A result and an error together
      session.sendToolResult('c9', { result: 'ok', error: 'nope' });
      // @ts-expect-error Neither a result nor an error
      session.sendToolResult('c9', {});

      expect(sentJson(ws).slice(0, 4)).toEqual([
        { type: 'tool_result', call_id: 'c0', result: 'ok' },
        { type: 'tool_result', call_id: 'c1', result: 'ok', error: null },
        { type: 'tool_result', call_id: 'c2', error: 'nope' },
        { type: 'tool_result', call_id: 'c3', result: null, error: 'nope' },
      ]);
    });

    it('drops a tool result for a cancelled or closed call', async () => {
      const { session, ws } = await readySession();
      serverSends(ws, { type: 'tool_cancel', call_id: 'late' });
      serverSends(ws, { type: 'tool_result', call_id: 'done', status: 'ok', output: '' });

      expect(session.sendToolResult('late', { result: 'x' })).toBe(false);
      expect(session.sendToolResult('done', { result: 'x' })).toBe(false);
      expect(ws.sent).toEqual([]);
    });

    it('returns false once the session has ended', async () => {
      const { session, ws } = await readySession();
      serverSends(ws, ENDED);

      expect(session.sendUserText('late')).toBe(false);
      expect(session.sendAudio(new Uint8Array(2))).toBe(false);
      expect(ws.sent).toEqual([]);
    });

    it('fails the session when a send throws', async () => {
      const { session, ws } = await readySession();
      const onError = jest.fn();
      session.on('error', onError);
      ws.failSendNumber = 1;

      expect(session.sendUserText('x')).toBe(false);
      expect(session.state).toBe('error');
      expect(onError.mock.calls[0][0]).toBeInstanceOf(ConnectionError);
    });
  });

  describe('stop', () => {
    it('sends stop, still takes position reports, and resolves on interaction_ended', async () => {
      const { session, ws } = await readySession();
      const stopping = session.stop();

      expect(session.state).toBe('ending');
      expect(session.stop()).toBe(stopping);
      expect(session.reportPosition(2, 0.5, true)).toBe(true);
      serverSends(ws, ENDED);

      await expect(stopping).resolves.toEqual(ENDED);
      expect(session.state).toBe('ended');
      expect(sentJson(ws)).toEqual([
        { type: 'stop' },
        { type: 'position', output_index: 2, played_s: 0.5, done: true },
      ]);
      expect(ws.closeCode).toBe(1000);
    });

    it('rejects when the connection drops while ending', async () => {
      const { session, ws } = await readySession();
      session.on('error', () => {});
      const stopping = session.stop();
      ws.close('dropped');

      await expect(stopping).rejects.toBeInstanceOf(ConnectionError);
    });

    it('ends without stop when the server ends the interaction', async () => {
      const { session, ws } = await readySession();
      const onEnded = jest.fn();
      session.on('interaction_ended', onEnded);
      serverSends(ws, { type: 'interaction_ended', reason: 'max_duration', message: null });

      expect(session.state).toBe('ended');
      expect(onEnded).toHaveBeenCalledWith({ type: 'interaction_ended', reason: 'max_duration', message: null });
    });

    it('refuses to stop before ready', async () => {
      const session = InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'k' });
      await expect(session.stop()).rejects.toBeInstanceOf(StateError);
    });
  });

  describe('close', () => {
    it('closes the socket with 1000 and cancels, without an error event', async () => {
      const { session, ws } = await readySession();
      const onError = jest.fn();
      session.on('error', onError);
      session.close();

      expect(session.state).toBe('cancelled');
      expect(ws.closeCode).toBe(1000);
      expect(onError).not.toHaveBeenCalled();
    });

    it('rejects a pending connect', async () => {
      const session = InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'k' });
      const connecting = session.connect();
      session.close();

      await expect(connecting).rejects.toBeInstanceOf(StateError);
    });
  });
});

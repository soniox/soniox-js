import {
  Conversation,
  InteractionToolError,
  PacedAudioSink,
  ReportedAudioSink,
  connectTargetFromGrant,
  defineToolHandlers,
  resolveInteractionPlayback,
  type ConversationConnectTarget,
  type ConversationOptions,
  type ConversationStopWhenQuietOptions,
  type ConversationToolHandlers,
  type ConversationTranscriptItem,
  type ConversationTranscriptToolCall,
  type ConversationTranscriptToolResult,
  type InteractionTranscriptItem,
} from '@soniox/core';

import { FakeAudioSink } from '../../utils/fake-audio-sink';
import { FakeServer, READY, joinTarget } from '../../utils/interaction-server';
import { installMockWebSocket, restoreMockWebSocket } from '../../utils/mock-websocket';

const ENDED = { type: 'interaction_ended', reason: 'client_stop', message: null };

/** A controller on a live connection. */
async function live(options?: ConversationOptions, target?: Omit<ConversationConnectTarget, 'session'>) {
  const controller = new Conversation(options);
  const starting = controller.start(() => joinTarget(target));
  const server = await FakeServer.latest();
  server.ready();
  await starting;
  return { controller, server };
}

async function settle(): Promise<void> {
  await jest.advanceTimersByTimeAsync(0);
}

function toolCall(call_id: string, name: string, args = '{}') {
  return { type: 'tool_call', call_id, name, arguments: args };
}

describe('connectTargetFromGrant', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    installMockWebSocket();
  });
  afterEach(() => {
    restoreMockWebSocket();
    jest.useRealTimers();
  });

  it('joins the grant and carries its initial state and resume to the controller', async () => {
    const target = connectTargetFromGrant(
      {
        ws_url: 'wss://interactions.test/ws/int-1',
        temp_api_key: 'temp',
        initial_state: { page: 'home' },
        resumed_from: 'int-0',
      },
      { auth_transport: 'protocol-list' }
    );
    expect(target).toMatchObject({ initial_state: { page: 'home' }, resumed: true });
    expect(connectTargetFromGrant({ ws_url: 'wss://x', temp_api_key: 'k' })).toMatchObject({
      initial_state: undefined,
      resumed: false,
    });

    const controller = new Conversation();
    const starting = controller.start(() => target);
    const server = await FakeServer.latest();
    expect(server.ws.url).toBe('wss://interactions.test/ws/int-1');
    expect(server.ws.protocols).toEqual(expect.arrayContaining([expect.stringContaining('temp')]));
    server.ready();
    await starting;
    server.send({ type: 'tool_start', call_id: 'c1', name: 'lookup', arguments: '{}' });
    expect(controller.getSnapshot().transcript).toEqual([
      expect.objectContaining({ type: 'tool_call', call_id: 'c1', name: 'lookup', arguments: '{}' }),
    ]);
  });
});

describe('Conversation', () => {
  beforeEach(() => {
    installMockWebSocket();
    jest.useFakeTimers();
  });

  afterEach(() => {
    restoreMockWebSocket();
    jest.useRealTimers();
  });

  describe('start', () => {
    it('goes live at interaction_ready, after flushing the app state', async () => {
      const controller = new Conversation();
      const statuses: string[] = [];
      controller.on('status_change', ({ new_status }) => statuses.push(new_status));
      const onReady = jest.fn();
      controller.on('ready', onReady);
      controller.setAppState('page', 'home');
      controller.setAppState('cart', 'empty');

      const starting = controller.start(() => joinTarget({ initial_state: { cart: 'empty' } }));
      expect(controller.getSnapshot().status).toBe('connecting');
      const server = await FakeServer.latest();
      server.ready();
      const ready = await starting;

      expect(ready.interaction_id).toBe('int-1');
      expect(server.sent()).toEqual([{ type: 'state', name: 'page', content: 'home' }]);
      expect(statuses).toEqual(['connecting', 'live']);
      expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ interaction_id: 'int-1' }), { connection: 1 });
      const snapshot = controller.getSnapshot();
      expect(snapshot).toMatchObject({ status: 'live', interaction_id: 'int-1', connection: 1 });
      expect(snapshot.transcript).toEqual([]);
      expect(controller.appState.getSnapshot().rows.every((r) => r.status === 'sent')).toBe(true);
    });

    it('rejects with the server error before ready, and ends with the error', async () => {
      const controller = new Conversation();
      const events: string[] = [];
      const onError = jest.fn((_error: Error) => events.push('error'));
      controller.on('error', onError);
      controller.on('ended', (end) => events.push(`ended:${end.cause}`));
      const starting = controller.start(() => joinTarget());
      const server = await FakeServer.latest();
      server.ws.open();
      server.send({ type: 'error', error_code: 401, error_type: 'unauthenticated', error_message: 'Bad key.' });

      await expect(starting).rejects.toThrow('Bad key.');
      expect(controller.getSnapshot()).toMatchObject({
        status: 'ended',
        end: { cause: 'error', reason: null, message: 'Bad key.' },
      });
      expect(onError).toHaveBeenCalledWith(controller.getSnapshot().error);
      expect(controller.getSnapshot().error?.message).toBe('Bad key.');
      expect(events).toEqual(['error', 'ended:error']);
    });

    it('rejects when connect throws', async () => {
      const controller = new Conversation();
      await expect(
        controller.start(() => {
          throw new Error('no grant');
        })
      ).rejects.toThrow('no grant');
      expect(controller.getSnapshot()).toMatchObject({
        status: 'ended',
        end: { cause: 'error', reason: null, message: 'no grant' },
      });
      expect(controller.getSnapshot().error?.message).toBe('no grant');

      // The next start clears it.
      const starting = controller.start(() => joinTarget());
      expect(controller.getSnapshot()).toMatchObject({ status: 'connecting', error: null, end: null });
      (await FakeServer.latest()).ready();
      await starting;
    });

    it('refuses to start twice', async () => {
      const { controller } = await live();
      await expect(controller.start(() => joinTarget())).rejects.toThrow('Cannot start');
    });

    it('a connect of a stopped start that rejects later leaves the next start alone', async () => {
      const controller = new Conversation();
      let rejectStale!: (error: Error) => void;
      const stale = controller.start(
        () => new Promise<ConversationConnectTarget>((_resolve, reject) => (rejectStale = reject))
      );
      stale.catch(() => undefined);
      await settle();
      await controller.stop();

      const onError = jest.fn();
      controller.on('error', onError);
      const starting = controller.start(() => joinTarget());
      rejectStale(new Error('stale grant request failed'));
      await expect(stale).rejects.toThrow('stale grant request failed');
      expect(controller.getSnapshot()).toMatchObject({ status: 'connecting', error: null, end: null });
      expect(onError).not.toHaveBeenCalled();

      (await FakeServer.latest()).ready();
      await starting;
      expect(controller.getSnapshot().status).toBe('live');
    });

    it('a connect of a stopped start that resolves later does not replace the next connection', async () => {
      const controller = new Conversation();
      let resolveStale!: (target: ConversationConnectTarget) => void;
      const stale = controller.start(
        () => new Promise<ConversationConnectTarget>((resolve) => (resolveStale = resolve))
      );
      stale.catch(() => undefined);
      await settle();
      await controller.stop();

      const starting = controller.start(() => joinTarget());
      const server = await FakeServer.latest();
      const staleTarget = joinTarget();
      const closeStale = jest.spyOn(staleTarget.session, 'close');
      resolveStale(staleTarget);
      await expect(stale).rejects.toThrow('stopped before it connected');
      expect(closeStale).toHaveBeenCalled();
      expect(staleTarget.session.state).not.toBe('connecting');

      server.ready();
      await starting;
      expect(controller.getSnapshot()).toMatchObject({ status: 'live', interaction_id: 'int-1', connection: 1 });
      await expect(controller.sendUserText('hi')).resolves.toBe(true);
      expect(server.sent()).toEqual([{ type: 'user_text', text: 'hi' }]);
    });

    it('drops audio before ready, and holds text until ready', async () => {
      const controller = new Conversation();
      const starting = controller.start(() => joinTarget());
      const server = await FakeServer.latest();
      server.ws.open();

      expect(controller.sendAudio(new Uint8Array(4))).toBe(false);
      const sending = controller.sendUserText('hi');
      await settle();
      expect(server.sent()).toEqual([]);

      server.ready();
      await starting;
      await expect(sending).resolves.toBe(true);
      expect(server.sent()).toEqual([{ type: 'user_text', text: 'hi' }]);
      expect(server.binary()).toEqual([]);
    });
    it('drops text held while connecting when the conversation is stopped and started again', async () => {
      const controller = new Conversation();
      void controller.start(() => joinTarget()).catch(() => undefined);
      (await FakeServer.latest()).ws.open();
      const sending = controller.sendUserText('meant for the first conversation');

      void controller.stop();
      const starting = controller.start(() => joinTarget());
      const server = await FakeServer.latest();
      server.ready();
      await starting;

      await expect(sending).resolves.toBe(false);
      await expect(controller.sendUserText('hi')).resolves.toBe(true);
      expect(server.sent()).toEqual([{ type: 'user_text', text: 'hi' }]);
    });

    it('drops text whose before_send outlasts the conversation, instead of sending it on the next one', async () => {
      let release!: () => void;
      const hook = jest.fn(() => new Promise<void>((resolve) => (release = resolve)));
      const { controller } = await live({ before_send: hook });
      const sending = controller.sendUserText('meant for the first conversation');
      await settle();
      expect(hook).toHaveBeenCalledTimes(1);

      controller.close();
      const starting = controller.start(() => joinTarget());
      const server = await FakeServer.latest();
      server.ready();
      await starting;
      release();

      await expect(sending).resolves.toBe(false);
      expect(server.sent()).toEqual([]);
    });
  });

  describe('sends', () => {
    it('awaits before_send, flushes the app state, then sends the text', async () => {
      const { controller, server } = await live({
        before_send: async () => {
          await Promise.resolve();
          controller.setAppState('field', 'a');
          controller.setAppState('field', 'ab');
        },
      });
      await controller.sendUserText('  hello  ');

      expect(server.sent()).toEqual([
        { type: 'state', name: 'field', content: 'a' },
        { type: 'state', name: 'field', content: 'ab' },
        { type: 'user_text', text: 'hello' },
      ]);
    });

    it('sends text that before_send itself sends at once, instead of waiting behind the hook', async () => {
      const sent: Promise<boolean>[] = [];
      const hook = jest.fn(async () => {
        if (sent.length === 0) {
          const fromHook = controller.sendUserText('from hook');
          sent.push(fromHook);
          await fromHook;
        }
      });
      const { controller, server } = await live({ before_send: hook });

      await expect(controller.sendUserText('hi')).resolves.toBe(true);
      await expect(sent[0]).resolves.toBe(true);
      expect(hook).toHaveBeenCalledTimes(1);
      expect(server.sent()).toEqual([
        { type: 'user_text', text: 'from hook' },
        { type: 'user_text', text: 'hi' },
      ]);
    });

    it('ignores empty text and takes typed from the server', async () => {
      const { controller, server } = await live();
      await expect(controller.sendUserText('   ')).resolves.toBe(false);
      await controller.sendUserText('hi there ');

      server.send({ type: 'user_hearing', final: 'mm', nonfinal: '' });
      expect(controller.getSnapshot().hearing).toEqual({ final: 'mm', nonfinal: '' });
      server.send({ type: 'user_input', text: 'spoken', typed: false });
      server.send({ type: 'user_input', text: 'so hi there', typed: true });

      const users = controller.getSnapshot().transcript.filter((i) => i.type === 'user_input');
      expect(users.map((i) => i.type === 'user_input' && [i.text, i.typed])).toEqual([
        ['spoken', false],
        ['so hi there', true],
      ]);
      expect(controller.getSnapshot().hearing).toEqual({ final: '', nonfinal: '' });
    });

    it('resolves false for an event that cannot be serialized, and warns', async () => {
      const { controller, server } = await live();
      const warnings: string[] = [];
      controller.on('warning', (error) => warnings.push(error.message));
      const onError = jest.fn();
      controller.on('error', onError);
      const circular: Record<string, unknown> = {};
      circular['self'] = circular;
      await expect(controller.sendEvent('user', circular)).resolves.toBe(false);
      expect(server.types()).not.toContain('event');
      expect(warnings).toEqual([expect.any(String)]);
      expect(onError).not.toHaveBeenCalled();
      expect(controller.getSnapshot()).toMatchObject({ status: 'live', error: null });
    });

    it('sends events as JSON and adds them to the transcript on event_recorded', async () => {
      const { controller, server } = await live();
      await controller.sendEvent('user', { clicked: 'pay' }, { allow_interrupting_user: true });
      await controller.sendEvent('system', 'shipped');

      expect(server.sent()).toEqual([
        { type: 'event', source: 'user', content: '{"clicked":"pay"}', allow_interrupting_user: true },
        { type: 'event', source: 'system', content: 'shipped' },
      ]);
      server.send({ type: 'event_recorded', source: 'user', content: '{"clicked":"pay"}' });
      server.send({ type: 'event_recorded', source: 'system', content: 'other' });

      expect(controller.getSnapshot().transcript).toEqual([
        expect.objectContaining({ type: 'event', source: 'user', content: '{"clicked":"pay"}' }),
        expect.objectContaining({ type: 'event', source: 'system', content: 'other' }),
      ]);
    });

    it('reports rejected messages as warnings and stays live', async () => {
      const { controller, server } = await live();
      const onWarning = jest.fn();
      controller.on('warning', onWarning);
      server.send({ type: 'user_text_rejected', reason: 'typing_disabled', message: 'No typing.' });
      server.send({ type: 'state_rejected', reason: 'too_long', name: 'x', message: 'Too long.' });

      expect(controller.getSnapshot().status).toBe('live');
      expect(onWarning.mock.calls.map(([e]) => e.message)).toEqual([
        'user_text_rejected (typing_disabled): No typing.',
        'state_rejected (too_long) for "x": Too long.',
      ]);
      expect(controller.getSnapshot().error).toBeNull();
    });

    it('reports an error thrown by a listener as a warning, not as error', async () => {
      const { controller, server } = await live();
      const onWarning = jest.fn();
      const onError = jest.fn();
      controller.on('warning', onWarning);
      controller.on('error', onError);
      const failure = new Error('listener bug');
      controller.on('agent_output_text_end', () => {
        throw failure;
      });
      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send({ type: 'agent_output_text_end', output_index: 0, text: 'Hi.' });
      expect(onWarning).toHaveBeenCalledWith(failure);
      expect(onError).not.toHaveBeenCalled();
      expect(controller.getSnapshot()).toMatchObject({ status: 'live', error: null });
    });

    it('reports invalid app state once per connection', async () => {
      const { controller } = await live();
      const onWarning = jest.fn();
      controller.on('warning', onWarning);
      controller.setAppState('bad name', 'x');
      controller.setAppState('bad name', 'x');

      expect(onWarning).toHaveBeenCalledTimes(1);
      expect(controller.getSnapshot().transcript).toEqual([]);
    });
  });

  describe('tool handlers', () => {
    async function runTool(
      tool_handlers: ConversationOptions['tool_handlers'],
      name: string,
      args = '{}'
    ): Promise<{ type: string; [key: string]: unknown } | undefined> {
      const { server } = await live({ tool_handlers });
      server.send(toolCall('c1', name, args));
      await settle();
      return server.sent().find((m) => m.type === 'tool_result');
    }

    it.each([
      ['a string as it is', () => 'Opened.', { result: 'Opened.' }],
      ['an object as JSON', () => ({ ok: true }), { result: '{"ok":true}' }],
      ['undefined as ok', () => undefined, { result: 'ok' }],
      ['an async result', async () => 'later', { result: 'later' }],
      [
        'an InteractionToolError as the error',
        () => {
          throw new InteractionToolError('Not found.');
        },
        { error: 'Not found.' },
      ],
      [
        'any other throw as a generic error',
        () => {
          throw new Error('connect ECONNREFUSED 10.0.0.5:5432');
        },
        { error: 'The tool failed.' },
      ],
    ])('returns %s', async (_label, handler, outcome) => {
      await expect(runTool({ open: handler }, 'open')).resolves.toEqual({
        type: 'tool_result',
        call_id: 'c1',
        ...outcome,
      });
    });

    it('passes parsed arguments, {} for empty ones, and the call', async () => {
      const handler = jest.fn(() => 'ok');
      const { server } = await live({ tool_handlers: { open: handler } });
      server.send(toolCall('c1', 'open', '{"page":"prices"}'));
      server.send(toolCall('c2', 'open', ''));
      await settle();

      expect(handler.mock.calls[0]).toEqual([
        { page: 'prices' },
        expect.objectContaining({ call_id: 'c1', name: 'open', interaction_id: 'int-1' }),
      ]);
      expect((handler.mock.calls[1] as unknown[])[0]).toEqual({});
    });

    it('gives the handler the current snapshot through call.getSnapshot()', async () => {
      const seen: { status: string; interaction_id: string | null; tool: unknown }[] = [];
      const { controller, server } = await live({
        tool_handlers: {
          open: (_args, call) => {
            const snapshot = call.getSnapshot();
            seen.push({
              status: snapshot.status,
              interaction_id: snapshot.interaction_id,
              tool: snapshot.transcript.find((item) => item.type === 'tool_call'),
            });
            expect(snapshot).toBe(controller.getSnapshot());
            return 'ok';
          },
        },
      });
      server.send(toolCall('c1', 'open'));
      await settle();
      expect(seen).toEqual([
        {
          status: 'live',
          interaction_id: 'int-1',
          tool: expect.objectContaining({ type: 'tool_call', call_id: 'c1' }),
        },
      ]);
    });

    it('defineToolHandlers keeps the handlers and types (args, call) for each tool', async () => {
      const handlers = defineToolHandlers({
        loose: (args, call) => `${String(args.page)} ${call.call_id}`,
        open: (args: { page: string }, call) => `${args.page} ${call.name}`,
      });
      const typed = defineToolHandlers<{ open: { page: string } }>({
        // @ts-expect-error The arguments of `open` have no `id`.
        open: ({ id }) => String(id),
      });
      expect(Object.keys(typed)).toEqual(['open']);
      await expect(runTool(handlers, 'open', '{"page":"prices"}')).resolves.toMatchObject({ result: 'prices open' });
      await expect(runTool(handlers, 'loose', '{"page":"terms"}')).resolves.toMatchObject({ result: 'terms c1' });
    });

    it('answers a missing handler and invalid arguments with an error', async () => {
      await expect(runTool({}, 'nope')).resolves.toMatchObject({
        error: 'This client has no handler for the tool "nope".',
      });
      await expect(runTool({ open: () => 'x' }, 'open', '{bad')).resolves.toMatchObject({
        error: expect.stringMatching(/^Invalid arguments: /),
      });
    });

    it('looks handlers up at call time', async () => {
      const lookup = jest.fn((name: string) => (name === 'open' ? () => 'from lookup' : undefined));
      await expect(runTool(lookup, 'open')).resolves.toMatchObject({ result: 'from lookup' });
      expect(lookup).toHaveBeenCalledWith('open');

      const { controller, server } = await live({ tool_handlers: { open: () => 'old' } });
      controller.toolHandlers = { open: () => 'new' };
      server.send(toolCall('c1', 'open'));
      await settle();
      expect(server.sent().at(-1)).toMatchObject({ result: 'new' });
    });

    it('answers a throwing lookup function with the generic failure, and warns', async () => {
      const lookup = () => {
        throw new Error('lookup broke');
      };
      const { controller, server } = await live({ tool_handlers: lookup });
      const onWarning = jest.fn();
      controller.on('warning', onWarning);
      server.send(toolCall('c1', 'open'));
      await settle();
      expect(server.sent().at(-1)).toMatchObject({ type: 'tool_result', call_id: 'c1', error: 'The tool failed.' });
      expect(onWarning).toHaveBeenCalledWith(expect.objectContaining({ message: 'lookup broke' }));
    });

    it('aborts a cancelled call and drops its result', async () => {
      let release!: () => void;
      let signal!: AbortSignal;
      const { server } = await live({
        tool_handlers: {
          slow: (_args, call) => {
            signal = call.signal;
            return new Promise<string>((resolve) => (release = () => resolve('late')));
          },
        },
      });
      server.send(toolCall('c1', 'slow'));
      await settle();
      server.send({ type: 'tool_cancel', call_id: 'c1' });
      expect(signal.aborted).toBe(true);
      release();
      await settle();

      expect(server.types()).not.toContain('tool_result');
    });

    it('flushes the app state before the result, and emits tool_result on the server result', async () => {
      const ref: { controller?: Conversation } = {};
      const { server, controller } = await live({
        tool_handlers: {
          pick: () => {
            ref.controller?.setAppState('a', '1');
            ref.controller?.setAppState('a', '2');
            return 'done';
          },
        },
      });
      ref.controller = controller;
      const ended: [ConversationTranscriptToolCall, ConversationTranscriptToolResult][] = [];
      controller.on('tool_result', (call, result) => ended.push([call, result]));
      server.send(toolCall('c1', 'pick'));
      await settle();
      expect(server.types()).toEqual(['state', 'state', 'tool_result']);

      server.send({ type: 'tool_result', call_id: 'c1', status: 'ok', output: 'done' });
      expect(ended).toEqual([
        [
          expect.objectContaining({ type: 'tool_call', call_id: 'c1', name: 'pick' }),
          expect.objectContaining({ type: 'tool_result', call_id: 'c1', status: 'ok', output: 'done' }),
        ],
      ]);
    });

    it('keeps a call and its result as two items, a cancel as a cancelled result', async () => {
      const { controller, server } = await live();
      server.send({ type: 'tool_start', call_id: 'w', name: 'lookup', arguments: '{"q":1}' });
      server.send({ type: 'tool_start', call_id: 'm', name: 'github_search', arguments: '{}' });
      expect(controller.getSnapshot().transcript.map((i) => i.type)).toEqual(['tool_call', 'tool_call']);
      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send({ type: 'tool_cancel', call_id: 'm' });
      server.send({ type: 'tool_result', call_id: 'w', status: 'ok', output: 'found' });

      expect(controller.getSnapshot().transcript.map(({ id: _id, at: _at, ...rest }) => rest)).toEqual([
        { type: 'tool_call', call_id: 'w', name: 'lookup', arguments: '{"q":1}' },
        { type: 'tool_call', call_id: 'm', name: 'github_search', arguments: '{}' },
        { type: 'agent_output', text: '', output_index: 0, state: 'speaking' },
        { type: 'tool_result', call_id: 'm', output: '', status: 'cancelled' },
        { type: 'tool_result', call_id: 'w', output: 'found', status: 'ok' },
      ]);
      server.send({ type: 'tool_result', call_id: 'm', status: 'cancelled', output: '' });
      expect(controller.getSnapshot().transcript.filter((i) => i.type === 'tool_result')).toHaveLength(2);
    });

    it('with call.stopAfterPlayback, waits for playback, sends the result, then stop', async () => {
      const sink = new FakeAudioSink();
      const { controller, server } = await live({
        playback: sink,
        tool_handlers: {
          hang_up: (_args, call) => {
            call.stopAfterPlayback();
            return 'bye';
          },
        },
      });
      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send(toolCall('c1', 'hang_up'));
      await settle();
      expect(server.types()).toEqual([]);

      sink.finished(0, 1.5);
      await settle();
      expect(server.types()).toEqual(['position', 'tool_result', 'stop']);
      server.send(ENDED);
      expect(controller.getSnapshot().status).toBe('ended');
    });

    it('warns of the error of a failed tool, keeping it from Omnio', async () => {
      const failure = new Error('connect ECONNREFUSED 10.0.0.5:5432');
      const { controller, server } = await live({
        tool_handlers: {
          lookup: () => {
            throw failure;
          },
        },
      });
      const warnings: Error[] = [];
      controller.on('warning', (error) => warnings.push(error));
      server.send(toolCall('c1', 'lookup'));
      await settle();
      expect(server.sent().find((m) => m.type === 'tool_result')).toMatchObject({ error: 'The tool failed.' });
      expect(warnings).toEqual([failure]);
      expect(controller.getSnapshot().error).toBeNull();
    });

    it('with call.stopWhenQuiet, sends the result at once and stops once the conversation is quiet', async () => {
      const sink = new FakeAudioSink();
      const { controller, server } = await live({
        playback: sink,
        tool_handlers: {
          end_call: (_args, call) => {
            call.stopWhenQuiet({ quiet_ms: 500 });
            return 'ending';
          },
        },
      });
      server.send(toolCall('c1', 'end_call'));
      await settle();
      expect(server.types()).toEqual(['tool_result']);
      server.send({ type: 'tool_result', call_id: 'c1', status: 'ok', output: 'ending' });

      // Omnio says goodbye after the result.
      await jest.advanceTimersByTimeAsync(1000);
      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send({ type: 'agent_output_end', output_index: 0 });
      await jest.advanceTimersByTimeAsync(3000);
      expect(server.types()).toEqual(['tool_result']);
      sink.finished(0, 2);
      await jest.advanceTimersByTimeAsync(499);
      expect(server.types()).toEqual(['tool_result', 'position']);
      await jest.advanceTimersByTimeAsync(1);
      expect(server.types()).toEqual(['tool_result', 'position', 'stop']);
      expect(controller.getSnapshot().status).toBe('stopping');
    });

    it('call.stopWhenQuiet stops after timeout_ms when the conversation stays busy, and not after a resume', async () => {
      const { controller, server } = await live({
        tool_handlers: {
          end_call: (_args, call) => {
            call.stopWhenQuiet({ timeout_ms: 2000 });
            return 'ending';
          },
        },
      });
      server.send(toolCall('c1', 'end_call'));
      await settle();
      server.send({ type: 'user_hearing', final: '', nonfinal: 'wait' });
      await jest.advanceTimersByTimeAsync(1999);
      expect(server.types()).toEqual(['tool_result']);
      await jest.advanceTimersByTimeAsync(400);
      expect(server.types()).toEqual(['tool_result', 'stop']);
      server.send(ENDED);
      expect(controller.getSnapshot().status).toBe('ended');

      // A conversation that moved on to another connection is not stopped.
      const restarting = controller.start(() => joinTarget());
      const next = await FakeServer.latest();
      next.ready();
      await restarting;
      next.send(toolCall('c2', 'end_call'));
      await settle();
      const resuming = controller.resume(() => joinTarget());
      await jest.advanceTimersByTimeAsync(0);
      next.send(ENDED);
      const third = await FakeServer.latest();
      third.ready();
      await resuming;
      await jest.advanceTimersByTimeAsync(5000);
      expect(third.types()).not.toContain('stop');
      expect(controller.getSnapshot().status).toBe('live');
    });

    it('call.stopAfterPlayback(timeout_ms) waits that long for playback, then sends the result and stops', async () => {
      const sink = new FakeAudioSink();
      const { server } = await live({
        playback: sink,
        tool_handlers: {
          hang_up: (_args, call) => {
            call.stopAfterPlayback(5000);
            return 'bye';
          },
        },
      });
      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send(toolCall('c1', 'hang_up'));
      await jest.advanceTimersByTimeAsync(4900);
      expect(server.types()).toEqual([]);

      await jest.advanceTimersByTimeAsync(200);
      expect(server.types()).toEqual(['tool_result']);

      // The sink never reports the cancel: stop goes out after the stop grace.
      await jest.advanceTimersByTimeAsync(10000);
      expect(server.types()).toEqual(['tool_result', 'stop']);
    });
  });

  describe('playback', () => {
    it('routes outputs to the sink and reports positions', async () => {
      const sink = new FakeAudioSink();
      const { controller, server } = await live({ playback: sink });
      const onAudio = jest.fn();
      controller.on('agent_output_audio', onAudio);
      expect(sink.format).toEqual({ format: 'pcm_s16le', sample_rate: 24000 });

      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send({ type: 'agent_output_audio', output_index: 0, audio: btoa('\x01\x02'), timestamps: null });
      server.send({ type: 'agent_output_text', output_index: 0, text: 'Hel' });
      server.send({ type: 'agent_output_text', output_index: 0, text: 'lo' });
      server.send({ type: 'agent_output_end', output_index: 0 });
      expect(controller.getSnapshot().playing).toEqual([0]);
      sink.progress(0, 0.25);
      sink.finished(0, 0.5);

      expect(sink.calls).toEqual(['attach', ['start', 0], ['write', 0, 2], ['end', 0]]);
      expect(onAudio).toHaveBeenCalledWith(new Uint8Array([1, 2]), expect.objectContaining({ output_index: 0 }));
      expect(server.sent()).toEqual([
        { type: 'position', output_index: 0, played_s: 0.25, done: false },
        { type: 'position', output_index: 0, played_s: 0.5, done: true },
      ]);
      expect(controller.getSnapshot().transcript.at(-1)).toMatchObject({
        type: 'agent_output',
        text: 'Hello',
        state: 'done',
      });
      expect(controller.getSnapshot().playing).toEqual([]);
    });

    it('marks an output cancelled, with the part heard, and adds the interruption after it', async () => {
      const sink = new FakeAudioSink();
      const { controller, server } = await live({ playback: sink });
      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send({ type: 'agent_output_text_end', output_index: 0, text: 'Hello there.' });
      server.send({ type: 'tool_start', call_id: 'c1', name: 'lookup', arguments: '{}' });
      server.send({ type: 'agent_output_cancel', output_index: 0, cause: 'user' });
      sink.finished(0, 0.3, 'cancelled');
      server.send({ type: 'agent_output_heard', output_index: 0, text: 'Hello' });

      expect(sink.calls.at(-1)).toEqual(['cancel', 0]);
      expect(controller.getSnapshot().transcript.map((i) => i.type)).toEqual([
        'agent_output',
        'interruption',
        'tool_call',
      ]);
      expect(controller.getSnapshot().transcript[0]).toMatchObject({ text: 'Hello', state: 'cancelled' });
    });

    it('adds no interruption for another cause, and removes an output the user heard none of', async () => {
      const sink = new FakeAudioSink();
      const { controller, server } = await live({ playback: sink });
      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send({ type: 'agent_output_text_end', output_index: 0, text: 'One.' });
      server.send({ type: 'agent_output_cancel', output_index: 0, cause: 'app' });
      server.send({ type: 'agent_output_heard', output_index: 0, text: 'On' });
      server.send({ type: 'agent_output_start', output_index: 1 });
      server.send({ type: 'agent_output_text_end', output_index: 1, text: 'Two.' });
      server.send({ type: 'agent_output_cancel', output_index: 1, cause: 'user' });
      server.send({ type: 'agent_output_heard', output_index: 1, text: '' });

      expect(controller.getSnapshot().transcript.map(({ id: _id, at: _at, ...rest }) => rest)).toEqual([
        { type: 'agent_output', text: 'On', output_index: 0, state: 'cancelled' },
      ]);
    });

    it('stopAgentOutput cancels locally and sends stop_agent_output', async () => {
      const sink = new FakeAudioSink();
      const { controller, server } = await live({ playback: sink });
      server.send({ type: 'agent_output_start', output_index: 0 });
      controller.stopAgentOutput();
      sink.finished(0, 0.2, 'cancelled');
      expect(sink.calls.at(-1)).toEqual(['cancel', 0]);
      expect(server.types()).toEqual(['stop_agent_output', 'position']);
    });

    it('fails the conversation when the sink rejects the format', async () => {
      const controller = new Conversation({ playback: new PacedAudioSink() });
      const starting = controller.start(() => joinTarget());
      const server = await FakeServer.latest();
      server.ready({ output_format: 'mp3' });

      await expect(starting).rejects.toThrow('cannot time mp3');
      expect(controller.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'error', reason: null } });
    });

    it('maps playback choices to sinks', () => {
      const sink = new FakeAudioSink();
      expect(resolveInteractionPlayback(sink)).toBe(sink);
      expect(resolveInteractionPlayback('none')).toBeUndefined();
      expect(resolveInteractionPlayback('assume_heard')).toBeInstanceOf(PacedAudioSink);
    });
  });

  describe('stop', () => {
    it('cancels playing outputs, sends their final positions, then stop, and resolves at the end', async () => {
      const sink = new FakeAudioSink();
      const { controller, server } = await live({ playback: sink });
      server.send({ type: 'agent_output_start', output_index: 0 });

      const stopping = controller.stop();
      expect(controller.stop()).toBe(stopping);
      expect(controller.getSnapshot().status).toBe('stopping');
      expect(sink.calls.at(-1)).toEqual(['cancel', 0]);
      sink.finished(0, 0.7, 'cancelled');
      await settle();
      expect(server.types()).toEqual(['position', 'stop']);

      const onEnded = jest.fn();
      controller.on('ended', onEnded);
      server.send(ENDED);
      await expect(stopping).resolves.toEqual({ cause: 'server', reason: 'client_stop', message: null });
      expect(onEnded).toHaveBeenCalledWith({ cause: 'server', reason: 'client_stop', message: null });
      expect(controller.getSnapshot()).toMatchObject({
        status: 'ended',
        end: { cause: 'server', reason: 'client_stop' },
      });
      expect(sink.calls.at(-1)).toBe('detach');
    });

    it('sends stop after 300 ms when the sink does not answer', async () => {
      const sink = new FakeAudioSink();
      const { controller, server } = await live({ playback: sink });
      server.send({ type: 'agent_output_start', output_index: 0 });
      void controller.stop();
      await jest.advanceTimersByTimeAsync(299);
      expect(server.types()).toEqual([]);
      await jest.advanceTimersByTimeAsync(1);
      expect(server.types()).toEqual(['stop']);
    });

    it('waits for the far end final report of a ReportedAudioSink before stop', async () => {
      const sink = new ReportedAudioSink();
      const { controller, server } = await live({ playback: sink });
      server.send({ type: 'agent_output_start', output_index: 0 });
      void controller.stop();
      await jest.advanceTimersByTimeAsync(200);
      expect(server.types()).toEqual([]);
      sink.cancelled(0, 0.9);
      await settle();
      expect(server.sent()).toMatchObject([{ type: 'position' }, { type: 'stop' }]);
    });

    it('waits for a custom 600 ms final report timeout, not only stop_grace_ms', async () => {
      const sink = new ReportedAudioSink({ cancel_grace_ms: 600 });
      const { controller, server } = await live({ playback: sink });
      server.send({ type: 'agent_output_start', output_index: 0 });
      void controller.stop();
      await jest.advanceTimersByTimeAsync(599);
      expect(server.types()).toEqual([]);
      await jest.advanceTimersByTimeAsync(1);
      expect(server.types()).toEqual(['position', 'stop']);
    });

    it('drops input once stopping', async () => {
      const { controller, server } = await live();
      void controller.stop();
      await expect(controller.sendUserText('late')).resolves.toBe(false);
      expect(controller.sendAudio(new Uint8Array(2))).toBe(false);
      controller.setAppState('page', 'x');
      await settle();
      expect(server.types()).toEqual(['stop']);
    });

    it('closes a connection that is not ready yet', async () => {
      const controller = new Conversation();
      const starting = controller.start(() => joinTarget());
      const server = await FakeServer.latest();
      server.ws.open();
      await expect(controller.stop()).resolves.toEqual({ cause: 'closed', reason: null, message: null });
      await expect(starting).rejects.toThrow();
      expect(server.types()).toEqual([]);
      expect(controller.getSnapshot().status).toBe('ended');
    });

    it('stopAfterPlayback waits until nothing plays', async () => {
      const sink = new FakeAudioSink();
      const { controller, server } = await live({ playback: sink });
      server.send({ type: 'agent_output_start', output_index: 0 });
      void controller.stopAfterPlayback();
      await settle();
      expect(server.types()).toEqual([]);
      sink.finished(0, 2);
      await settle();
      expect(server.types()).toEqual(['position', 'stop']);
    });

    it('stop with timeout_ms closes the connection when the server does not end the interaction in time', async () => {
      const { controller, server } = await live();
      const stopped = controller.stop({ timeout_ms: 2000 });
      await settle();
      expect(server.types()).toContain('stop');
      await jest.advanceTimersByTimeAsync(1999);
      expect(controller.getSnapshot().status).toBe('stopping');
      await jest.advanceTimersByTimeAsync(1);
      await expect(stopped).resolves.toMatchObject({ cause: 'closed' });
      expect(server.ws.readyState).toBe(3);
      expect(controller.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'closed' } });
    });

    it('stop with timeout_ms resolves with the server end when it comes in time', async () => {
      const { controller, server } = await live();
      const stopped = controller.stop({ timeout_ms: 2000 });
      await settle();
      server.send(ENDED);
      await expect(stopped).resolves.toMatchObject({ cause: 'server', reason: 'client_stop' });
      // A second call returns the first promise, and the old timer does nothing.
      await expect(controller.stop({ timeout_ms: 1 })).resolves.toMatchObject({ cause: 'server' });
      await jest.advanceTimersByTimeAsync(5000);
      expect(controller.getSnapshot().end).toMatchObject({ cause: 'server' });
    });

    it('stop without timeout_ms waits for the server, and a later call can set a limit', async () => {
      const { controller } = await live();
      const stopped = controller.stop();
      await jest.advanceTimersByTimeAsync(60000);
      expect(controller.getSnapshot().status).toBe('stopping');
      expect(controller.stop({ timeout_ms: 100 })).toBe(stopped);
      await jest.advanceTimersByTimeAsync(100);
      await expect(stopped).resolves.toMatchObject({ cause: 'closed' });
    });

    it('stop rejects an invalid timeout_ms without stopping', async () => {
      const { controller } = await live();
      expect(() => controller.stop({ timeout_ms: -1 })).toThrow(TypeError);
      expect(controller.getSnapshot().status).toBe('live');
    });

    it('stop while idle resolves with the cause closed', async () => {
      const controller = new Conversation();
      await expect(controller.stop()).resolves.toEqual({ cause: 'closed', reason: null, message: null });
      expect(controller.getSnapshot().status).toBe('idle');
    });

    it('close ends at once with the cause closed', async () => {
      const { controller, server } = await live();
      controller.close();
      expect(server.ws.readyState).toBe(3);
      expect(controller.getSnapshot().end).toEqual({ cause: 'closed', reason: null, message: null });
    });
  });

  describe('endings', () => {
    it('ends with the cause connection_lost when the connection drops', async () => {
      const { controller, server } = await live();
      const onError = jest.fn();
      controller.on('error', onError);
      server.ws.close('dropped');

      expect(controller.getSnapshot()).toMatchObject({
        status: 'ended',
        end: { cause: 'connection_lost', reason: null, message: expect.any(String) },
      });
      expect(onError).not.toHaveBeenCalled();
    });

    it('fails on an error message after ready', async () => {
      const { controller, server } = await live();
      const onError = jest.fn();
      controller.on('error', onError);
      server.send({ type: 'error', error_code: 500, error_type: 'internal_error', error_message: 'Oops.' });
      server.send({ type: 'interaction_ended', reason: 'server_error', message: 'Internal.' });

      expect(controller.getSnapshot()).toMatchObject({
        status: 'ended',
        end: { cause: 'error', reason: 'server_error', message: 'Oops.' },
      });
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Oops.' }));
      expect(controller.getSnapshot().error).toBe(onError.mock.calls[0][0]);
    });

    it('fails without a reason when no interaction_ended follows an error message', async () => {
      const { controller, server } = await live();
      const onError = jest.fn();
      controller.on('error', onError);
      server.send({ type: 'error', error_code: 500, error_type: 'internal_error', error_message: 'Oops.' });
      expect(controller.getSnapshot().status).toBe('live');

      await jest.advanceTimersByTimeAsync(1000);
      expect(controller.getSnapshot()).toMatchObject({
        status: 'ended',
        end: { cause: 'error', reason: null, message: 'Oops.' },
      });
      expect(onError).toHaveBeenCalledTimes(1);
    });

    it('fails with the error, not a lost connection, when the socket closes after an error message', async () => {
      const { controller, server } = await live();
      server.send({ type: 'error', error_code: 500, error_type: 'internal_error', error_message: 'Oops.' });
      server.ws.close('closed');

      expect(controller.getSnapshot()).toMatchObject({
        status: 'ended',
        end: { cause: 'error', reason: null, message: 'Oops.' },
      });
    });

    it('ends when the server ends the interaction', async () => {
      const { controller, server } = await live();
      server.send({ type: 'interaction_ended', reason: 'max_duration', message: 'Too long.' });
      expect(controller.getSnapshot()).toMatchObject({
        status: 'ended',
        end: { cause: 'server', reason: 'max_duration', message: 'Too long.' },
      });
    });
  });

  describe('resume', () => {
    it('ends the live connection, holds input, and releases it on the new connection', async () => {
      const sink = new FakeAudioSink();
      const { controller, server: first } = await live({ playback: sink });
      first.send({ type: 'agent_output_start', output_index: 0 });
      first.send({ type: 'agent_output_text_end', output_index: 0, text: 'First.' });

      const resuming = controller.resume(() => joinTarget({ resumed: true }));
      expect(controller.getSnapshot().status).toBe('resuming');
      expect(sink.calls.at(-1)).toEqual(['cancel', 0]);
      sink.finished(0, 0.4, 'cancelled');
      await settle();
      expect(first.types()).toEqual(['position', 'stop']);

      expect(controller.sendAudio(new Uint8Array([7, 7]))).toBe(true);
      const text = controller.sendUserText('still there?');
      const event = controller.sendEvent('user', 'tap');
      first.send(ENDED);

      const second = await FakeServer.latest();
      expect(second).not.toBe(first);
      second.ready({ interaction_id: 'int-2' });
      await resuming;
      await expect(text).resolves.toBe(true);
      await expect(event).resolves.toBe(true);

      expect(second.binary()).toEqual([new Uint8Array([7, 7])]);
      expect(second.types()).toEqual(['user_text', 'event']);
      expect(controller.getSnapshot()).toMatchObject({ status: 'live', connection: 2, interaction_id: 'int-2' });

      second.send({ type: 'agent_output_start', output_index: 0 });
      second.send({ type: 'agent_output_text_end', output_index: 0, text: 'Second.' });
      second.send({ type: 'agent_output_text_end', output_index: 0, text: 'Second!' });
      const agents = controller.getSnapshot().transcript.filter((i) => i.type === 'agent_output');
      expect(agents.map((i) => i.type === 'agent_output' && [i.output_index, i.text, i.state])).toEqual([
        [0, 'First.', 'cancelled'],
        [0, 'Second!', 'speaking'],
      ]);
      expect(sink.calls.filter((c) => c === 'attach')).toHaveLength(2);
    });

    it('closes the old connection after 5 s without interaction_ended', async () => {
      const { controller, server: first } = await live();
      void controller.resume(() => joinTarget());
      await jest.advanceTimersByTimeAsync(5000);

      expect(first.ws.readyState).toBe(3);
      const second = await FakeServer.latest();
      expect(second).not.toBe(first);
    });

    it('continues after a dropped connection', async () => {
      const { controller, server: first } = await live();
      first.ws.close('dropped');
      expect(controller.getSnapshot().status).toBe('ended');

      const resuming = controller.resume(() => joinTarget());
      const second = await FakeServer.latest();
      second.ready();
      await resuming;
      expect(controller.getSnapshot()).toMatchObject({ status: 'live', connection: 2, end: null });
    });

    it('ends when the new connection ends before it is ready', async () => {
      const { controller, server: first } = await live();
      first.ws.close('dropped');
      const onEnded = jest.fn();
      controller.on('ended', onEnded);

      const resuming = controller.resume(() => joinTarget());
      const second = await FakeServer.latest();
      second.ws.open();
      second.send({ type: 'interaction_ended', reason: 'max_duration', message: null });

      await expect(resuming).rejects.toThrow('Interaction ended before it was ready');
      expect(controller.getSnapshot()).toMatchObject({
        status: 'ended',
        end: { cause: 'server', reason: 'max_duration' },
      });
      expect(onEnded).toHaveBeenCalledTimes(1);
    });

    it('bounds the held messages', async () => {
      const { controller, server } = await live({ hold: { messages: 1 } });
      server.ws.close('dropped');
      void controller.resume(() => joinTarget());
      const first = controller.sendUserText('one');
      await expect(controller.sendUserText('two')).resolves.toBe(false);
      void first;
    });

    it('resumes from the idle state, before the first start', async () => {
      const controller = new Conversation();
      const resuming = controller.resume(() => joinTarget({ resumed: true }));
      expect(controller.getSnapshot().status).toBe('resuming');
      const server = await FakeServer.latest();
      server.ready({ interaction_id: 'int-2' });
      await resuming;
      expect(controller.getSnapshot()).toMatchObject({ status: 'live', connection: 1, interaction_id: 'int-2' });
      expect(controller.getSnapshot().transcript).toEqual([]);
    });

    it('refuses to resume while connecting', async () => {
      const controller = new Conversation();
      void controller.start(() => joinTarget()).catch(() => {});
      await expect(controller.resume(() => joinTarget())).rejects.toThrow('Cannot resume');
      controller.close();
    });
  });

  describe('log', () => {
    it('logs both directions, leaves the audio bytes out, and keeps the latest entries', async () => {
      const { controller, server } = await live({ log: { limit: 3, audio: true } });
      await controller.sendUserText('hi');
      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send({ type: 'agent_output_audio', output_index: 0, audio: btoa('\x01\x02\x03\x04'), timestamps: null });

      const entries = controller.log.getSnapshot();
      expect(entries.map((e) => [e.dir, e.message.type])).toEqual([
        ['out', 'user_text'],
        ['in', 'agent_output_start'],
        ['in', 'agent_output_audio'],
      ]);
      expect(entries[2]!.message).toEqual({
        type: 'agent_output_audio',
        output_index: 0,
        timestamps: null,
        audio_bytes: 4,
      });
      expect(entries.map((e) => e.seq)).toEqual([2, 3, 4]);
      expect(Object.isFrozen(entries)).toBe(true);
    });

    it('leaves agent_output_audio out of the log by default, still emitting it', async () => {
      const { controller, server } = await live({ log: true });
      const onMessage = jest.fn();
      controller.on('message', onMessage);
      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send({ type: 'agent_output_audio', output_index: 0, audio: btoa('\x01\x02'), timestamps: null });
      server.send({ type: 'agent_output_end', output_index: 0 });

      expect(controller.log.audio).toBe(false);
      expect(controller.log.getSnapshot().map((e) => e.message.type)).toEqual([
        'interaction_ready',
        'agent_output_start',
        'agent_output_end',
      ]);
      expect(onMessage.mock.calls.map(([e]) => e.message.type)).toEqual([
        'agent_output_start',
        'agent_output_audio',
        'agent_output_end',
      ]);
    });

    it('emits every message even with the log off', async () => {
      const controller = new Conversation();
      const onMessage = jest.fn();
      controller.on('message', onMessage);
      const starting = controller.start(() => joinTarget());
      const server = await FakeServer.latest();
      server.ready();
      await starting;

      expect(onMessage.mock.calls.map(([e]) => [e.dir, e.message.type, e.connection])).toEqual([
        ['in', 'interaction_ready', 1],
      ]);
      expect(controller.log.getSnapshot()).toEqual([]);
    });
  });

  describe('quiet', () => {
    /** A live controller whose `bye` tool stops it at the next quiet moment. */
    async function hangingUp(options: ConversationStopWhenQuietOptions = {}, handlers: ConversationToolHandlers = {}) {
      const { controller, server } = await live({
        tool_handlers: {
          ...handlers,
          bye: (_args, call) => {
            call.stopWhenQuiet({ timeout_ms: 60000, ...options });
            return 'ok';
          },
        },
      });
      /** Omnio calls `bye`, and the server records its result. */
      const bye = async (call_id = 'c1') => {
        server.send(toolCall(call_id, 'bye'));
        await settle();
        server.send({ type: 'tool_result', call_id, status: 'ok', output: 'ok' });
      };
      return { controller, server, bye, stopped: () => server.types().includes('stop') };
    }

    it('waits owed_ms while Omnio owes an answer, quiet_ms once it answered', async () => {
      const owing = await hangingUp();
      await owing.bye();
      expect(owing.server.types()).toEqual(['tool_result']);
      await jest.advanceTimersByTimeAsync(3900);
      expect(owing.stopped()).toBe(false);
      await jest.advanceTimersByTimeAsync(200);
      expect(owing.stopped()).toBe(true);

      const answered = await hangingUp({ quiet_ms: 500 });
      await answered.bye();
      answered.server.send({ type: 'agent_output_start', output_index: 0 });
      answered.server.send({ type: 'agent_output_end', output_index: 0 });
      await jest.advanceTimersByTimeAsync(400);
      expect(answered.stopped()).toBe(false);
      await jest.advanceTimersByTimeAsync(200);
      expect(answered.stopped()).toBe(true);
    });

    it('is never quiet while the user is heard, text is pending or a tool runs', async () => {
      const heard = await hangingUp();
      await heard.bye();
      heard.server.send({ type: 'user_hearing', final: 'hel', nonfinal: 'lo' });
      await jest.advanceTimersByTimeAsync(10000);
      expect(heard.stopped()).toBe(false);
      heard.server.send({ type: 'user_hearing', final: '', nonfinal: '' });
      await jest.advanceTimersByTimeAsync(4100);
      expect(heard.stopped()).toBe(true);

      const typed = await hangingUp();
      await typed.bye();
      await typed.controller.sendUserText('wait');
      await jest.advanceTimersByTimeAsync(10000);
      expect(typed.stopped()).toBe(false);
      // A typed input acknowledges the text, also when the user spoke too and the text differs.
      typed.server.send({ type: 'user_input', text: 'wait, one more thing', typed: true });
      await jest.advanceTimersByTimeAsync(4100);
      expect(typed.stopped()).toBe(true);

      const busy = await hangingUp({}, { slow: () => new Promise(() => {}) });
      busy.server.send(toolCall('c1', 'slow'));
      await busy.bye('c2');
      await jest.advanceTimersByTimeAsync(10000);
      expect(busy.stopped()).toBe(false);
    });
  });

  describe('transcript', () => {
    it('is assignable to transcript items, for the history of a new interaction', async () => {
      const { controller, server } = await live();
      server.send({ type: 'user_input', text: 'hello', typed: false });
      const transcript: readonly ConversationTranscriptItem[] = controller.getSnapshot().transcript;
      // Type-level: a transcript is a transcript, so it can be sent as `history`.
      const history: InteractionTranscriptItem[] = [...transcript];
      const createHistory: NonNullable<import('@soniox/core').InteractionCreateMessage['history']> = [...transcript];
      expect(history).toEqual([expect.objectContaining({ type: 'user_input', text: 'hello', typed: false })]);
      expect(createHistory).toHaveLength(1);
    });

    it('marks the outputs that still play as cancelled when the connection drops', async () => {
      const { controller, server } = await live();
      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send({ type: 'agent_output_text_end', output_index: 0, text: 'Played.' });
      server.send({ type: 'agent_output_end', output_index: 0 });
      server.send({ type: 'agent_output_start', output_index: 1 });
      server.send({ type: 'agent_output_text', output_index: 1, text: 'Half' });
      expect(controller.getSnapshot().transcript.map((i) => i.type === 'agent_output' && i.state)).toEqual([
        'done',
        'speaking',
      ]);

      server.ws.close('dropped');
      expect(controller.getSnapshot().transcript.map((i) => i.type === 'agent_output' && i.state)).toEqual([
        'done',
        'cancelled',
      ]);
    });

    it('keeps the output of the dropped connection cancelled when a resume reuses its output index', async () => {
      const { controller, server: first } = await live();
      first.send({ type: 'agent_output_start', output_index: 0 });
      first.ws.close('dropped');

      const resuming = controller.resume(() => joinTarget());
      const second = await FakeServer.latest();
      second.ready();
      await resuming;
      second.send({ type: 'agent_output_start', output_index: 0 });

      expect(controller.getSnapshot().transcript.map((i) => i.type === 'agent_output' && i.state)).toEqual([
        'cancelled',
        'speaking',
      ]);
    });
  });

  it('keeps the snapshot frozen and replaces it on change', async () => {
    const { controller, server } = await live();
    const listener = jest.fn();
    controller.subscribe(listener);
    const before = controller.getSnapshot();
    server.send({ type: 'user_hearing', final: 'a', nonfinal: 'b' });

    expect(listener).toHaveBeenCalled();
    expect(controller.getSnapshot()).not.toBe(before);
    expect(Object.isFrozen(controller.getSnapshot())).toBe(true);
    expect(Object.isFrozen(controller.getSnapshot().transcript[0])).toBe(true);
    expect(READY.interaction_id).toBe(controller.interactionId);
  });
});

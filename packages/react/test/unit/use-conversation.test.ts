import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { StrictMode, createElement, useState, type ReactNode } from 'react';
import { SonioxClient, type InteractionClientGrant, type PermissionResolver } from '@soniox/client';

import { FakeServer } from '../../../core/test/utils/interaction-server';
import { MockWebSocket, installMockWebSocket, restoreMockWebSocket } from '../../../core/test/utils/mock-websocket';
import {
  MockAudioContext,
  MockAudioWorkletNode,
  createMockStream,
  createMockTrack,
  installWebAudio,
  mockGetUserMedia,
  type MockTrack,
} from '../../../client/test/utils/web-audio';
import {
  ConversationProvider,
  SonioxProvider,
  defineToolHandlers,
  useConversation,
  useConversationAppStateView,
  useConversationContext,
  useConversationLog,
  useConversationSnapshot,
  useConversationAppState,
  toBrowserConversation,
  type UseConversationConfig,
  type UseConversationReturn,
} from '../../src';

const GRANT: InteractionClientGrant = {
  interaction_id: 'int-1',
  ws_url: 'wss://interactions.test/ws/int-1',
  temp_api_key: 'temp-key',
  expires_at: '2026-12-03T12:00:00Z',
};

/** Let timers at 0 and promise callbacks run, inside act. */
async function flush(): Promise<void> {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(0);
  });
}

/** The latest server, once the code under test opened its socket. */
async function latestServer(): Promise<FakeServer> {
  let server!: FakeServer;
  await act(async () => {
    server = await FakeServer.latest();
  });
  return server;
}

/** Answer `interaction_ready` and let start() settle. */
async function ready(server: FakeServer): Promise<void> {
  await act(async () => {
    server.ready();
    await jest.advanceTimersByTimeAsync(0);
  });
}

/**
 * Run outside act, as a browser does: React renders on its scheduler, after
 * the microtasks of the code that set the state.
 */
async function outsideAct(run: () => void): Promise<void> {
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const saved = g.IS_REACT_ACT_ENVIRONMENT;
  g.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    run();
    for (let i = 0; i < 10; i++) await jest.advanceTimersByTimeAsync(5);
  } finally {
    g.IS_REACT_ACT_ENVIRONMENT = saved;
  }
}

/** The JSON messages of the server, without `position` reports. */
function sentTypes(server: FakeServer): string[] {
  return server.types().filter((type) => type !== 'position');
}

describe('useConversation', () => {
  let restoreAudio: () => void;
  let track: MockTrack;
  let getUserMedia: jest.Mock;
  let getGrant: jest.Mock;

  beforeEach(() => {
    // React queues its render scheduling in a microtask: keep microtasks real, as in a browser.
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    restoreAudio = installWebAudio();
    installMockWebSocket();
    track = createMockTrack();
    getUserMedia = mockGetUserMedia(jest.fn(async () => createMockStream(track)));
    getGrant = jest.fn(async () => GRANT);
  });

  afterEach(() => {
    restoreMockWebSocket();
    restoreAudio();
    jest.useRealTimers();
  });

  /** A component with one conversation and a start button. */
  function Voice(props: {
    config?: Partial<UseConversationConfig>;
    onRender?: (voice: UseConversationReturn) => void;
    onClick?: (voice: UseConversationReturn) => void;
    children?: (voice: UseConversationReturn) => ReactNode;
  }) {
    const voice = useConversation({ getGrant, ...props.config });
    props.onRender?.(voice);
    return createElement(
      'div',
      null,
      createElement('button', { onClick: () => (props.onClick ? props.onClick(voice) : void voice.start()) }, 'start'),
      createElement('span', { 'data-testid': 'status' }, voice.status),
      props.children?.(voice)
    );
  }

  it('calls start synchronously from the click: the AudioContext exists before any await', async () => {
    let contextsAfterStart = -1;
    const view = render(
      createElement(Voice, {
        onClick: (voice) => {
          void voice.start();
          contextsAfterStart = MockAudioContext.instances.length;
        },
      })
    );

    fireEvent.click(view.getByText('start'));
    expect(contextsAfterStart).toBe(1);
    expect(MockAudioContext.instances[0]!.resume).toHaveBeenCalled();
    expect(getGrant).not.toHaveBeenCalled();
    expect(view.getByTestId('status').textContent).toBe('connecting');

    const server = await latestServer();
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getGrant).toHaveBeenCalledWith({
      initial_state: {},
      resume_interaction_id: null,
      ui_tools: [],
      signal: expect.any(AbortSignal),
    });
    await ready(server);
    expect(view.getByTestId('status').textContent).toBe('live');
  });

  it('exposes the snapshot with camelCase fields and stable actions', async () => {
    const renders: UseConversationReturn[] = [];
    const view = render(createElement(Voice, { onRender: (voice) => renders.push(voice) }));
    const first = renders[renders.length - 1]!;
    expect(first).toMatchObject({
      status: 'idle',
      phase: 'idle',
      isLive: false,
      isConnecting: false,
      isAgentSpeaking: false,
      interactionId: null,
      transcript: [],
      hearing: { final: '', nonfinal: '' },
      microphoneMuted: false,
      speakerMuted: false,
      microphoneStatus: 'off',
      error: null,
    });

    fireEvent.click(view.getByText('start'));
    expect(renders[renders.length - 1]!.isConnecting).toBe(true);
    await ready(await latestServer());

    const live = renders[renders.length - 1]!;
    expect(live).toMatchObject({
      status: 'live',
      phase: 'live',
      isLive: true,
      interactionId: 'int-1',
      microphoneStatus: 'on',
    });
    expect(live.transcript).toEqual([]);
    expect(live.start).toBe(first.start);
    expect(live.sendUserText).toBe(first.sendUserText);
    expect(live.conversation).toBe(first.conversation);

    act(() => live.setMicrophoneMuted(true));
    expect(renders[renders.length - 1]!.microphoneMuted).toBe(true);
  });

  it('buffers 0.3 s of each output by default, and playerPrerollS changes it', async () => {
    const player = () =>
      MockAudioWorkletNode.instances.find((node) => node.name === 'soniox-agent-player')!.options.processorOptions;
    const first = render(createElement(Voice));
    fireEvent.click(first.getByText('start'));
    await ready(await latestServer());
    expect(player()).toMatchObject({ prerollSeconds: 0.3 });
    first.unmount();

    MockAudioWorkletNode.instances = [];
    const second = render(createElement(Voice, { config: { playerPrerollS: 0.6 } }));
    fireEvent.click(second.getByText('start'));
    await ready(await latestServer());
    expect(player()).toMatchObject({ prerollSeconds: 0.6 });
  });

  it('derives isActive, canStart and isStopping from the status, through stopping', async () => {
    const renders: UseConversationReturn[] = [];
    const view = render(createElement(Voice, { onRender: (voice) => renders.push(voice) }));
    const flags = () => {
      const { status, isActive, canStart, isStopping } = renders[renders.length - 1]!;
      return { status, isActive, canStart, isStopping };
    };
    expect(flags()).toEqual({ status: 'idle', isActive: false, canStart: true, isStopping: false });
    fireEvent.click(view.getByText('start'));
    expect(flags()).toEqual({ status: 'connecting', isActive: true, canStart: false, isStopping: false });
    const server = await latestServer();
    await ready(server);
    expect(flags()).toEqual({ status: 'live', isActive: true, canStart: false, isStopping: false });

    act(() => void renders[renders.length - 1]!.stop());
    expect(flags()).toEqual({ status: 'stopping', isActive: true, canStart: false, isStopping: true });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(300);
      server.send({ type: 'interaction_ended', reason: 'client_stop', message: null });
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(flags()).toEqual({ status: 'ended', isActive: false, canStart: true, isStopping: false });
  });

  it('getState() is stable and returns the latest state, also between renders', async () => {
    const renders: UseConversationReturn[] = [];
    const seenByTool: (string | null)[] = [];
    const view = render(
      createElement(Voice, {
        onRender: (voice) => renders.push(voice),
        config: {
          toolHandlers: {
            whoami: () => {
              const state = renders[0]!.getState();
              seenByTool.push(state.interactionId);
              return state.status;
            },
          },
        },
      })
    );
    const first = renders[0]!;
    expect(first.getState()).toBe(first.getState());
    expect(first.getState()).toMatchObject({ status: 'idle', canStart: true, interactionId: null });

    fireEvent.click(view.getByText('start'));
    const server = await latestServer();
    await ready(server);
    const latest = renders[renders.length - 1]!;
    expect(latest.getState).toBe(first.getState);
    // The first render's getState sees the live conversation.
    expect(first.getState()).toMatchObject({ status: 'live', isActive: true, interactionId: 'int-1' });
    expect(first.getState().snapshot).toBe(latest.conversation.getSnapshot());
    // Same object while nothing changes; the render's fields agree with it.
    expect(first.getState()).toBe(first.getState());
    expect(first.getState().transcript).toBe(latest.transcript);

    await act(async () => {
      server.send({ type: 'tool_call', call_id: 'c1', name: 'whoami', arguments: '{}' });
      await jest.advanceTimersByTimeAsync(10);
    });
    expect(seenByTool).toEqual(['int-1']);
    expect(server.sent().find((m) => m.type === 'tool_result')).toMatchObject({ call_id: 'c1', result: 'live' });
  });

  it('takes toolHandlers as a lookup function, like BrowserConversation, and objects built with defineToolHandlers', async () => {
    const handlers = defineToolHandlers({
      greet: (args: { name: string }, call) => `hi ${args.name} (${call.call_id})`,
    });
    const lookup = jest.fn((name: string) => (name === 'greet' ? handlers.greet : undefined));
    const view = render(createElement(Voice, { config: { toolHandlers: lookup } }));
    fireEvent.click(view.getByText('start'));
    const server = await latestServer();
    await ready(server);
    await act(async () => {
      server.send({ type: 'tool_call', call_id: 'c1', name: 'greet', arguments: '{"name":"Ana"}' });
      server.send({ type: 'tool_call', call_id: 'c2', name: 'toString', arguments: '{}' });
      await jest.advanceTimersByTimeAsync(10);
    });
    expect(lookup).toHaveBeenCalledWith('greet');
    const results = server.sent().filter((m) => m.type === 'tool_result');
    expect(results).toHaveLength(2);
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ call_id: 'c1', result: 'hi Ana (c1)' }),
        expect.objectContaining({ call_id: 'c2', error: expect.stringContaining('no handler') }),
      ])
    );

    // An object of handlers is looked up by own name only.
    view.rerender(createElement(Voice, { config: { toolHandlers: handlers } }));
    await act(async () => {
      server.send({ type: 'tool_call', call_id: 'c3', name: 'greet', arguments: '{"name":"Bo"}' });
      await jest.advanceTimersByTimeAsync(10);
    });
    expect(
      server
        .sent()
        .filter((m) => m.type === 'tool_result')
        .at(-1)
    ).toMatchObject({ result: 'hi Bo (c3)' });
  });

  it('exposes the grant, and resumes with getGrant and the previous interaction', async () => {
    const renders: UseConversationReturn[] = [];
    const view = render(createElement(Voice, { onRender: (voice) => renders.push(voice) }));
    expect(renders[renders.length - 1]!.grant).toBeNull();
    fireEvent.click(view.getByText('start'));
    const first = await latestServer();
    await ready(first);
    expect(renders[renders.length - 1]!.grant).toBe(GRANT);

    const moved = { ...GRANT, interaction_id: 'int-2', extra: true };
    getGrant.mockImplementationOnce(async () => moved);
    let resuming!: Promise<void>;
    act(() => {
      resuming = renders[renders.length - 1]!.resume();
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(300);
      first.send({ type: 'interaction_ended', reason: 'client_stop', message: null });
    });
    const second = await latestServer();
    expect(getGrant).toHaveBeenLastCalledWith(expect.objectContaining({ resume_interaction_id: 'int-1' }));
    expect(getGrant).toHaveBeenCalledTimes(2);
    await act(async () => {
      second.ready({ interaction_id: 'int-2' });
      await jest.advanceTimersByTimeAsync(0);
      await resuming;
    });
    expect(renders[renders.length - 1]).toMatchObject({ status: 'live', interactionId: 'int-2', grant: moved });
  });

  it('stops with a time limit given as timeoutMs', async () => {
    const renders: UseConversationReturn[] = [];
    const view = render(createElement(Voice, { onRender: (voice) => renders.push(voice) }));
    fireEvent.click(view.getByText('start'));
    await ready(await latestServer());
    let stopped!: Promise<unknown>;
    await act(async () => {
      stopped = renders[renders.length - 1]!.stop({ timeoutMs: 500 });
      await jest.advanceTimersByTimeAsync(500);
    });
    await expect(stopped).resolves.toMatchObject({ cause: 'closed' });
    expect(renders[renders.length - 1]).toMatchObject({ status: 'ended', phase: 'ended' });
  });

  it('reports a dropped connection as the phase dropped', async () => {
    const renders: UseConversationReturn[] = [];
    const view = render(createElement(Voice, { onRender: (voice) => renders.push(voice) }));
    fireEvent.click(view.getByText('start'));
    const server = await latestServer();
    await ready(server);
    await act(async () => {
      server.ws.close(1006);
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(renders[renders.length - 1]).toMatchObject({ status: 'ended', phase: 'dropped' });
  });

  it('resumes by itself after a dropped connection with resumeOnConnectionLost', async () => {
    const renders: UseConversationReturn[] = [];
    const view = render(
      createElement(Voice, {
        config: { resumeOnConnectionLost: { attempts: 1, delayMs: 200 } },
        onRender: (voice) => renders.push(voice),
      })
    );
    fireEvent.click(view.getByText('start'));
    const first = await latestServer();
    await ready(first);

    await act(async () => {
      first.ws.close(1006);
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(renders[renders.length - 1]!.status).toBe('resuming');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(200);
    });
    expect(getGrant).toHaveBeenLastCalledWith(expect.objectContaining({ resume_interaction_id: 'int-1' }));
    const second = await latestServer();
    await act(async () => {
      second.ready({ interaction_id: 'int-2' });
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(renders[renders.length - 1]).toMatchObject({ status: 'live', interactionId: 'int-2' });
  });

  it('resumes a chosen interaction before the first start, and ignores a resume without one', async () => {
    const renders: UseConversationReturn[] = [];
    render(createElement(Voice, { onRender: (voice) => renders.push(voice) }));
    await act(async () => {
      await renders[renders.length - 1]!.resume();
    });
    expect(getGrant).not.toHaveBeenCalled();
    expect(renders[renders.length - 1]!.status).toBe('idle');

    let resuming!: Promise<void>;
    act(() => {
      resuming = renders[renders.length - 1]!.resume({ interactionId: 'int-0' });
    });
    const server = await latestServer();
    expect(getGrant).toHaveBeenCalledWith(expect.objectContaining({ resume_interaction_id: 'int-0' }));
    await act(async () => {
      server.ready({ interaction_id: 'int-2' });
      await jest.advanceTimersByTimeAsync(0);
      await resuming;
    });
    expect(renders[renders.length - 1]).toMatchObject({ status: 'live', interactionId: 'int-2' });
  });

  it('in Strict Mode, opens one connection and releases the microphone on unmount', async () => {
    const view = render(createElement(StrictMode, null, createElement(Voice)));

    fireEvent.click(view.getByText('start'));
    const server = await latestServer();
    await ready(server);

    expect(MockAudioContext.instances).toHaveLength(1);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getGrant).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('status').textContent).toBe('live');

    view.unmount();
    expect(track.stop).toHaveBeenCalled();
    expect(server.ws.readyState).toBe(MockWebSocket.CLOSED);
    expect(MockAudioContext.instances[0]!.close).toHaveBeenCalled();
  });

  it('releases a microphone opened while connecting when it unmounts', async () => {
    let releaseGrant!: (grant: InteractionClientGrant) => void;
    getGrant.mockImplementation(() => new Promise((resolve) => (releaseGrant = resolve)));
    const onError = jest.fn();
    const view = render(createElement(StrictMode, null, createElement(Voice, { config: { onError } })));

    fireEvent.click(view.getByText('start'));
    await flush();
    expect(getGrant).toHaveBeenCalledTimes(1);

    view.unmount();
    expect(track.stop).toHaveBeenCalled();
    releaseGrant(GRANT);
    await flush();
    expect(MockWebSocket.instances).toHaveLength(0);
    expect(onError).not.toHaveBeenCalled();
  });

  it('flushes the state an update mirrors before the event and the text it sends', async () => {
    function Page({ voice, page }: { voice: UseConversationReturn; page: string }) {
      useConversationAppState(voice, 'page', { id: page });
      return null;
    }
    let ask!: () => void;
    let askByText!: () => void;
    function App() {
      const voice = useConversation({ getGrant });
      const [page, setPage] = useState('home');
      ask = () => {
        setPage('prices');
        void voice.sendEvent('user', { pressed: 'prices' });
      };
      askByText = () => {
        setPage('terms');
        void voice.sendUserText('What are the terms?');
      };
      return createElement(
        'div',
        null,
        createElement('button', { onClick: () => void voice.start() }, 'start'),
        createElement(Page, { voice, page })
      );
    }
    const view = render(createElement(App));
    fireEvent.click(view.getByText('start'));
    const server = await latestServer();
    await ready(server);
    // The first app state goes out at ready.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(2000);
    });
    const before = server.sent().length;

    await outsideAct(() => ask());

    const after = server
      .sent()
      .slice(before)
      .filter((m) => m.type !== 'position');
    expect(after.map((m) => m.type)).toEqual(['state', 'event']);
    expect(after[0]).toMatchObject({ name: 'page', content: '{"id":"prices"}' });
    expect(after[1]).toMatchObject({ source: 'user', content: '{"pressed":"prices"}' });

    await act(async () => {
      await jest.advanceTimersByTimeAsync(2000);
    });
    const beforeText = server.sent().length;
    await outsideAct(() => askByText());
    const text = server
      .sent()
      .slice(beforeText)
      .filter((m) => m.type !== 'position');
    expect(text.map((m) => m.type)).toEqual(['state', 'user_text']);
    expect(text[0]).toMatchObject({ name: 'page', content: '{"id":"terms"}' });
  });

  it('runs the latest tool handler and sends its result after the state it set', async () => {
    function Selection({ voice, item }: { voice: UseConversationReturn; item: string | null }) {
      useConversationAppState(voice, 'selection', item);
      return null;
    }
    function App({ prefix }: { prefix: string }) {
      const [item, setItem] = useState<string | null>(null);
      const voice = useConversation({
        getGrant,
        toolHandlers: {
          select: async ({ id }: { id: string }) => {
            // As after a fetch: the state changes after the call's own render.
            await new Promise((resolve) => setTimeout(resolve, 1));
            setItem(`${prefix}${id}`);
            return 'selected';
          },
        },
      });
      return createElement(
        'div',
        null,
        createElement('button', { onClick: () => void voice.start() }, 'start'),
        createElement(Selection, { voice, item })
      );
    }
    const view = render(createElement(App, { prefix: 'old-' }));
    fireEvent.click(view.getByText('start'));
    const server = await latestServer();
    await ready(server);
    view.rerender(createElement(App, { prefix: 'new-' }));
    const before = server.sent().length;

    await outsideAct(() => {
      server.send({ type: 'tool_call', call_id: 'c1', name: 'select', arguments: '{"id":"7"}' });
    });

    const after = server
      .sent()
      .slice(before)
      .filter((m) => m.type !== 'position');
    expect(after.map((m) => m.type)).toEqual(['state', 'tool_result']);
    expect(after[0]).toMatchObject({ name: 'selection', content: 'new-7' });
    expect(after[1]).toMatchObject({ call_id: 'c1', result: 'selected' });
  });

  it('clears the state on unmount and on a name change, and compares content as text', async () => {
    function Field({ voice, name, value }: { voice: UseConversationReturn; name: string; value: object }) {
      useConversationAppState(voice, name, value);
      return null;
    }
    let voice!: UseConversationReturn;
    function App({ show, name, value }: { show: boolean; name: string; value: object }) {
      voice = useConversation({ getGrant });
      return show ? createElement(Field, { voice, name, value }) : null;
    }
    const content = (name: string) =>
      voice.conversation.appState.getSnapshot().rows.find((row) => row.name === name)?.content;

    const view = render(createElement(App, { show: true, name: 'form', value: { a: 1 } }));
    expect(content('form')).toBe('{"a":1}');

    const set = jest.spyOn(voice.conversation, 'setAppState');
    view.rerender(createElement(App, { show: true, name: 'form', value: { a: 1 } }));
    expect(set).not.toHaveBeenCalled();

    view.rerender(createElement(App, { show: true, name: 'other', value: { a: 1 } }));
    expect(content('form')).toBeNull();
    expect(content('other')).toBe('{"a":1}');

    view.rerender(createElement(App, { show: false, name: 'other', value: { a: 1 } }));
    expect(content('other')).toBeNull();
  });

  it('disposes the conversation on unmount', async () => {
    const onEnded = jest.fn();
    const view = render(createElement(Voice, { config: { onEnded } }));
    fireEvent.click(view.getByText('start'));
    const server = await latestServer();
    await ready(server);

    view.unmount();
    expect(server.ws.readyState).toBe(MockWebSocket.CLOSED);
    expect(onEnded).toHaveBeenCalledWith({ cause: 'closed', reason: null, message: null });
  });

  it('serves the provider form of useConversationAppState, useConversationAppStateView and useConversationLog', async () => {
    let rows: readonly { name: string; content: string | null }[] = [];
    let logLength = 0;
    let fromContext: unknown = null;
    function Child() {
      useConversationAppState('cart', ['apple']);
      rows = useConversationAppStateView().rows;
      logLength = useConversationLog().length;
      fromContext = useConversationContext();
      return null;
    }
    let voice!: UseConversationReturn;
    function App() {
      voice = useConversation({ getGrant, log: true });
      return createElement(
        ConversationProvider,
        { value: voice },
        createElement('button', { onClick: () => void voice.start() }, 'start'),
        createElement(Child)
      );
    }
    const view = render(createElement(App));
    expect(rows).toEqual([expect.objectContaining({ name: 'cart', content: '["apple"]', status: 'unsent' })]);
    expect(fromContext).toBe(voice);

    fireEvent.click(view.getByText('start'));
    await ready(await latestServer());
    expect(getGrant).toHaveBeenCalledWith(expect.objectContaining({ initial_state: { cart: '["apple"]' } }));
    expect(logLength).toBeGreaterThan(0);
  });

  it('types the grant with the fields the backend adds, and serves the full snapshot', async () => {
    interface AppGrant extends InteractionClientGrant {
      details: { title: string };
    }
    const grant: AppGrant = { ...GRANT, details: { title: 'Support' } };
    let title: string | undefined;
    let snapshotGrant: AppGrant | undefined;
    let voice!: UseConversationReturn<AppGrant>;
    function Child() {
      // A conversation with a grant type is a target of these hooks, and of the provider.
      useConversationAppState(voice, 'page', 'home');
      snapshotGrant = useConversationSnapshot<AppGrant>().grant ?? undefined;
      return null;
    }
    function App() {
      voice = useConversation<AppGrant>({ getGrant: async () => grant });
      title = voice.grant?.details.title;
      return createElement(
        ConversationProvider,
        { value: voice },
        createElement('button', { onClick: () => void voice.start() }, 'start'),
        createElement(Child)
      );
    }
    const view = render(createElement(App));
    expect(toBrowserConversation(voice)).toBe(voice.conversation);
    fireEvent.click(view.getByText('start'));
    await ready(await latestServer());
    expect(title).toBe('Support');
    expect(snapshotGrant).toBe(grant);
    expect(voice.conversation.grant?.details.title).toBe('Support');
  });

  it('takes camelCase options in sendEvent, and sends stop_agent_output on stopAgentOutput', async () => {
    const renders: UseConversationReturn[] = [];
    const view = render(createElement(Voice, { onRender: (voice) => renders.push(voice) }));
    fireEvent.click(view.getByText('start'));
    const server = await latestServer();
    await ready(server);
    act(() => {
      void renders[renders.length - 1]!.sendEvent('user', 'clicked', { allowInterruptingUser: true });
    });
    await flush();
    act(() => renders[renders.length - 1]!.stopAgentOutput());
    expect(server.sent().filter((m) => m.type !== 'position')).toEqual([
      { type: 'event', source: 'user', content: 'clicked', allow_interrupting_user: true },
      { type: 'stop_agent_output' },
    ]);
  });

  it('warns once in development when an option read at the first render changes', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const view = render(
      createElement(Voice, { config: { log: true, speakerMuted: false, options: { before_send: () => {} } } })
    );
    // Inline objects and callbacks with the same content are no change.
    view.rerender(
      createElement(Voice, { config: { log: true, speakerMuted: false, options: { before_send: () => {} } } })
    );
    expect(warn).not.toHaveBeenCalled();
    view.rerender(createElement(Voice, { config: { log: { limit: 10 }, speakerMuted: true } }));
    view.rerender(createElement(Voice, { config: { log: false } }));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/options, log, speakerMuted changed after the first render/);
    warn.mockRestore();
  });

  it('accepts a BrowserConversation as the provider value and target', () => {
    let rows: readonly { name: string }[] = [];
    function Child() {
      useConversationAppState('page', 'home');
      rows = useConversationAppStateView().rows;
      return null;
    }
    function App() {
      const voice = useConversation({ getGrant });
      return createElement(ConversationProvider, { value: voice.conversation }, createElement(Child));
    }
    render(createElement(App));
    expect(rows.map((row) => row.name)).toEqual(['page']);
  });

  it('throws a clear error for the provider form without a provider', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => renderHook(() => useConversationAppState('page', 'home'))).toThrow(/ConversationProvider/);
    expect(() => renderHook(() => useConversationContext())).toThrow(/ConversationProvider/);
    spy.mockRestore();
  });

  it('runs two conversations in one component', async () => {
    let a!: UseConversationReturn;
    let b!: UseConversationReturn;
    function Two() {
      a = useConversation({ getGrant: async () => GRANT });
      b = useConversation({ getGrant: async () => ({ ...GRANT, interaction_id: 'int-2' }) });
      useConversationAppState(a, 'who', 'a');
      useConversationAppState(b, 'who', 'b');
      return null;
    }
    render(createElement(Two));
    expect(a.conversation).not.toBe(b.conversation);

    act(() => void a.start());
    const serverA = await latestServer();
    await ready(serverA);
    act(() => void b.start());
    const serverB = await latestServer();
    await act(async () => {
      serverB.ready({ interaction_id: 'int-2' });
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(serverA).not.toBe(serverB);
    expect([a.status, b.status]).toEqual(['live', 'live']);
    expect([a.interactionId, b.interactionId]).toEqual(['int-1', 'int-2']);

    await act(async () => {
      void a.sendUserText('to a');
      void b.sendUserText('to b');
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(serverA.sent().filter((m) => m.type === 'user_text')).toEqual([{ type: 'user_text', text: 'to a' }]);
    expect(serverB.sent().filter((m) => m.type === 'user_text')).toEqual([{ type: 'user_text', text: 'to b' }]);
  });

  it('works without a SonioxProvider, and uses the provider client permissions when present', async () => {
    const check = jest.fn(async () => ({ status: 'denied' as const, can_request: false }));
    const permissions = { check, request: jest.fn() } as unknown as PermissionResolver;
    const client = new SonioxClient({ api_key: 'temp:test', permissions });
    const onError = jest.fn();
    const view = render(createElement(SonioxProvider, { client }, createElement(Voice, { config: { onError } })));
    fireEvent.click(view.getByText('start'));
    await flush();

    expect(check).toHaveBeenCalledWith('microphone');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(view.getByTestId('status').textContent).toBe('ended');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]).toHaveLength(1);
  });

  it('resolves every action instead of rejecting, idle or live', async () => {
    const renders: UseConversationReturn[] = [];
    const view = render(createElement(Voice, { onRender: (voice) => renders.push(voice) }));
    const voice = () => renders[renders.length - 1]!;
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const all = () => [
      voice().sendUserText('hi'),
      voice().sendEvent('user', circular),
      voice().openMicrophone(),
      voice().resume(),
      voice().stopAfterPlayback(0),
    ];
    await act(async () => {
      await expect(Promise.all(all())).resolves.toEqual([false, false, false, undefined, expect.anything()]);
    });
    fireEvent.click(view.getByText('start'));
    await ready(await latestServer());
    await act(async () => {
      const settled = Promise.allSettled([...all(), voice().stop()]);
      await jest.advanceTimersByTimeAsync(5000);
      expect((await settled).map((r) => r.status)).not.toContain('rejected');
    });
  });

  it('never rejects start, and ends with the reason it could not begin', async () => {
    let voice!: UseConversationReturn;
    const onError = jest.fn();
    const onEnded = jest.fn();
    function App() {
      voice = useConversation({ getGrant, onError, onEnded });
      return null;
    }
    render(createElement(App));
    getUserMedia.mockRejectedValueOnce(new DOMException('Permission denied', 'NotAllowedError'));
    await act(async () => {
      await expect(voice.start()).resolves.toBeUndefined();
    });
    expect(voice).toMatchObject({ status: 'ended', canStart: true, end: { cause: 'error', reason: null } });
    const fatal = voice.error;
    expect(fatal).toBeInstanceOf(Error);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(fatal);
    expect(onEnded).toHaveBeenCalledWith({ cause: 'error', reason: null, message: fatal!.message });

    // Without an AudioContext, start() fails the same way.
    const saved = (globalThis as { AudioContext?: unknown }).AudioContext;
    delete (globalThis as { AudioContext?: unknown }).AudioContext;
    try {
      await act(async () => {
        await expect(voice.start()).resolves.toBeUndefined();
      });
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = saved;
    }
    expect(voice.error).toBeInstanceOf(Error);
    expect(voice.error).not.toBe(fatal);
    expect(voice).toMatchObject({ status: 'ended', end: { cause: 'error', reason: null } });
    expect(onError).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenLastCalledWith(voice.error);
  });

  it('ignores start while a conversation runs', async () => {
    let voice!: UseConversationReturn;
    function App() {
      voice = useConversation({ getGrant });
      return null;
    }
    render(createElement(App));
    act(() => void voice.start());
    await ready(await latestServer());
    await act(async () => {
      await expect(voice.start()).resolves.toBeUndefined();
    });
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(voice.error).toBeNull();
  });

  it('forwards agent text and tool ends to the latest callbacks', async () => {
    const onAgentOutputTextEnd = jest.fn();
    const onToolResult = jest.fn();
    const view = render(createElement(Voice, { config: { onAgentOutputTextEnd: () => {}, onToolResult: () => {} } }));
    fireEvent.click(view.getByText('start'));
    const server = await latestServer();
    await ready(server);
    view.rerender(
      createElement(Voice, { config: { onAgentOutputTextEnd, onToolResult, toolHandlers: { ping: () => 'pong' } } })
    );

    await act(async () => {
      server.send({ type: 'agent_output_start', output_index: 0 });
      server.send({ type: 'agent_output_text_end', output_index: 0, text: 'Hello.' });
      server.send({ type: 'agent_output_end', output_index: 0 });
      server.send({ type: 'tool_call', call_id: 'c1', name: 'ping', arguments: '{}' });
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(sentTypes(server)).toContain('tool_result');
    await act(async () => {
      server.send({ type: 'tool_result', call_id: 'c1', status: 'ok', output: 'pong' });
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(onToolResult).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'tool_call', name: 'ping' }),
      expect.objectContaining({ type: 'tool_result', status: 'ok', output: 'pong' })
    );
    expect(onAgentOutputTextEnd).toHaveBeenCalledWith('Hello.', 0);
  });
});

import { FakeServer } from '../../../core/test/utils/interaction-server';
import { installMockWebSocket, restoreMockWebSocket, MockWebSocket } from '../../../core/test/utils/mock-websocket';
import {
  AudioPermissionError,
  AudioUnavailableError,
  BrowserConversation,
  Conversation,
  SonioxClient,
  StateError,
  type BrowserConversationOptions,
  type InteractionClientGrant,
  type PermissionResolver,
} from '../../src';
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
  playedChunk,
  type MockTrack,
} from '../utils/web-audio';

const GRANT: InteractionClientGrant = {
  interaction_id: 'int-1',
  ws_url: 'wss://interactions.test/ws/int-1',
  temp_api_key: 'temp-key',
  expires_at: '2026-12-03T12:00:00Z',
};

function denied(): DOMException {
  return new DOMException('Permission denied', 'NotAllowedError');
}

describe('BrowserConversation', () => {
  let restoreAudio: () => void;
  let track: MockTrack;
  let getUserMedia: jest.Mock;
  let order: string[];

  beforeEach(() => {
    jest.useFakeTimers();
    restoreAudio = installWebAudio();
    installMockWebSocket();
    order = [];
    track = createMockTrack({ sampleRate: 48000, echoCancellation: true });
    getUserMedia = mockGetUserMedia(
      jest.fn(async () => {
        order.push('getUserMedia');
        return createMockStream(track);
      })
    );
  });

  afterEach(() => {
    restoreMockWebSocket();
    restoreAudio();
    jest.useRealTimers();
  });

  function create(options: Partial<BrowserConversationOptions> = {}) {
    const get_grant = jest.fn(async (_context: unknown) => {
      order.push('get_grant');
      return GRANT;
    });
    const interaction = new BrowserConversation({ get_grant, ...options });
    return { interaction, get_grant };
  }

  function context(): MockAudioContext {
    expect(MockAudioContext.instances).toHaveLength(1);
    return MockAudioContext.instances[0]!;
  }

  function nodes(name: 'soniox-pcm-mic' | 'soniox-agent-player'): MockAudioWorkletNode[] {
    return MockAudioWorkletNode.instances.filter((n) => n.name === name);
  }

  function micNode(): MockAudioWorkletNode {
    const mics = nodes('soniox-pcm-mic');
    expect(mics).toHaveLength(1);
    return mics[0]!;
  }

  /** Start, answer interaction_ready, and wait until start() resolves. */
  async function startLive(interaction: BrowserConversation, ready?: object) {
    const started = interaction.start();
    const server = await FakeServer.latest();
    server.ready(ready);
    await jest.advanceTimersByTimeAsync(0);
    await started;
    return server;
  }

  it('warns once when a form or an action appears in a call that started without the UI tools', async () => {
    const { interaction } = create({ microphone: false });
    const warnings: string[] = [];
    interaction.on('warning', (error) => warnings.push(error.message));
    // Before the call, a form only joins the tools of the next call.
    interaction.form({ name: 'early', fields: { a: { label: 'A' } } }).stop();
    await startLive(interaction);
    expect(warnings).toEqual([]);
    interaction.form({ name: 'late', fields: { a: { label: 'A' } } });
    interaction.action({ name: 'next', description: 'Next.', run: () => 'ok' });
    expect(warnings).toEqual([
      'The form "late" appeared after the call started without the UI tools: Omnio cannot see or use it. For a page ' +
        'whose forms, actions or items appear only during the call, pass the option ui_tools: true to the conversation.',
    ]);
  });

  it('does not warn when the call started with the UI tools', async () => {
    const { interaction } = create({ microphone: false, ui_tools: true });
    const warnings: string[] = [];
    interaction.on('warning', (error) => warnings.push(error.message));
    await startLive(interaction);
    interaction.form({ name: 'late', fields: { a: { label: 'A' } } });
    interaction.action({ name: 'next', description: 'Next.', run: () => 'ok' });
    expect(warnings).toEqual([]);
  });

  it('joins a relative ws_url resolved against the page, http(s) mapped to ws(s)', async () => {
    const { interaction } = create({
      microphone: false,
      get_grant: async () => ({ ...GRANT, ws_url: '/api/demo-ws?id=1' }),
    });
    const server = await startLive(interaction);
    const expected = new URL('/api/demo-ws?id=1', location.href);
    expected.protocol = expected.protocol === 'https:' ? 'wss:' : 'ws:';
    expect(server.ws.url).toBe(expected.href);
  });

  it('creates the AudioContext synchronously, asks for the microphone before the grant, and builds the nodes at ready', async () => {
    const { interaction, get_grant } = create();

    const started = interaction.start();
    // Synchronously, inside the click: the context exists and was resumed.
    const ctx = context();
    expect(ctx.resume).toHaveBeenCalled();
    expect(get_grant).not.toHaveBeenCalled();
    expect(interaction.getSnapshot().status).toBe('connecting');

    const server = await FakeServer.latest();
    expect(order).toEqual(['getUserMedia', 'get_grant']);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    expect(get_grant).toHaveBeenCalledWith({
      initial_state: {},
      resume_interaction_id: null,
      ui_tools: [],
      signal: expect.any(AbortSignal),
    });
    // The key rides in the subprotocol; worklets load during the grant, nodes wait for ready.
    expect(server.ws.url).toBe(GRANT.ws_url);
    expect(server.ws.protocols).toEqual(expect.arrayContaining([expect.stringContaining('temp-key')]));
    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(2);
    expect(MockAudioWorkletNode.instances).toHaveLength(0);
    expect(interaction.getSnapshot().microphone_status).toBe('on');

    server.ready();
    await jest.advanceTimersByTimeAsync(0);
    await started;

    expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(2);
    const mic = micNode();
    expect(mic.options.processorOptions).toEqual({ targetRate: 16000, chunkMs: 40 });
    const [player] = nodes('soniox-agent-player');
    expect(player!.options.processorOptions).toEqual({ sourceRate: 24000, prerollSeconds: 0.3, fadeSeconds: 0.1 });
    // Mic and player share the one context.
    expect(mic.context).toBe(ctx);
    expect(player!.context).toBe(ctx);
    expect((mic as any).connections).toEqual([ctx.destination]);

    const snapshot = interaction.getSnapshot();
    expect(snapshot).toMatchObject({
      status: 'live',
      interaction_id: 'int-1',
      microphone_status: 'on',
      microphone_muted: false,
      speaker_muted: false,
      audio_running: true,
    });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(interaction.getSnapshot()).toBe(snapshot);
  });

  it('sends the microphone audio once live, with the microphone_audio tap and mute zeroing', async () => {
    const { interaction } = create();
    const taps: { pcm: Int16Array; info: any }[] = [];
    interaction.on('microphone_audio', (pcm, info) => taps.push({ pcm, info }));
    const server = await startLive(interaction);

    micNode().port.emit(micChunk(Int16Array.from([100, -200]).buffer));
    expect(server.binary()).toHaveLength(1);
    expect(Array.from(new Int16Array(server.binary()[0]!.slice().buffer))).toEqual([100, -200]);

    interaction.setMicrophoneMuted(true);
    expect(interaction.getSnapshot().microphone_muted).toBe(true);
    micNode().port.emit(micChunk(Int16Array.from([300, 400]).buffer));
    expect(Array.from(new Int16Array(server.binary()[1]!.slice().buffer))).toEqual([0, 0]);

    expect(taps.map((t) => Array.from(t.pcm))).toEqual([
      [100, -200],
      [0, 0],
    ]);
    expect(taps[0]!.info).toMatchObject({ sample_rate: 16000, muted: false, sent: true });
    expect(taps[1]!.info).toMatchObject({ muted: true, sent: true });
    // wall_at is the same moment on the Date.now() clock.
    const offset = Date.now() - performance.now();
    expect(taps[0]!.info.wall_at - taps[0]!.info.at).toBeCloseTo(offset, -1);
  });

  it('plays Omnio through the player, with the played_audio tap and speaker mute', async () => {
    const { interaction } = create({ speaker_muted: true });
    const played: any[] = [];
    interaction.on('played_audio', (samples, info) => played.push({ samples, info }));
    await startLive(interaction);

    const [player] = nodes('soniox-agent-player');
    const gain = (player as any).connections[0];
    expect(gain.gain.value).toBe(0);
    interaction.setSpeakerMuted(false);
    expect(gain.gain.value).toBe(1);
    expect(interaction.getSnapshot().speaker_muted).toBe(false);

    player!.port.emit(playedChunk(new Float32Array(6000)));
    expect(played).toHaveLength(1);
    expect(played[0].info).toMatchObject({ sample_rate: 24000 });
    expect(played[0].info.latency_s).toBeCloseTo(0.06);
    expect(played[0].info.wall_at - played[0].info.at).toBeCloseTo(Date.now() - performance.now(), -1);
  });

  it('streams silence without asking in a text-only conversation, then enables the microphone', async () => {
    const { interaction } = create({ microphone: false });
    const microphones: any[] = [];
    interaction.on('microphone_stream', (update) => microphones.push(update));
    await startLive(interaction);

    expect(getUserMedia).not.toHaveBeenCalled();
    expect(interaction.getSnapshot().microphone_status).toBe('off');
    const mic = micNode();
    const silence = (interaction as any).rig.mic.input;
    expect(silence).toBeInstanceOf(MockConstantSourceNode);

    await expect(interaction.openMicrophone()).resolves.toBe(true);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    // The same worklet node, now fed by the microphone.
    expect(micNode()).toBe(mic);
    const input = (interaction as any).rig.mic.input;
    expect(input).toBeInstanceOf(MockMediaStreamSourceNode);
    expect(input.connections).toEqual([mic]);
    expect(silence.stopped).toBe(true);
    expect(interaction.getSnapshot().microphone_status).toBe('on');
    expect(microphones).toHaveLength(1);
    expect(microphones[0].settings).toEqual({ sampleRate: 48000, echoCancellation: true });
    expect(microphones[0].constraints).toEqual({
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
    await expect(interaction.openMicrophone()).resolves.toBe(true);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });

  it('reports the constraints a microphone function asked for in the microphone event', async () => {
    const { interaction } = create({ microphone: async () => ({ echoCancellation: true }) });
    const microphones: any[] = [];
    interaction.on('microphone_stream', (update) => microphones.push(update));
    await startLive(interaction);
    expect(microphones).toHaveLength(1);
    expect(microphones[0].constraints).toEqual({
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: false,
      autoGainControl: false,
    });
    expect(getUserMedia).toHaveBeenCalledWith({ audio: microphones[0].constraints });
  });

  it("goes on by text with microphone_fallback: 'text'", async () => {
    getUserMedia.mockRejectedValueOnce(denied());
    const { interaction, get_grant } = create({ microphone_fallback: 'text' });
    await startLive(interaction);

    expect(get_grant).toHaveBeenCalled();
    const snapshot = interaction.getSnapshot();
    expect(snapshot.status).toBe('live');
    expect(snapshot.microphone_status).toBe('blocked');
    expect(snapshot.microphone_error).toBeInstanceOf(AudioPermissionError);
    expect((interaction as any).rig.mic.input).toBeInstanceOf(MockConstantSourceNode);
  });

  describe('microphone permission granted again', () => {
    type Listener = () => void;
    let permission: {
      state: PermissionState;
      listeners: Set<Listener>;
      addEventListener: jest.Mock;
      removeEventListener: jest.Mock;
    };
    let saved: PropertyDescriptor | undefined;

    beforeEach(() => {
      const listeners = new Set<Listener>();
      permission = {
        state: 'granted',
        listeners,
        addEventListener: jest.fn((_type: string, fn: Listener) => listeners.add(fn)),
        removeEventListener: jest.fn((_type: string, fn: Listener) => listeners.delete(fn)),
      };
      saved = Object.getOwnPropertyDescriptor(navigator, 'permissions');
      Object.defineProperty(navigator, 'permissions', {
        value: { query: jest.fn(async () => permission) },
        configurable: true,
      });
    });

    afterEach(() => {
      if (saved) Object.defineProperty(navigator, 'permissions', saved);
      else delete (navigator as { permissions?: unknown }).permissions;
    });

    async function change(state: PermissionState) {
      permission.state = state;
      for (const fn of permission.listeners) fn();
      await jest.advanceTimersByTimeAsync(0);
    }

    it('opens a blocked microphone when the user grants the permission', async () => {
      getUserMedia.mockRejectedValueOnce(denied());
      const { interaction } = create({ microphone_fallback: 'text' });
      const streams: unknown[] = [];
      interaction.on('microphone_stream', (update) => streams.push(update.stream));
      await startLive(interaction);
      expect(interaction.getSnapshot().microphone_status).toBe('blocked');

      await change('denied');
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      await change('granted');
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(interaction.getSnapshot()).toMatchObject({ microphone_status: 'on', microphone_error: null });
      expect((interaction as any).rig.mic.input).toBeInstanceOf(MockMediaStreamSourceNode);
      expect(streams).toHaveLength(1);
    });

    it('opens the microphone again when the browser ended its track, once the permission is granted', async () => {
      const { interaction } = create();
      await startLive(interaction);
      const old = (interaction as any).rig.mic.stream.getAudioTracks()[0];
      old.readyState = 'ended';
      const next = createMockTrack();
      getUserMedia.mockResolvedValueOnce(createMockStream(next));

      await change('granted');
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect((interaction as any).rig.mic.stream.getAudioTracks()[0]).toBe(next);
      expect(old.stop).toHaveBeenCalled();
      expect(interaction.getSnapshot().microphone_status).toBe('on');
    });

    it('leaves a working microphone alone', async () => {
      const { interaction } = create();
      await startLive(interaction);
      await change('granted');
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    });

    it('does not open a microphone in a conversation that never asked for one', async () => {
      const { interaction } = create({ microphone: false });
      await startLive(interaction);
      await change('granted');
      expect(getUserMedia).not.toHaveBeenCalled();
      expect(interaction.getSnapshot().microphone_status).toBe('off');
    });

    it('stops watching when the conversation releases its audio', async () => {
      const { interaction } = create();
      await startLive(interaction);
      expect(permission.listeners.size).toBe(1);
      interaction.dispose();
      expect(permission.listeners.size).toBe(0);
    });
  });

  it("fails start with the audio error with microphone_fallback: 'fail'", async () => {
    getUserMedia.mockRejectedValueOnce(denied());
    const { interaction, get_grant } = create();
    const errors: Error[] = [];
    interaction.on('error', (error) => errors.push(error));

    await expect(interaction.start()).rejects.toBeInstanceOf(AudioPermissionError);
    expect(get_grant).not.toHaveBeenCalled();
    expect(MockWebSocket.instances).toHaveLength(0);
    expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'error', reason: null } });
    expect(interaction.getSnapshot().error).toBeInstanceOf(AudioPermissionError);
    expect(errors).toEqual([interaction.getSnapshot().error]);
    // The audio is released.
    expect(context().close).toHaveBeenCalled();
  });

  it('ends the conversation with the error when the AudioContext cannot be created', async () => {
    const g = globalThis as { AudioContext: unknown };
    const saved = g.AudioContext;
    g.AudioContext = class {
      constructor() {
        throw new Error('No audio here');
      }
    };
    try {
      const { interaction, get_grant } = create();
      const ended = jest.fn();
      interaction.on('ended', ended);
      await expect(interaction.start()).rejects.toThrow('No audio here');
      expect(get_grant).not.toHaveBeenCalled();
      expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'error', reason: null } });
      expect(interaction.getSnapshot().error?.message).toBe('No audio here');
      expect(ended).toHaveBeenCalledWith({ cause: 'error', reason: null, message: 'No audio here' });
    } finally {
      g.AudioContext = saved;
    }
  });

  it('does not ask a microphone the permission resolver reports denied for good', async () => {
    const check = jest.fn(async () => ({ status: 'denied' as const, can_request: false }));
    const permissions: PermissionResolver = { check, request: jest.fn() };
    const client = new SonioxClient({ config: { api_key: 'k' }, permissions });
    const interaction = client.realtime.conversation({
      get_grant: async () => GRANT,
      microphone_fallback: 'text',
    });
    expect(interaction).toBeInstanceOf(BrowserConversation);
    await startLive(interaction);

    expect(check).toHaveBeenCalledWith('microphone');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(interaction.getSnapshot().microphone_status).toBe('blocked');
  });

  it('resolves microphone constraints at start, over the defaults', async () => {
    const constraints = jest.fn(async () => ({ deviceId: 'usb', noiseSuppression: true }));
    const { interaction } = create({ microphone: constraints });
    await startLive(interaction);
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: true,
        autoGainControl: false,
        deviceId: 'usb',
      },
    });
  });

  it('closes the microphone at stop(), and releases the audio at the end', async () => {
    const { interaction } = create();
    const server = await startLive(interaction);
    const ctx = context();
    const mic = micNode();
    const [player] = nodes('soniox-agent-player');

    const stopping = interaction.stop();
    // The microphone closes at once, before the server ends the interaction.
    expect(track.stop).toHaveBeenCalled();
    expect(mic.disconnect).toHaveBeenCalled();
    expect(interaction.getSnapshot().microphone_status).toBe('off');
    expect(ctx.close).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(0);
    expect(server.types()).toContain('stop');
    server.send({ type: 'interaction_ended', reason: 'client_stop', message: null });
    await expect(stopping).resolves.toEqual({ cause: 'server', reason: 'client_stop', message: null });

    expect(ctx.close).toHaveBeenCalled();
    expect(player!.disconnect).toHaveBeenCalled();
    expect(interaction.getSnapshot()).toMatchObject({
      status: 'ended',
      audio_running: false,
      microphone_status: 'off',
    });
  });

  it('waits for a gesture when the browser holds the context back, and removes the listeners at the end', async () => {
    class HeldContext extends MockAudioContext {
      override resumeBehavior = 'hang' as const;
    }
    (globalThis as any).AudioContext = HeldContext;
    const removed = jest.spyOn(globalThis, 'removeEventListener');
    const { interaction } = create({ microphone: false });

    const started = interaction.start();
    const server = await FakeServer.latest();
    server.ready();
    // A second for the worklets, then RESUME_TIMEOUT_MS for the context.
    await jest.advanceTimersByTimeAsync(2500);
    await started;
    const ctx = context();
    expect(interaction.getSnapshot()).toMatchObject({ status: 'live', audio_running: false });

    ctx.resumeBehavior = 'run';
    globalThis.dispatchEvent(new Event('pointerdown'));
    await jest.advanceTimersByTimeAsync(0);
    expect(ctx.state).toBe('running');

    interaction.dispose();
    expect(removed).toHaveBeenCalledWith('pointerdown', expect.any(Function), true);
    expect(ctx.close).toHaveBeenCalled();
    expect(interaction.getSnapshot().status).toBe('ended');
  });

  describe('worklet loads while the browser holds the context back', () => {
    // WebKitGTK freezes the page when the context starts while a module loads, so modules load once the context
    // runs, or after a second.
    class HeldContext extends MockAudioContext {
      override resumeBehavior = 'hang' as const;
    }

    beforeEach(() => {
      (globalThis as any).AudioContext = HeldContext;
    });

    it('loads as soon as the context runs', async () => {
      let run!: () => void;
      class SlowContext extends MockAudioContext {
        override resume = jest.fn(
          () =>
            new Promise<void>((resolve) => {
              run = () => {
                this.state = 'running';
                resolve();
              };
            })
        );
      }
      (globalThis as any).AudioContext = SlowContext;
      const { interaction } = create({ microphone: false });
      void interaction.start().catch(() => {});
      await jest.advanceTimersByTimeAsync(100);
      const ctx = context();
      expect(ctx.audioWorklet.addModule).not.toHaveBeenCalled();
      run();
      await jest.advanceTimersByTimeAsync(0);
      expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(2);
      interaction.dispose();
    });

    it('waits, an interaction_ready that comes at once included, until a second has passed', async () => {
      const { interaction } = create({ microphone: false });
      const started = interaction.start();
      const server = await FakeServer.latest();
      server.ready();
      await jest.advanceTimersByTimeAsync(999);
      const ctx = context();
      expect(ctx.audioWorklet.addModule).not.toHaveBeenCalled();
      expect(MockAudioWorkletNode.instances).toHaveLength(0);
      await jest.advanceTimersByTimeAsync(1);
      expect(ctx.audioWorklet.addModule).toHaveBeenCalledTimes(2);
      // start() still waits for the context to run, as long as RESUME_TIMEOUT_MS.
      await jest.advanceTimersByTimeAsync(1500);
      await started;
      expect(nodes('soniox-agent-player')).toHaveLength(1);
      interaction.dispose();
    });

    it('holds the microphone of record_before_ready too', async () => {
      const { interaction } = create({ record_before_ready: { input_sample_rate: 16000 } });
      void interaction.start().catch(() => {});
      await jest.advanceTimersByTimeAsync(999);
      const ctx = context();
      expect(getUserMedia).toHaveBeenCalled();
      expect(ctx.audioWorklet.addModule).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(micNode().context).toBe(ctx);
      interaction.dispose();
    });

    it('loads nothing into a context that it closed before the second passed', async () => {
      const { interaction } = create({ microphone: false });
      void interaction.start().catch(() => {});
      await jest.advanceTimersByTimeAsync(500);
      const ctx = context();
      interaction.dispose();
      expect(ctx.close).toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1000);
      expect(ctx.audioWorklet.addModule).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  it('uses a given AudioContext without closing it', async () => {
    const ctx = new MockAudioContext();
    const { interaction } = create({ microphone: false, audio_context: ctx.asAudioContext() });
    await startLive(interaction);
    expect(MockAudioContext.instances).toEqual([ctx]);
    expect(micNode().context).toBe(ctx);
    interaction.dispose();
    expect(ctx.close).not.toHaveBeenCalled();
  });

  it('releases a microphone opened after a stop during start', async () => {
    let grant!: () => void;
    const { interaction } = create({
      get_grant: () =>
        new Promise((resolve) => {
          grant = () => resolve(GRANT);
        }),
    });
    const started = interaction.start();
    await jest.advanceTimersByTimeAsync(0);
    expect(getUserMedia).toHaveBeenCalled();

    await interaction.stop();
    expect(track.stop).toHaveBeenCalled();
    grant();
    await expect(started).rejects.toBeInstanceOf(StateError);
    expect(MockWebSocket.instances).toHaveLength(0);
    expect(context().close).toHaveBeenCalled();
  });

  it('aborts the signal of get_grant at stop(), and rejects start() without waiting for the grant', async () => {
    let signal!: AbortSignal;
    const { interaction } = create({
      microphone: false,
      get_grant: (context) => {
        signal = context.signal;
        return new Promise(() => {});
      },
    });
    const started = interaction.start();
    await jest.advanceTimersByTimeAsync(0);
    expect(signal.aborted).toBe(false);

    await interaction.stop();
    expect(signal.aborted).toBe(true);
    await expect(started).rejects.toBeInstanceOf(StateError);
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it('aborts the signal of a pending get_grant at a new start, and connects with the new grant', async () => {
    const signals: AbortSignal[] = [];
    const { interaction } = create({
      microphone: false,
      get_grant: (context) => {
        signals.push(context.signal);
        return signals.length === 1 ? new Promise(() => {}) : Promise.resolve(GRANT);
      },
    });
    const first = interaction.start();
    first.catch(() => undefined);
    await jest.advanceTimersByTimeAsync(0);
    interaction.dispose();
    expect(signals[0]!.aborted).toBe(true);

    const second = interaction.start();
    const server = await FakeServer.latest();
    server.ready();
    await jest.advanceTimersByTimeAsync(0);
    await second;
    expect(signals[1]!.aborted).toBe(false);
    expect(interaction.getSnapshot().status).toBe('live');
    await expect(first).rejects.toBeInstanceOf(StateError);
  });

  it('keeps the signal of a grant that arrived unaborted after the conversation ends', async () => {
    let signal!: AbortSignal;
    const { interaction } = create({
      microphone: false,
      get_grant: async (context) => {
        signal = context.signal;
        return GRANT;
      },
    });
    const server = await startLive(interaction);
    server.send({ type: 'interaction_ended', reason: 'max_duration', message: null });
    await jest.advanceTimersByTimeAsync(0);
    expect(interaction.getSnapshot().status).toBe('ended');
    expect(signal.aborted).toBe(false);
  });

  it('resumes a live conversation on the same microphone and context', async () => {
    const { interaction, get_grant } = create();
    interaction.setAppState('page', 'prices');
    interaction.setAppState('dialog', 'open');
    interaction.setAppState('dialog', null);
    const first = await startLive(interaction);
    expect(get_grant).toHaveBeenCalledWith({
      initial_state: { page: 'prices' },
      resume_interaction_id: null,
      ui_tools: [],
      signal: expect.any(AbortSignal),
    });
    const mic = micNode();

    const resuming = interaction.resume();
    await jest.advanceTimersByTimeAsync(300);
    expect(first.types()).toContain('stop');
    first.send({ type: 'interaction_ended', reason: 'client_stop', message: null });
    const second = await FakeServer.latest();
    expect(second).not.toBe(first);
    expect(get_grant).toHaveBeenLastCalledWith({
      initial_state: { page: 'prices', dialog: null },
      resume_interaction_id: 'int-1',
      ui_tools: [],
      signal: expect.any(AbortSignal),
    });

    // Held while resuming.
    mic.port.emit(micChunk(Int16Array.from([1, 2]).buffer));
    second.ready({ interaction_id: 'int-2' });
    await jest.advanceTimersByTimeAsync(0);
    await resuming;

    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(MockAudioContext.instances).toHaveLength(1);
    expect(micNode()).toBe(mic);
    expect(track.stop).not.toHaveBeenCalled();
    expect(second.binary()).toHaveLength(1);
    // A fresh player node: output indexes start anew on each connection.
    expect(nodes('soniox-agent-player')).toHaveLength(2);
    expect(interaction.getSnapshot()).toMatchObject({ status: 'live', interaction_id: 'int-2', connection: 2 });
  });

  it('resumes a live conversation with the grant of get_grant, keeping the microphone and the grant', async () => {
    const { interaction, get_grant } = create();
    const first = await startLive(interaction);
    expect(interaction.grant).toBe(GRANT);
    expect(interaction.getSnapshot().grant).toBe(GRANT);
    const mic = micNode();
    const ctx = context();

    const resumed = { ...GRANT, interaction_id: 'int-2', ws_url: 'wss://interactions.test/ws/int-2', details: 'x' };
    get_grant.mockImplementationOnce(async () => resumed);
    const resuming = interaction.resume();
    await jest.advanceTimersByTimeAsync(300);
    first.send({ type: 'interaction_ended', reason: 'client_stop', message: null });
    const second = await FakeServer.latest();
    expect(second.ws.url).toBe(resumed.ws_url);
    expect(get_grant).toHaveBeenLastCalledWith({
      initial_state: {},
      resume_interaction_id: 'int-1',
      ui_tools: [],
      signal: expect.any(AbortSignal),
    });
    // The grant as returned, unknown fields included.
    expect(interaction.getSnapshot().grant).toBe(resumed);

    second.ready({ interaction_id: 'int-2' });
    await jest.advanceTimersByTimeAsync(0);
    await resuming;
    expect(micNode()).toBe(mic);
    expect(ctx.resume).toHaveBeenCalled();
    expect(interaction.getSnapshot()).toMatchObject({ status: 'live', interaction_id: 'int-2', connection: 2 });
  });

  it('clears the grant at a new start', async () => {
    const { interaction } = create({ microphone: false });
    const first = await startLive(interaction);
    first.send({ type: 'interaction_ended', reason: 'client_stop', message: null });
    await jest.advanceTimersByTimeAsync(0);
    expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', grant: GRANT });
    void interaction.start().catch(() => {});
    expect(interaction.getSnapshot().grant).toBeNull();
    interaction.dispose();
  });

  it('rejects a resume to an interaction with other sample rates', async () => {
    const { interaction } = create();
    const first = await startLive(interaction);

    const resuming = interaction.resume();
    await jest.advanceTimersByTimeAsync(300);
    first.send({ type: 'interaction_ended', reason: 'client_stop', message: null });
    const second = await FakeServer.latest();
    const rejected = expect(resuming).rejects.toThrow(/other sample rates/);
    second.ready({ interaction_id: 'int-2', input_sample_rate: 8000 });
    await jest.advanceTimersByTimeAsync(0);
    await rejected;
    expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'error', reason: null } });
    expect(track.stop).toHaveBeenCalled();
    expect(context().close).toHaveBeenCalled();
  });

  it('resumes a chosen interaction from the idle state, opening the audio as start() does', async () => {
    const { interaction, get_grant } = create();
    const resuming = interaction.resume({ interaction_id: 'int-0' });
    // Synchronously, inside the click.
    expect(MockAudioContext.instances).toHaveLength(1);
    expect(interaction.getSnapshot().status).toBe('resuming');
    const server = await FakeServer.latest();
    expect(get_grant).toHaveBeenCalledWith({
      initial_state: {},
      resume_interaction_id: 'int-0',
      ui_tools: [],
      signal: expect.any(AbortSignal),
    });
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    server.ready({ interaction_id: 'int-2' });
    await jest.advanceTimersByTimeAsync(0);
    await resuming;
    expect(interaction.getSnapshot()).toMatchObject({
      status: 'live',
      interaction_id: 'int-2',
      microphone_status: 'on',
    });
  });

  it('resumes from the idle state with the microphone of the options', async () => {
    const { interaction } = create();
    const resuming = interaction.resume({ interaction_id: 'int-0', microphone: false });
    const server = await FakeServer.latest();
    server.ready({ interaction_id: 'int-2' });
    await jest.advanceTimersByTimeAsync(0);
    await resuming;
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(interaction.getSnapshot().microphone_status).toBe('off');
  });

  it('refuses a resume from the idle state without interaction_id, and an empty interaction_id', async () => {
    const { interaction, get_grant } = create();
    await expect(interaction.resume()).rejects.toThrow(/idle, and no interaction_id/);
    await expect(interaction.resume({ interaction_id: '' })).rejects.toThrow(TypeError);
    expect(MockAudioContext.instances).toHaveLength(0);
    expect(get_grant).not.toHaveBeenCalled();
    expect(interaction.getSnapshot().status).toBe('idle');
  });

  it('resumes a chosen interaction from a live conversation', async () => {
    const { interaction, get_grant } = create();
    const first = await startLive(interaction);
    const resuming = interaction.resume({ interaction_id: 'int-0' });
    await jest.advanceTimersByTimeAsync(300);
    first.send({ type: 'interaction_ended', reason: 'client_stop', message: null });
    const second = await FakeServer.latest();
    expect(get_grant).toHaveBeenLastCalledWith({
      initial_state: {},
      resume_interaction_id: 'int-0',
      ui_tools: [],
      signal: expect.any(AbortSignal),
    });
    second.ready({ interaction_id: 'int-2' });
    await jest.advanceTimersByTimeAsync(0);
    await resuming;
    expect(interaction.getSnapshot()).toMatchObject({ status: 'live', interaction_id: 'int-2', connection: 2 });
  });

  describe('resume_on_connection_lost', () => {
    it('resumes by itself after a dropped connection, on the same audio, after delay_ms', async () => {
      const { interaction, get_grant } = create({ resume_on_connection_lost: { delay_ms: 500 } });
      const ended = jest.fn();
      interaction.on('ended', ended);
      const first = await startLive(interaction);
      const mic = micNode();

      first.ws.close(1006);
      await jest.advanceTimersByTimeAsync(0);
      expect(ended).toHaveBeenCalledWith(expect.objectContaining({ cause: 'connection_lost' }));
      expect(interaction.getSnapshot().status).toBe('resuming');
      expect(context().close).not.toHaveBeenCalled();
      expect(get_grant).toHaveBeenCalledTimes(1);
      // Held while waiting.
      mic.port.emit(micChunk(Int16Array.from([1, 2]).buffer));

      await jest.advanceTimersByTimeAsync(500);
      expect(get_grant).toHaveBeenLastCalledWith({
        initial_state: {},
        resume_interaction_id: 'int-1',
        ui_tools: [],
        signal: expect.any(AbortSignal),
      });
      const second = await FakeServer.latest();
      second.ready({ interaction_id: 'int-2' });
      await jest.advanceTimersByTimeAsync(0);

      expect(interaction.getSnapshot()).toMatchObject({ status: 'live', interaction_id: 'int-2', connection: 2 });
      expect(micNode()).toBe(mic);
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(second.binary()).toHaveLength(1);
    });

    it('tries up to attempts times, then ends with the error and releases the audio', async () => {
      const { interaction, get_grant } = create({ resume_on_connection_lost: { attempts: 2, delay_ms: 100 } });
      const first = await startLive(interaction);
      get_grant.mockImplementation(async () => {
        throw new Error('backend down');
      });
      const errors = jest.fn();
      interaction.on('error', errors);

      first.ws.close(1006);
      await jest.advanceTimersByTimeAsync(100);
      expect(get_grant).toHaveBeenCalledTimes(2);
      expect(interaction.getSnapshot().status).toBe('resuming');
      // The wait doubles before each later attempt.
      await jest.advanceTimersByTimeAsync(199);
      expect(get_grant).toHaveBeenCalledTimes(2);
      await jest.advanceTimersByTimeAsync(1);
      expect(get_grant).toHaveBeenCalledTimes(3);
      await jest.advanceTimersByTimeAsync(1000);

      expect(get_grant).toHaveBeenCalledTimes(3);
      expect(errors).toHaveBeenCalledTimes(2);
      expect(interaction.getSnapshot()).toMatchObject({
        status: 'ended',
        end: { cause: 'error', message: 'backend down' },
      });
      expect(context().close).toHaveBeenCalled();
    });

    it('resets the attempts after a connection becomes ready', async () => {
      const { interaction, get_grant } = create({
        microphone: false,
        resume_on_connection_lost: { attempts: 1, delay_ms: 0 },
      });
      const first = await startLive(interaction);
      first.ws.close(1006);
      await jest.advanceTimersByTimeAsync(0);
      const second = await FakeServer.latest();
      second.ready({ interaction_id: 'int-2' });
      await jest.advanceTimersByTimeAsync(0);
      second.ws.close(1006);
      await jest.advanceTimersByTimeAsync(0);
      const third = await FakeServer.latest();
      third.ready({ interaction_id: 'int-3' });
      await jest.advanceTimersByTimeAsync(0);
      expect(get_grant).toHaveBeenCalledTimes(3);
      expect(interaction.getSnapshot()).toMatchObject({ status: 'live', interaction_id: 'int-3' });
    });

    it('stops trying when the application calls stop()', async () => {
      const { interaction, get_grant } = create({ resume_on_connection_lost: { delay_ms: 500 } });
      const first = await startLive(interaction);
      first.ws.close(1006);
      await jest.advanceTimersByTimeAsync(0);
      expect(interaction.getSnapshot().status).toBe('resuming');

      await expect(interaction.stop()).resolves.toMatchObject({ cause: 'closed' });
      await jest.advanceTimersByTimeAsync(1000);
      expect(get_grant).toHaveBeenCalledTimes(1);
      expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'closed' } });
      expect(context().close).toHaveBeenCalled();
    });

    it('does not resume after the server ends the interaction', async () => {
      const { interaction, get_grant } = create({ resume_on_connection_lost: { delay_ms: 0 } });
      const first = await startLive(interaction);
      first.send({ type: 'interaction_ended', reason: 'max_duration', message: null });
      await jest.advanceTimersByTimeAsync(100);
      expect(get_grant).toHaveBeenCalledTimes(1);
      expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'server' } });
      expect(context().close).toHaveBeenCalled();
    });

    it('does not resume when the connection drops while the conversation stops', async () => {
      const { interaction, get_grant } = create({ resume_on_connection_lost: { delay_ms: 0 } });
      const first = await startLive(interaction);
      const stopped = interaction.stop();
      await jest.advanceTimersByTimeAsync(1000);
      first.ws.close(1006);
      await expect(stopped).resolves.toMatchObject({ cause: 'connection_lost' });
      await jest.advanceTimersByTimeAsync(1000);
      expect(get_grant).toHaveBeenCalledTimes(1);
      expect(interaction.getSnapshot().status).toBe('ended');
      expect(context().close).toHaveBeenCalled();
    });

    it('gives up an attempt whose get_grant hangs, and aborts its signal', async () => {
      const { interaction, get_grant } = create({ resume_on_connection_lost: { attempts: 1, delay_ms: 0 } });
      const first = await startLive(interaction);
      let signal: AbortSignal | undefined;
      get_grant.mockImplementation((context) => {
        signal = (context as { signal: AbortSignal }).signal;
        return new Promise(() => {});
      });
      first.ws.close(1006);
      await jest.advanceTimersByTimeAsync(0);
      await jest.advanceTimersByTimeAsync(19_999);
      expect(interaction.getSnapshot().status).toBe('resuming');
      expect(signal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(signal?.aborted).toBe(true);
      expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'error' } });
    });

    describe('the network of the browser', () => {
      let onLine: jest.SpyInstance;
      const offline = () => {
        onLine.mockReturnValue(false);
        window.dispatchEvent(new Event('offline'));
      };
      const online = () => {
        onLine.mockReturnValue(true);
        window.dispatchEvent(new Event('online'));
      };
      const ping = (server: FakeServer) => server.send({ type: 'user_hearing', final: '', nonfinal: 'hi' });

      beforeEach(() => {
        onLine = jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
      });
      afterEach(() => onLine.mockRestore());

      it('does not end or resume a conversation on its own', async () => {
        const { interaction, get_grant } = create({ resume_on_connection_lost: {} });
        const first = await startLive(interaction);
        offline();
        await jest.advanceTimersByTimeAsync(10_000);
        online();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(interaction.getSnapshot()).toMatchObject({ status: 'live', connection_health: 'interrupted' });
        expect(first.ws.readyState).toBe(MockWebSocket.OPEN);
        expect(get_grant).toHaveBeenCalledTimes(1);
      });

      it('interrupts the connection until the server sends a message', async () => {
        const { interaction } = create();
        const health = jest.fn();
        interaction.on('connection_health_change', health);
        const first = await startLive(interaction);
        expect(health.mock.calls).toEqual([[{ old_health: null, new_health: 'ok' }]]);
        offline();
        expect(interaction.getSnapshot().connection_health).toBe('interrupted');
        online();
        await jest.advanceTimersByTimeAsync(1000);
        ping(first);
        expect(interaction.getSnapshot().connection_health).toBe('ok');
        await jest.advanceTimersByTimeAsync(60_000);
        expect(interaction.getSnapshot().status).toBe('live');
        interaction.dispose();
        expect(health.mock.calls.map(([update]) => update.new_health)).toEqual(['ok', 'interrupted', 'ok', null]);
      });

      it('waits for the browser to come back online before it resumes', async () => {
        const { interaction, get_grant } = create({ resume_on_connection_lost: {} });
        const first = await startLive(interaction);
        offline();
        first.ws.close(1006);
        await jest.advanceTimersByTimeAsync(25_000);
        expect(interaction.getSnapshot().status).toBe('resuming');
        expect(get_grant).toHaveBeenCalledTimes(1);
        online();
        await jest.advanceTimersByTimeAsync(1000);
        expect(get_grant).toHaveBeenCalledTimes(2);
      });

      it('ends after a minute offline, without more attempts', async () => {
        const { interaction, get_grant } = create({ resume_on_connection_lost: {} });
        const first = await startLive(interaction);
        offline();
        first.ws.close(1006);
        // In steps: a timer that starts during one long advance counts from its end.
        for (let i = 0; i < 70; i++) await jest.advanceTimersByTimeAsync(1000);
        expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'error' } });
        await jest.advanceTimersByTimeAsync(70_000);
        expect(get_grant).toHaveBeenCalledTimes(1);
        expect(context().close).toHaveBeenCalled();
      });

      it('interrupts a connection that takes no data, until it takes some', async () => {
        const { interaction } = create({ resume_on_connection_lost: {} });
        const first = await startLive(interaction);
        const mic = micNode();
        const ws = first.ws as MockWebSocket & { bufferedAmount?: number };
        const speak = () => mic.port.emit(micChunk(new Int16Array(100).buffer));
        // A slow network: each second the connection takes half of what it is given.
        ws.bufferedAmount = 0;
        for (let i = 0; i < 20; i++) {
          speak();
          ws.bufferedAmount += 100;
          await jest.advanceTimersByTimeAsync(1000);
        }
        expect(interaction.getSnapshot().connection_health).toBe('ok');
        // A stalled one: it takes nothing.
        for (let i = 0; i < 20; i++) {
          expect(interaction.getSnapshot()).toMatchObject({
            status: 'live',
            connection_health: i < 2 ? 'ok' : 'interrupted',
          });
          speak();
          ws.bufferedAmount += 200;
          await jest.advanceTimersByTimeAsync(1000);
        }
        ws.bufferedAmount = 0;
        await jest.advanceTimersByTimeAsync(1000);
        expect(interaction.getSnapshot()).toMatchObject({ status: 'live', connection_health: 'ok' });
      });

      it('is not watched after the end', async () => {
        const { interaction } = create();
        await startLive(interaction);
        interaction.dispose();
        expect(jest.getTimerCount()).toBe(0);
      });
    });

    it('rejects invalid options', () => {
      expect(() => create({ resume_on_connection_lost: { attempts: 0 } })).toThrow(/attempts/);
      expect(() => create({ resume_on_connection_lost: { delay_ms: -1 } })).toThrow(/delay_ms/);
    });
  });

  it('closes after stop timeout_ms without interaction_ended, and releases the audio', async () => {
    const { interaction } = create();
    const server = await startLive(interaction);
    const stopped = interaction.stop({ timeout_ms: 1000 });
    expect(track.stop).toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1000);
    await expect(stopped).resolves.toMatchObject({ cause: 'closed' });
    expect(server.ws.readyState).toBe(3);
    expect(context().close).toHaveBeenCalled();
  });

  describe('stop_on_page_hide', () => {
    function hidePage() {
      window.dispatchEvent(new Event('pagehide'));
    }

    it('sends stop and closes the connection with 1000 when the page goes away', async () => {
      const { interaction } = create();
      const server = await startLive(interaction);
      const ended = jest.fn();
      interaction.on('ended', ended);

      hidePage();

      // All synchronous: the browser runs no later task.
      expect(server.types()).toEqual(expect.arrayContaining(['stop']));
      expect(server.types().at(-1)).toBe('stop');
      expect(server.ws.closeCode).toBe(1000);
      expect(interaction.getSnapshot()).toMatchObject({
        status: 'ended',
        end: { cause: 'closed' },
        microphone_status: 'off',
        audio_running: false,
      });
      expect(ended).toHaveBeenCalledTimes(1);
      expect(track.stop).toHaveBeenCalled();
      expect(context().close).toHaveBeenCalled();
    });

    it('sends stop once when the page goes away while the conversation stops', async () => {
      const { interaction } = create();
      const server = await startLive(interaction);
      const stopping = interaction.stop();
      await jest.advanceTimersByTimeAsync(0);
      expect(server.types().filter((t) => t === 'stop')).toHaveLength(1);

      hidePage();

      expect(server.types().filter((t) => t === 'stop')).toHaveLength(1);
      expect(server.ws.closeCode).toBe(1000);
      await expect(stopping).resolves.toMatchObject({ cause: 'closed' });
    });

    it('closes without stop before the connection is ready, and rejects start()', async () => {
      const { interaction } = create();
      const started = interaction.start();
      const server = await FakeServer.latest();

      hidePage();

      await expect(started).rejects.toBeInstanceOf(StateError);
      expect(server.types()).not.toContain('stop');
      expect(server.ws.readyState).toBe(3);
      expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'closed' } });
    });

    it('cancels a pending automatic resume when the page goes away', async () => {
      const { interaction, get_grant } = create({ resume_on_connection_lost: { delay_ms: 1000 } });
      const server = await startLive(interaction);
      server.ws.close('dropped');
      await jest.advanceTimersByTimeAsync(0);
      expect(interaction.getSnapshot().status).toBe('resuming');

      hidePage();
      await jest.advanceTimersByTimeAsync(2000);

      expect(get_grant).toHaveBeenCalledTimes(1);
      expect(interaction.getSnapshot().status).toBe('ended');
      expect(context().close).toHaveBeenCalled();
    });

    it('ignores pagehide with stop_on_page_hide: false', async () => {
      const { interaction } = create({ stop_on_page_hide: false });
      const server = await startLive(interaction);

      hidePage();

      expect(server.types()).not.toContain('stop');
      expect(server.ws.readyState).toBe(1);
      expect(interaction.getSnapshot().status).toBe('live');
      interaction.dispose();
    });

    it('listens only while the conversation holds the audio, and again after a new start', async () => {
      const add = jest.spyOn(window, 'addEventListener');
      const remove = jest.spyOn(window, 'removeEventListener');
      const pageHideCalls = (spy: jest.SpyInstance) => spy.mock.calls.filter(([type]) => type === 'pagehide').length;
      const { interaction } = create();
      expect(pageHideCalls(add)).toBe(0);

      const first = await startLive(interaction);
      expect(pageHideCalls(add)).toBe(1);
      interaction.dispose();
      expect(pageHideCalls(remove)).toBe(1);
      expect(first.ws.readyState).toBe(3);

      const second = await startLive(interaction);
      expect(pageHideCalls(add)).toBe(2);
      hidePage();
      expect(second.types()).toContain('stop');
      expect(second.ws.closeCode).toBe(1000);
      expect(pageHideCalls(remove)).toBe(2);
    });
  });

  it('rebuilds the audio to resume after a dropped connection', async () => {
    const { interaction } = create();
    const first = await startLive(interaction);
    first.ws.close(1006);
    await jest.advanceTimersByTimeAsync(0);
    expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', microphone_status: 'off' });
    expect(context().close).toHaveBeenCalled();

    const resuming = interaction.resume();
    expect(MockAudioContext.instances).toHaveLength(2);
    const second = await FakeServer.latest();
    second.ready({ interaction_id: 'int-2' });
    await jest.advanceTimersByTimeAsync(0);
    await resuming;

    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(interaction.getSnapshot()).toMatchObject({ status: 'live', microphone_status: 'on', connection: 2 });
  });

  it.each([
    ['auto', { input_format: 'auto', input_sample_rate: null, input_num_channels: null }, /takes auto:/],
    ['mulaw', { input_format: 'mulaw', input_sample_rate: 8000 }, /takes mulaw, 1 channel/],
    ['stereo pcm_s16le', { input_num_channels: 2 }, /takes pcm_s16le, 2 channel/],
  ])('fails an interaction that takes %s input audio, before it sends audio', async (_name, ready, message) => {
    const { interaction } = create({ record_before_ready: { input_sample_rate: 16000 } });
    const started = interaction.start();
    const server = await FakeServer.latest();
    micNode().port.emit(micChunk(Int16Array.from([1, 2]).buffer));
    const rejected = expect(started).rejects.toThrow(message);
    server.ready(ready);
    await jest.advanceTimersByTimeAsync(0);
    await rejected;
    expect(server.binary()).toEqual([]);
    expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'error', reason: null } });
    expect(interaction.getSnapshot().error).toBeInstanceOf(AudioUnavailableError);
  });

  describe('record_before_ready', () => {
    it('records while it fetches the grant, and sends the held audio first at ready', async () => {
      let grant!: (value: InteractionClientGrant) => void;
      const { interaction } = create({
        record_before_ready: { input_sample_rate: 16000 },
        get_grant: () => new Promise((resolve) => (grant = resolve)),
      });
      const taps: any[] = [];
      interaction.on('microphone_audio', (_pcm, info) => taps.push(info));
      const started = interaction.start();
      await jest.advanceTimersByTimeAsync(0);

      // The grant is still pending, and the microphone source already records.
      expect(micNode().options).toMatchObject({ processorOptions: expect.objectContaining({ targetRate: 16000 }) });
      micNode().port.emit(micChunk(Int16Array.from([1, 2]).buffer));
      grant(GRANT);
      const server = await FakeServer.latest();
      micNode().port.emit(micChunk(Int16Array.from([3, 4]).buffer));
      expect(server.binary()).toEqual([]);

      server.ready();
      await jest.advanceTimersByTimeAsync(0);
      await started;
      micNode().port.emit(micChunk(Int16Array.from([5, 6]).buffer));

      expect(server.binary().map((b) => Array.from(new Int16Array(b.slice().buffer)))).toEqual([
        [1, 2],
        [3, 4],
        [5, 6],
      ]);
      expect(taps.map((t) => t.sent)).toEqual([true, true, true]);
      expect(nodes('soniox-pcm-mic')).toHaveLength(1);
    });

    it('fails, without sending the held audio, when the interaction takes another sample rate', async () => {
      const { interaction } = create({ record_before_ready: { input_sample_rate: 16000 } });
      const started = interaction.start();
      const server = await FakeServer.latest();
      micNode().port.emit(micChunk(Int16Array.from([1, 2]).buffer));
      const rejected = expect(started).rejects.toThrow(/record_before_ready.input_sample_rate is 16000 Hz/);
      server.ready({ input_sample_rate: 8000 });
      await jest.advanceTimersByTimeAsync(0);
      await rejected;

      expect(server.binary()).toEqual([]);
      expect(interaction.getSnapshot()).toMatchObject({ status: 'ended', end: { cause: 'error' } });
      expect(track.stop).toHaveBeenCalled();
    });

    it('records nothing early in a text-only conversation', async () => {
      const { interaction } = create({ microphone: false, record_before_ready: { input_sample_rate: 16000 } });
      const started = interaction.start();
      await FakeServer.latest();
      expect(nodes('soniox-pcm-mic')).toHaveLength(0);
      void started;
    });

    it('refuses an invalid sample rate', () => {
      expect(() => create({ record_before_ready: { input_sample_rate: 0 } })).toThrow(TypeError);
    });
  });

  it('forwards sendUserText, sendEvent, setAppState and stopAgentOutput to the controller', async () => {
    const { interaction } = create({ microphone: false });
    expect(interaction.controller).toBeInstanceOf(Conversation);
    const server = await startLive(interaction);

    interaction.setAppState('cart', { items: 2 });
    await expect(interaction.sendUserText('  hello ')).resolves.toBe(true);
    await expect(interaction.sendEvent('ui', { pressed: 'pay' })).resolves.toBe(true);
    interaction.stopAgentOutput();
    expect(server.sent().filter((m) => m.type !== 'position')).toEqual([
      { type: 'state', name: 'cart', content: '{"items":2}' },
      { type: 'user_text', text: 'hello' },
      { type: 'event', source: 'ui', content: '{"pressed":"pay"}' },
      { type: 'stop_agent_output' },
    ]);
  });

  it('refuses to start twice', async () => {
    const { interaction } = create({ microphone: false });
    const started = interaction.start();
    await expect(interaction.start()).rejects.toBeInstanceOf(StateError);
    expect(MockAudioContext.instances).toHaveLength(1);
    interaction.dispose();
    await expect(started).rejects.toThrow();
  });
});

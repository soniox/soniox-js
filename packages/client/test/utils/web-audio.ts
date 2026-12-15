/**
 * Hand mocks of the Web Audio and media-capture APIs for client unit tests.
 */

type AnyFn = (...args: any[]) => unknown;

export class MockAudioNode {
  connections: unknown[] = [];
  disconnect = jest.fn(() => {
    this.connections = [];
  });

  connect<T>(node: T): T {
    this.connections.push(node);
    return node;
  }
}

export class MockGainNode extends MockAudioNode {
  gain = { value: 1 };
}

export class MockConstantSourceNode extends MockAudioNode {
  offset = { value: 1 };
  started = false;
  stopped = false;
  start = jest.fn(() => {
    this.started = true;
  });
  stop = jest.fn(() => {
    if (this.stopped) throw new Error('InvalidStateError');
    this.stopped = true;
  });
}

export class MockMediaStreamSourceNode extends MockAudioNode {
  constructor(public mediaStream: MediaStream) {
    super();
  }
}

export class MockMessagePort {
  sent: { message: any; transfer: unknown[] | undefined }[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;

  postMessage(message: unknown, transfer?: unknown[]) {
    this.sent.push({ message, transfer });
  }

  /** Simulate a message from the worklet to the main thread. */
  emit(data: unknown) {
    this.onmessage?.({ data });
  }
}

/**
 * A message of the `soniox-pcm-mic` worklet: the chunk, the context frame of its first sample, and the
 * frame of the block that posted it (by default, the chunk's own frame).
 */
export function micChunk(pcm: ArrayBuffer, frame = 0, block = frame) {
  return { pcm, frame, block };
}

/** A `rec` message of the `soniox-agent-player` worklet, with the frames as in {@link micChunk}. */
export function playedChunk(samples: Float32Array, frame = 0, block = frame) {
  return { type: 'rec' as const, samples, frame, block };
}

export class MockAudioWorkletNode extends MockAudioNode {
  static instances: MockAudioWorkletNode[] = [];
  port = new MockMessagePort();
  onprocessorerror: (() => void) | null = null;

  constructor(
    public context: MockAudioContext,
    public name: string,
    public options: AudioWorkletNodeOptions
  ) {
    super();
    MockAudioWorkletNode.instances.push(this);
  }
}

export class MockAudioContext {
  static instances: MockAudioContext[] = [];
  state: AudioContextState = 'suspended';
  sampleRate = 48000;
  baseLatency = 0.01;
  outputLatencyReads = 0;
  destination = new MockAudioNode();
  modules: string[] = [];
  /** What `resume()` does: start the context, hang forever, or reject. */
  resumeBehavior: 'run' | 'hang' | 'reject' = 'run';

  audioWorklet = {
    addModule: jest.fn(async (url: string) => {
      this.modules.push(url);
    }),
  };

  resume = jest.fn(() => {
    if (this.resumeBehavior === 'hang') return new Promise<void>(() => {});
    if (this.resumeBehavior === 'reject') return Promise.reject(new Error('not allowed'));
    if (this.state !== 'closed') this.state = 'running';
    return Promise.resolve();
  });

  close = jest.fn(async () => {
    this.state = 'closed';
  });

  constructor(public options?: AudioContextOptions) {
    MockAudioContext.instances.push(this);
  }

  /** Reading this freezes Firefox: tests assert it is never read. */
  get outputLatency(): number {
    this.outputLatencyReads++;
    throw new Error('outputLatency must not be read');
  }

  createGain() {
    return new MockGainNode();
  }

  createConstantSource() {
    return new MockConstantSourceNode();
  }

  createMediaStreamSource(stream: MediaStream) {
    return new MockMediaStreamSourceNode(stream);
  }

  asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

/** Install AudioContext, AudioWorkletNode and Blob URL stubs on globalThis. Returns a restore function. */
export function installWebAudio(): () => void {
  const g = globalThis as any;
  /* eslint-disable @typescript-eslint/unbound-method -- saved to be restored as is */
  const saved = {
    AudioContext: g.AudioContext,
    AudioWorkletNode: g.AudioWorkletNode,
    createObjectURL: URL.createObjectURL,
    revokeObjectURL: URL.revokeObjectURL,
  };
  /* eslint-enable @typescript-eslint/unbound-method */
  let next = 0;
  g.AudioContext = MockAudioContext;
  g.AudioWorkletNode = MockAudioWorkletNode;
  URL.createObjectURL = jest.fn(() => `blob:mock/${++next}`);
  URL.revokeObjectURL = jest.fn();
  MockAudioWorkletNode.instances = [];
  MockAudioContext.instances = [];

  return () => {
    g.AudioContext = saved.AudioContext;
    g.AudioWorkletNode = saved.AudioWorkletNode;
    URL.createObjectURL = saved.createObjectURL;
    URL.revokeObjectURL = saved.revokeObjectURL;
  };
}

export type MockTrack = ReturnType<typeof createMockTrack>;

export function createMockTrack(settings: MediaTrackSettings = { sampleRate: 48000, echoCancellation: true }) {
  const listeners = new Map<string, AnyFn[]>();
  return {
    stop: jest.fn(),
    getSettings: () => settings,
    addEventListener: (event: string, handler: AnyFn) => {
      listeners.set(event, [...(listeners.get(event) ?? []), handler]);
    },
    removeEventListener: (event: string, handler: AnyFn) => {
      listeners.set(
        event,
        (listeners.get(event) ?? []).filter((h) => h !== handler)
      );
    },
    fire: (event: string) => {
      for (const h of listeners.get(event) ?? []) h();
    },
  };
}

export function createMockStream(track: MockTrack = createMockTrack()): MediaStream {
  return {
    getTracks: () => [track],
    getAudioTracks: () => [track],
  } as unknown as MediaStream;
}

/** Replace `navigator.mediaDevices` with one whose `getUserMedia` is the given mock. */
export function mockGetUserMedia(getUserMedia: jest.Mock): jest.Mock {
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getUserMedia },
    writable: true,
    configurable: true,
  });
  return getUserMedia;
}

/** Let pending promise callbacks run. */
export async function flushPromises(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

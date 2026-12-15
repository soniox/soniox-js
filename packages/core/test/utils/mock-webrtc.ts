/**
 * A mock RTCPeerConnection and fetch for the WebRTC transport of InteractionSession.
 * The tests drive the data channel and the connection state; the SDP is opaque text.
 */

type Listener = (event: any) => void;

class Events {
  private readonly listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: object = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type, ...event });
  }
}

export class MockDataChannel extends Events {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting';
  readonly sent: string[] = [];

  constructor(readonly label: string) {
    super();
  }

  send(data: string): void {
    if (this.readyState !== 'open') throw new Error('The data channel is not open');
    this.sent.push(data);
  }

  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.dispatch('close');
  }

  /** The server opens the channel. */
  open(): void {
    this.readyState = 'open';
    this.dispatch('open');
  }

  /** The server sends a JSON message. */
  receive(message: object): void {
    this.dispatch('message', { data: JSON.stringify(message) });
  }

  json(): { type: string; [key: string]: unknown }[] {
    return this.sent.map((d) => JSON.parse(d));
  }
}

export class MockSender {
  constructor(public track: unknown) {}
  replaceTrack(track: unknown): Promise<void> {
    this.track = track;
    return Promise.resolve();
  }
}

export class MockPeerConnection extends Events {
  static instances: MockPeerConnection[] = [];

  connectionState: RTCPeerConnectionState = 'new';
  iceGatheringState: RTCIceGatheringState = 'new';
  /** The time that ICE gathering takes after an offer. */
  gatheringMs = 0;
  signalingState: RTCSignalingState = 'stable';
  localDescription: { type: string; sdp: string } | null = null;
  remoteDescription: { type: string; sdp: string } | null = null;
  readonly channels: MockDataChannel[] = [];
  readonly senders: MockSender[] = [];
  readonly offers: (RTCOfferOptions | undefined)[] = [];
  closed = false;

  constructor(readonly configuration: RTCConfiguration) {
    super();
    MockPeerConnection.instances.push(this);
  }

  addTransceiver(trackOrKind: unknown): { sender: MockSender } {
    const sender = new MockSender(typeof trackOrKind === 'string' ? null : trackOrKind);
    this.senders.push(sender);
    return { sender };
  }

  createDataChannel(label: string): MockDataChannel {
    const channel = new MockDataChannel(label);
    this.channels.push(channel);
    return channel;
  }

  async createOffer(options?: RTCOfferOptions): Promise<{ type: 'offer'; sdp: string }> {
    this.offers.push(options);
    return { type: 'offer', sdp: `offer-${this.offers.length}${options?.iceRestart ? '-restart' : ''}` };
  }

  async setLocalDescription(description: { type: string; sdp?: string }): Promise<void> {
    if (description.type === 'rollback') {
      this.localDescription = null;
      this.signalingState = 'stable';
      return;
    }
    this.localDescription = { type: description.type, sdp: description.sdp ?? '' };
    this.signalingState = 'have-local-offer';
    // Like a browser: the state keeps its value from the previous gathering until the new one starts, after
    // the caller of setLocalDescription has continued.
    void (async () => {
      for (let i = 0; i < 10; i++) await Promise.resolve();
      if (this.closed) return;
      this.iceGatheringState = 'gathering';
      this.dispatch('icegatheringstatechange');
      if (this.gatheringMs > 0) await new Promise((resolve) => setTimeout(resolve, this.gatheringMs));
      if (this.closed) return;
      this.iceGatheringState = 'complete';
      this.dispatch('icegatheringstatechange');
    })();
  }

  async setRemoteDescription(description: { type: string; sdp: string }): Promise<void> {
    this.remoteDescription = description;
    this.signalingState = 'stable';
  }

  close(): void {
    this.closed = true;
    this.connectionState = 'closed';
  }

  get channel(): MockDataChannel {
    const channel = this.channels[0];
    if (!channel) throw new Error('No data channel');
    return channel;
  }

  setConnectionState(state: RTCPeerConnectionState): void {
    this.connectionState = state;
    this.dispatch('connectionstatechange');
  }

  /** The server sends the remote audio track. */
  remoteTrack(track: object = { kind: 'audio' }, stream: object = { id: 'remote' }): void {
    this.dispatch('track', { track, streams: [stream] });
  }
}

export function lastPeerConnection(): MockPeerConnection {
  const pc = MockPeerConnection.instances.at(-1);
  if (!pc) throw new Error('No peer connection was created');
  return pc;
}

/** The members of a Response that the session reads. */
class FakeResponse {
  readonly headers: { get(name: string): string | null };

  constructor(
    readonly status: number,
    private readonly body: string,
    headers: Record<string, string>
  ) {
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    this.headers = { get: (name) => lower[name.toLowerCase()] ?? null };
  }

  async text(): Promise<string> {
    return this.body;
  }

  async json(): Promise<unknown> {
    return JSON.parse(this.body);
  }
}

/** One request that the mock fetch received. */
export type FetchCall = { url: string; method: string; headers: Record<string, string>; body: string };

/** A fetch that answers each request with the next queued response, and records the requests. */
export class MockFetch {
  readonly calls: FetchCall[] = [];
  private readonly responses: (FakeResponse | Error)[] = [];

  readonly fetch = (async (url: string, init: RequestInit) => {
    this.calls.push({
      url: String(url),
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? init.body : '',
    });
    const next = this.responses.shift();
    if (!next) throw new Error(`No response queued for ${init.method} ${url}`);
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;

  answer(status: number, body = 'answer-sdp', headers: Record<string, string> = {}): this {
    this.responses.push(new FakeResponse(status, body, headers));
    return this;
  }

  fail(error = new TypeError('Failed to fetch')): this {
    this.responses.push(error);
    return this;
  }
}

export const ICE_SERVERS = [{ urls: ['turn:turn.example:3478'], username: 'u', credential: 'c' }];

export const WEBRTC_GRANT = {
  ws_url: 'wss://interactions/ws?id=1',
  temp_api_key: 'temp',
  webrtc_url: 'https://interactions/v1/interactions-webrtc/int-1',
  ice_servers: ICE_SERVERS,
};

import { InteractionSession } from '../../src/realtime/interaction';
import type { ConversationConnectTarget } from '../../src/types/interaction-helpers';

import { MockWebSocket, getLastMockWebSocket } from './mock-websocket';

export const READY = {
  type: 'interaction_ready',
  interaction_id: 'int-1',
  input_format: 'pcm_s16le',
  input_sample_rate: 16000,
  input_num_channels: 1,
  output_sample_rate: 24000,
  output_format: 'pcm_s16le',
} as const;

/** A connect target that joins a fresh session. */
export function joinTarget(extra?: Omit<ConversationConnectTarget, 'session'>): ConversationConnectTarget {
  return { session: InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'k' }), ...extra };
}

/** The server side of one mock socket. */
export class FakeServer {
  constructor(readonly ws: MockWebSocket) {}

  /** The latest socket, once the code under test has opened it. */
  static async latest(): Promise<FakeServer> {
    await jest.advanceTimersByTimeAsync(0);
    const ws = getLastMockWebSocket();
    if (!ws) throw new Error('No socket was opened');
    return new FakeServer(ws);
  }

  send(message: object): void {
    this.ws.message(JSON.stringify(message));
  }

  /** Open the socket and send `interaction_ready`. */
  ready(overrides?: object): void {
    if (this.ws.readyState !== MockWebSocket.OPEN) this.ws.open();
    this.send({ ...READY, ...overrides });
  }

  /** The JSON messages the client sent, parsed. */
  sent(): { type: string; [key: string]: unknown }[] {
    return this.ws.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d));
  }

  /** The types of the JSON messages the client sent. */
  types(): string[] {
    return this.sent().map((m) => m.type);
  }

  /** The binary messages the client sent. */
  binary(): Uint8Array[] {
    return this.ws.sent.filter((d): d is Uint8Array => d instanceof Uint8Array);
  }
}

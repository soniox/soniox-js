import { InteractionSession, type InteractionAgentOutputAudioMessage } from '@soniox/core';
import { PlaybackLedger } from '@soniox/core/realtime/interaction/playback';

import { FakeAudioSink } from '../../utils/fake-audio-sink';
import { getLastMockWebSocket, installMockWebSocket, restoreMockWebSocket } from '../../utils/mock-websocket';

const FORMAT = { format: 'pcm_s16le', sample_rate: 24000 } as const;

function audioMessage(output_index: number): InteractionAgentOutputAudioMessage {
  return {
    type: 'agent_output_audio',
    output_index,
    audio: '',
    timestamps: null,
  } as InteractionAgentOutputAudioMessage;
}

type Position = [output_index: number, played_s: number, done: boolean];

function setup(withSink = true) {
  const sink = new FakeAudioSink();
  const finished: [number, 'played' | 'cancelled'][] = [];
  const ledger = new PlaybackLedger({
    ...(withSink && { sink }),
    on_finished: (index, how) => finished.push([index, how]),
  });
  const positions: Position[] = [];
  const port = {
    reportPosition: (i: number, s: number, done: boolean) => !!positions.push([i, s, done]),
  };
  return { sink, ledger, positions, port, finished };
}

describe('PlaybackLedger', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('routes outputs to the sink and reports its positions', async () => {
    const { sink, ledger, positions, port, finished } = setup();
    await ledger.attach(port, FORMAT);
    expect(sink.format).toEqual(FORMAT);

    ledger.start(0);
    ledger.write(0, new Uint8Array(480), audioMessage(0));
    ledger.end(0);
    expect(ledger.playing).toEqual([0]);
    sink.progress(0, 0.25);
    sink.progress(0, -0.1);
    sink.finished(0, 0.5);

    expect(sink.calls).toEqual(['attach', ['start', 0], ['write', 0, 480], ['end', 0]]);
    expect(positions).toEqual([
      [0, 0.25, false],
      [0, 0, false],
      [0, 0.5, true],
    ]);
    expect(finished).toEqual([[0, 'played']]);
    expect(ledger.playing).toEqual([]);
  });

  it('drops late audio and progress for an output that finished', async () => {
    const { sink, ledger, positions, port } = setup();
    await ledger.attach(port, FORMAT);
    ledger.start(0);
    sink.finished(0, 1);
    ledger.write(0, new Uint8Array(10), audioMessage(0));
    ledger.end(0);
    ledger.start(0);
    sink.progress(0, 2);
    ledger.write(7, new Uint8Array(10), audioMessage(7));

    expect(sink.calls).toEqual(['attach', ['start', 0]]);
    expect(positions).toEqual([[0, 1, true]]);
  });

  it('sends one final position for each output: after a cancel, and after a natural end', async () => {
    const { sink, ledger, positions, port, finished } = setup();
    await ledger.attach(port, FORMAT);
    ledger.start(0);
    ledger.start(1);

    ledger.cancel(0);
    sink.finished(0, 0.4, 'cancelled');
    sink.finished(0, 0.6, 'played');

    sink.finished(1, 2, 'played');
    ledger.cancel(1);
    sink.finished(1, 2, 'cancelled');

    expect(positions).toEqual([
      [0, 0.4, true],
      [1, 2, true],
    ]);
    expect(finished).toEqual([
      [0, 'cancelled'],
      [1, 'played'],
    ]);
    // A cancel of an output that already finished does not reach the sink.
    expect(sink.calls).not.toContainEqual(['cancel', 1]);
  });

  it('passes a cancel for an output it never started to the sink', async () => {
    const { sink, ledger, positions, port } = setup();
    await ledger.attach(port, FORMAT);
    ledger.cancel(5);
    sink.finished(5, 0, 'cancelled');

    expect(sink.calls).toEqual(['attach', ['cancel', 5]]);
    expect(positions).toEqual([[5, 0, true]]);
  });

  it('cancels every playing output, and resolves idle waiters once all are done', async () => {
    const { sink, ledger, port } = setup();
    await ledger.attach(port, FORMAT);
    ledger.start(0);
    ledger.start(1);
    const idle = jest.fn();
    void ledger.waitForIdle().then(idle);

    ledger.cancelAll();
    expect(sink.calls.slice(-2)).toEqual([
      ['cancel', 0],
      ['cancel', 1],
    ]);
    sink.finished(0, 1, 'cancelled');
    await Promise.resolve();
    expect(idle).not.toHaveBeenCalled();
    sink.finished(1, 0, 'cancelled');
    await Promise.resolve();
    expect(idle).toHaveBeenCalled();
    expect(ledger.idle).toBe(true);
  });

  it('resolves an idle wait at once when nothing plays, and after the timeout otherwise', async () => {
    const { ledger, port } = setup();
    await ledger.attach(port, FORMAT);
    await expect(ledger.waitForIdle()).resolves.toBeUndefined();

    ledger.start(0);
    const idle = jest.fn();
    void ledger.waitForIdle(1000).then(idle);
    jest.advanceTimersByTime(999);
    await Promise.resolve();
    expect(idle).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    await Promise.resolve();
    expect(idle).toHaveBeenCalled();
  });

  it('ignores reports of an earlier connection, and counts indexes anew', async () => {
    const { sink, ledger, positions, port } = setup();
    await ledger.attach(port, FORMAT);
    ledger.start(0);
    const oldReporter = sink.reporter!;
    const idle = jest.fn();
    void ledger.waitForIdle().then(idle);

    ledger.detach();
    await Promise.resolve();
    expect(idle).toHaveBeenCalled();
    expect(sink.calls.at(-1)).toBe('detach');

    await ledger.attach(port, FORMAT);
    oldReporter.finished(0, 1, 'played');
    ledger.start(0);
    expect(ledger.playing).toEqual([0]);
    sink.finished(0, 3);
    expect(positions).toEqual([[0, 3, true]]);
  });

  it('rejects attach when the sink rejects the format', async () => {
    const { sink, ledger, port } = setup();
    sink.attach = () => {
      throw new Error('mp3 is not supported');
    };
    await expect(ledger.attach(port, { format: 'mp3', sample_rate: 24000 })).rejects.toThrow('mp3 is not supported');
  });

  it('without a sink, sends no positions and finishes outputs at their end or cancel', async () => {
    const { ledger, positions, port, finished } = setup(false);
    await ledger.attach(port, FORMAT);
    ledger.start(0);
    ledger.write(0, new Uint8Array(10), audioMessage(0));
    expect(ledger.playing).toEqual([]);
    ledger.end(0);
    ledger.start(1);
    ledger.cancel(1);
    ledger.cancelAll();

    expect(positions).toEqual([]);
    expect(finished).toEqual([
      [0, 'played'],
      [1, 'cancelled'],
    ]);
  });

  it('sends position messages in their wire shape through a session', async () => {
    installMockWebSocket();
    try {
      const session = InteractionSession.join({ ws_url: 'wss://x', temp_api_key: 'k' });
      const connecting = session.connect();
      const ws = getLastMockWebSocket()!;
      ws.open();
      ws.message(
        JSON.stringify({
          type: 'interaction_ready',
          interaction_id: 'i',
          input_sample_rate: 16000,
          output_sample_rate: 24000,
          output_format: 'pcm_s16le',
        })
      );
      await connecting;

      const sink = new FakeAudioSink();
      const ledger = new PlaybackLedger({ sink });
      await ledger.attach({ reportPosition: (i, s, done) => session.reportPosition(i, s, done) }, FORMAT);
      ledger.start(2);
      sink.progress(2, 0.25);
      sink.finished(2, 0.75, 'cancelled');

      expect((ws.sent as string[]).map((d) => JSON.parse(d))).toEqual([
        { type: 'position', output_index: 2, played_s: 0.25, done: false },
        { type: 'position', output_index: 2, played_s: 0.75, done: true },
      ]);
    } finally {
      restoreMockWebSocket();
    }
  });
});

describe('PlaybackLedger with server playback', () => {
  it('leaves the sink alone, and finishes outputs from the reports of the server', async () => {
    const { sink, ledger, positions, port, finished } = setup();
    await ledger.attach(port, FORMAT, { server_playback: true });
    expect(sink.format).toBeNull();

    ledger.start(0);
    ledger.write(0, new Uint8Array(480), audioMessage(0));
    ledger.end(0);
    expect(ledger.playing).toEqual([0]);

    expect(ledger.positionOf(0)).toBeUndefined();
    ledger.serverPosition(0, 1.25, false);
    expect(ledger.playing).toEqual([0]);
    expect(ledger.positionOf(0)).toBe(1.25);
    ledger.serverPosition(0, 1.0, false); // a late report never moves the position back
    expect(ledger.positionOf(0)).toBe(1.25);
    ledger.serverPosition(0, 2.5, true);
    expect(ledger.playing).toEqual([]);
    expect(ledger.positionOf(0)).toBeUndefined();
    expect(finished).toEqual([[0, 'played']]);
    expect(positions).toEqual([]);
  });

  it('finishes an output that the server cancelled as cancelled, once', async () => {
    const { ledger, port, finished } = setup();
    await ledger.attach(port, FORMAT, { server_playback: true });
    ledger.start(1);

    ledger.cancel(1);
    ledger.serverPosition(1, 0.5, true);
    ledger.serverPosition(1, 0.5, true);

    expect(finished).toEqual([[1, 'cancelled']]);
  });

  it('finishes every playing output at once on cancelAll, and releases the idle waiters', async () => {
    const { ledger, port, finished } = setup();
    await ledger.attach(port, FORMAT, { server_playback: true });
    ledger.start(0);
    ledger.start(1);
    const idle = ledger.waitForIdle(60000);

    ledger.cancelAll();

    await idle;
    expect(finished).toEqual([
      [0, 'cancelled'],
      [1, 'cancelled'],
    ]);
  });

  it('ignores server reports on a connection where the sink plays', async () => {
    const { ledger, port, finished } = setup();
    await ledger.attach(port, FORMAT);
    ledger.start(0);

    ledger.serverPosition(0, 3, true);

    expect(ledger.playing).toEqual([0]);
    expect(ledger.positionOf(0)).toBeUndefined();
    expect(finished).toEqual([]);
  });
});

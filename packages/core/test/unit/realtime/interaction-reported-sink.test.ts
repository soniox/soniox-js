import {
  ReportedAudioSink,
  type InteractionAgentOutputAudioMessage,
  type ReportedAudioSinkOptions,
} from '@soniox/core';

const FORMAT = { format: 'opus', sample_rate: 48000 } as const;

/** An agent_output_audio message, as the controller hands it to the sink. */
function audioMessage(output_index: number, timestamps: unknown = null): InteractionAgentOutputAudioMessage {
  return { type: 'agent_output_audio', output_index, audio: '', timestamps } as InteractionAgentOutputAudioMessage;
}

type Report = [kind: 'progress' | 'played' | 'cancelled', index: number, played_s: number];

function setup(options?: ReportedAudioSinkOptions) {
  const reports: Report[] = [];
  const written: [number, number, InteractionAgentOutputAudioMessage][] = [];
  let cleared = 0;
  const sink = new ReportedAudioSink({
    write: (audio, i, message) => written.push([i, audio.byteLength, message]),
    clear: () => cleared++,
    ...options,
  });
  sink.attach(
    { progress: (i, s) => reports.push(['progress', i, s]), finished: (i, s, how) => reports.push([how, i, s]) },
    FORMAT
  );
  return { sink, reports, written, cleared: () => cleared };
}

describe('ReportedAudioSink', () => {
  it('settleAll reports every playing output cancelled at its last position, at once', () => {
    const { sink, reports, cleared } = setup();
    sink.start(0);
    sink.start(1);
    sink.progress(0, 0.8);
    sink.cancel(0); // waiting for the far end's final position
    sink.settleAll();
    expect(reports).toEqual([
      ['progress', 0, 0.8],
      ['cancelled', 0, 0.8],
      ['cancelled', 1, 0],
    ]);
    expect(cleared()).toBe(1);
    // Later reports and a late cancel use the settled positions.
    sink.finished(1, 3);
    sink.cancel(1);
    expect(reports.at(-1)).toEqual(['cancelled', 1, 0]);
  });

  it('writes audio and passes on the far end reports', () => {
    const { sink, reports, written } = setup();
    sink.start(0);
    sink.write(0, new Uint8Array(10), audioMessage(0, [{ text: 'Hi', start_s: 0 }]));
    sink.end(0);
    sink.progress(0, 0.5);
    sink.finished(0, 1.2);

    expect(written).toEqual([[0, 10, audioMessage(0, [{ text: 'Hi', start_s: 0 }])]]);
    expect(reports).toEqual([
      ['progress', 0, 0.5],
      ['played', 0, 1.2],
    ]);
  });

  it('ignores reports and audio for outputs that are not playing', () => {
    const { sink, reports, written } = setup();
    sink.progress(3, 1);
    sink.finished(3, 1);
    sink.write(3, new Uint8Array(4), audioMessage(3));
    sink.start(0);
    sink.finished(0, 1);
    sink.progress(0, 2);
    sink.finished(0, 2);
    sink.write(0, new Uint8Array(4), audioMessage(0));

    expect(reports).toEqual([['played', 0, 1]]);
    expect(written).toEqual([]);
  });

  it('never moves a position backwards', () => {
    const { sink, reports } = setup();
    sink.start(0);
    sink.progress(0, 1);
    sink.progress(0, 0.4);
    expect(reports).toEqual([
      ['progress', 0, 1],
      ['progress', 0, 1],
    ]);
  });

  it('with cancel_grace_ms 0, cancels a playing output at once with the last reported position, and clears the far end', () => {
    const { sink, reports, cleared } = setup({ cancel_grace_ms: 0 });
    sink.start(0);
    sink.progress(0, 0.75);
    sink.cancel(0);
    sink.finished(0, 3);
    sink.progress(0, 3);

    expect(cleared()).toBe(1);
    expect(reports).toEqual([
      ['progress', 0, 0.75],
      ['cancelled', 0, 0.75],
    ]);
  });

  it('cancels a playing output with 0 when nothing was reported', () => {
    const { sink, reports } = setup({ cancel_grace_ms: 0 });
    sink.start(0);
    sink.cancel(0);
    expect(reports).toEqual([['cancelled', 0, 0]]);
  });

  it('reports a late cancel with the final position, and an unknown one with 0, without clearing', () => {
    const { sink, reports, cleared } = setup();
    sink.start(0);
    sink.finished(0, 2);
    sink.cancel(0);
    sink.cancel(9);

    expect(cleared()).toBe(0);
    expect(reports).toEqual([
      ['played', 0, 2],
      ['cancelled', 0, 2],
      ['cancelled', 9, 0],
    ]);
  });

  it('works without write and clear, and ignores reports after detach', () => {
    const reports: Report[] = [];
    const sink = new ReportedAudioSink({ cancel_grace_ms: 0 });
    sink.attach(
      { progress: (i, s) => reports.push(['progress', i, s]), finished: (i, s, how) => reports.push([how, i, s]) },
      FORMAT
    );
    sink.start(0);
    sink.write(0, new Uint8Array(1), audioMessage(0));
    sink.cancel(0);
    sink.start(1);
    sink.detach();
    sink.progress(1, 1);
    expect(reports).toEqual([['cancelled', 0, 0]]);
  });
});

describe('ReportedAudioSink final report after a cancel', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("clears, then reports the far end's final position from cancelled()", () => {
    const { sink, reports, cleared, written } = setup();
    sink.start(0);
    sink.progress(0, 0.5);
    sink.cancel(0);
    expect(cleared()).toBe(1);
    expect(reports).toEqual([['progress', 0, 0.5]]);
    // Audio of the cancelled output is not forwarded; progress moves the position on silently.
    sink.write(0, new Uint8Array(4), audioMessage(0));
    sink.progress(0, 0.6);
    jest.advanceTimersByTime(100);
    sink.cancelled(0, 0.72);
    sink.cancelled(0, 0.9);
    jest.advanceTimersByTime(1000);
    expect(written).toEqual([]);
    expect(reports).toEqual([
      ['progress', 0, 0.5],
      ['cancelled', 0, 0.72],
    ]);
  });

  it('takes finished() after a cancel as the final position', () => {
    const { sink, reports } = setup();
    sink.start(0);
    sink.progress(0, 0.25);
    sink.cancel(0);
    sink.finished(0, 0.3);
    expect(reports).toEqual([
      ['progress', 0, 0.25],
      ['cancelled', 0, 0.3],
    ]);
  });

  it('falls back to the last progress once cancel_grace_ms passes', () => {
    const { sink, reports } = setup({ cancel_grace_ms: 200 });
    sink.start(0);
    sink.progress(0, 0.25);
    sink.cancel(0);
    sink.cancel(0);
    sink.progress(0, 0.4);
    jest.advanceTimersByTime(199);
    expect(reports).toEqual([['progress', 0, 0.25]]);
    jest.advanceTimersByTime(1);
    expect(reports).toEqual([
      ['progress', 0, 0.25],
      ['cancelled', 0, 0.4],
    ]);
    // Late reports, and a cancel after it was reported, report the same final position.
    sink.cancelled(0, 1);
    sink.cancel(0);
    expect(reports.at(-1)).toEqual(['cancelled', 0, 0.4]);
  });

  it('waits 250 ms by default, exposed as cancel_grace_ms, and a detach drops the wait', () => {
    const { sink, reports } = setup();
    expect(sink.cancel_grace_ms).toBe(250);
    sink.start(0);
    sink.cancel(0);
    jest.advanceTimersByTime(249);
    expect(reports).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(reports).toEqual([['cancelled', 0, 0]]);

    sink.start(1);
    sink.cancel(1);
    sink.detach();
    jest.advanceTimersByTime(1000);
    expect(reports).toEqual([['cancelled', 0, 0]]);
  });

  it('ignores cancelled() for an output that was not cancelled', () => {
    const { sink, reports } = setup();
    sink.start(0);
    sink.cancelled(0, 1);
    sink.finished(0, 2);
    expect(reports).toEqual([['played', 0, 2]]);
  });
});

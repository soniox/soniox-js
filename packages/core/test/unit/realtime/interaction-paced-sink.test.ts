import { PacedAudioSink, type PacedAudioSinkOptions } from '@soniox/core';

/** pcm_s16le at 24 kHz: 48,000 bytes a second. */
const FORMAT = { format: 'pcm_s16le', sample_rate: 24000 } as const;
const seconds = (s: number) => new Uint8Array(Math.round(s * 48000));

type Report = [kind: 'progress' | 'played' | 'cancelled', index: number, played_s: number, at_ms: number];

function setup(options?: PacedAudioSinkOptions) {
  const reports: Report[] = [];
  const written: [number, number][] = [];
  const start = Date.now();
  const at = () => Date.now() - start;
  const round = (s: number) => Math.round(s * 1000) / 1000;
  const sink = new PacedAudioSink({ write: (audio, i) => written.push([i, audio.byteLength]), ...options });
  sink.attach(
    {
      progress: (i, s) => reports.push(['progress', i, round(s), at()]),
      finished: (i, s, how) => reports.push([how, i, round(s), at()]),
    },
    FORMAT
  );
  return { sink, reports, written };
}

describe('PacedAudioSink', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('real time', () => {
    it('plays an output at its sample rate, reporting progress every 250 ms and its end', () => {
      const { sink, reports, written } = setup();
      sink.start(0);
      sink.write(0, seconds(1));
      sink.end(0);
      jest.advanceTimersByTime(2000);

      expect(written).toEqual([[0, 48000]]);
      expect(reports).toEqual([
        ['progress', 0, 0.25, 250],
        ['progress', 0, 0.5, 500],
        ['progress', 0, 0.75, 750],
        ['played', 0, 1, 1000],
      ]);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('lags positions by latency_s, and reports the end once the last sample is heard', () => {
      const { sink, reports } = setup({ latency_s: 0.1 });
      sink.start(0);
      sink.write(0, seconds(0.5));
      sink.end(0);
      jest.advanceTimersByTime(1000);

      expect(reports).toEqual([
        ['progress', 0, 0.15, 250],
        ['played', 0, 0.5, 600],
      ]);
    });

    it('plays each output right after the previous one', () => {
      const { sink, reports } = setup({ report_interval_ms: 1000 });
      sink.start(0);
      sink.write(0, seconds(0.5));
      sink.end(0);
      sink.start(1);
      sink.write(1, seconds(0.75));
      sink.end(1);
      jest.advanceTimersByTime(3000);

      expect(reports).toEqual([
        ['played', 0, 0.5, 500],
        ['progress', 1, 0.5, 1000],
        ['played', 1, 0.75, 1250],
      ]);
    });

    it('pauses while audio is late', () => {
      const { sink, reports } = setup({ report_interval_ms: 400 });
      sink.start(0);
      sink.write(0, seconds(0.5));
      jest.advanceTimersByTime(1000);
      sink.write(0, seconds(0.5));
      sink.end(0);
      jest.advanceTimersByTime(1000);

      expect(reports).toEqual([
        ['progress', 0, 0.4, 400],
        ['progress', 0, 0.5, 800],
        ['progress', 0, 0.7, 1200],
        ['played', 0, 1, 1500],
      ]);
    });

    it('on cancel, clears the far end and reports the part played at once', () => {
      const clear = jest.fn();
      const { sink, reports } = setup({ clear });
      sink.start(0);
      sink.write(0, seconds(1));
      sink.start(1);
      sink.write(1, seconds(1));
      jest.advanceTimersByTime(300);
      sink.cancel(0);

      expect(clear).toHaveBeenCalledTimes(1);
      expect(reports.at(-1)).toEqual(['cancelled', 0, 0.3, 300]);

      // The far end dropped output 1 too: only its later audio plays.
      sink.write(1, seconds(0.5));
      sink.end(1);
      jest.advanceTimersByTime(1000);
      expect(reports.at(-1)).toEqual(['played', 1, 0.5, 800]);
    });

    it('without clear, counts the written audio of a cancelled output as played, and keeps the clock', () => {
      const { sink, reports } = setup({ report_interval_ms: 10000 });
      sink.start(0);
      sink.write(0, seconds(1));
      sink.start(1);
      sink.write(1, seconds(0.5));
      sink.end(1);
      jest.advanceTimersByTime(300);
      sink.cancel(0);
      expect(reports).toEqual([['cancelled', 0, 1, 300]]);

      jest.advanceTimersByTime(2000);
      expect(reports).toEqual([
        ['cancelled', 0, 1, 300],
        ['played', 1, 0.5, 1500],
      ]);
    });

    it('answers a cancel for an output that finished with its played seconds, and for an unknown one with 0', () => {
      const clear = jest.fn();
      const { sink, reports } = setup({ clear, latency_s: 0.2 });
      sink.start(0);
      sink.write(0, seconds(0.5));
      sink.end(0);
      jest.advanceTimersByTime(550);
      sink.cancel(0);
      sink.cancel(9);
      jest.advanceTimersByTime(1000);

      expect(clear).not.toHaveBeenCalled();
      expect(reports).toEqual([
        ['progress', 0, 0.05, 250],
        ['cancelled', 0, 0.5, 550],
        ['cancelled', 9, 0, 550],
        ['played', 0, 0.5, 700],
      ]);
    });

    it('stops its timers on detach', () => {
      const { sink, reports } = setup({ latency_s: 0.1 });
      sink.start(0);
      sink.write(0, seconds(0.2));
      sink.end(0);
      jest.advanceTimersByTime(200);
      sink.detach();
      jest.advanceTimersByTime(1000);

      expect(reports).toEqual([]);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('not real time', () => {
    it('reports each output fully heard as soon as its audio has arrived', () => {
      const { sink, reports, written } = setup({ realtime: false });
      sink.start(0);
      sink.write(0, seconds(1.5));
      sink.write(0, seconds(0.5));
      sink.end(0);
      sink.start(1);
      sink.write(1, seconds(1));
      sink.cancel(1);

      expect(written).toEqual([
        [0, 72000],
        [0, 24000],
        [1, 48000],
      ]);
      expect(reports).toEqual([
        ['played', 0, 2, 0],
        ['cancelled', 1, 1, 0],
      ]);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('keeps the order of outputs', () => {
      const { sink, reports } = setup({ realtime: false });
      sink.start(0);
      sink.start(1);
      sink.write(1, seconds(1));
      sink.end(1);
      expect(reports).toEqual([]);
      sink.end(0);

      expect(reports).toEqual([
        ['played', 0, 0, 0],
        ['played', 1, 1, 0],
      ]);
    });
  });

  it('times mulaw, alaw and pcm_f32le, and rejects encoded formats', () => {
    const sink = new PacedAudioSink({ realtime: false });
    const reports: number[] = [];
    const reporter = { progress: () => {}, finished: (_i: number, s: number) => void reports.push(s) };
    for (const [format, sample_rate] of [
      ['mulaw', 8000],
      ['alaw', 8000],
      ['pcm_f32le', 16000],
    ] as const) {
      sink.attach(reporter, { format, sample_rate });
      sink.start(0);
      sink.write(0, new Uint8Array(16000));
      sink.end(0);
    }
    expect(reports).toEqual([2, 2, 0.25]);
    expect(() => sink.attach(reporter, { format: 'mp3', sample_rate: 24000 })).toThrow(
      'PacedAudioSink cannot time mp3 audio'
    );
  });
});

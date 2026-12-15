import { AudioClock, audioClockOf } from '../../src/audio/audio-clock';
import { MockAudioContext } from '../utils/web-audio';

const RATE = 48000; // 48 frames per millisecond

describe('AudioClock', () => {
  it('maps frames by the earliest arrival it has seen', () => {
    const clock = new AudioClock(RATE);
    clock.observe(4800, 1110); // frame 4800 = 100 ms: frame 0 at 1010 at the latest
    clock.observe(9600, 1205); // 200 ms: frame 0 at 1005, earlier
    expect(clock.time(0)).toBeCloseTo(1005);
    expect(clock.time(14400)).toBeCloseTo(1305);
  });

  it('keeps its estimate through messages that arrive late together', () => {
    const clock = new AudioClock(RATE);
    clock.observe(0, 1000);
    // The main thread was busy for 300 ms: three blocks of 100 ms arrive at once.
    clock.observe(4800, 1400);
    clock.observe(9600, 1400);
    clock.observe(14400, 1400);
    // The estimate grows by at most 1 ms per second of arrivals.
    expect(clock.time(0)).toBeLessThanOrEqual(1000.4);
    expect(clock.time(14400)).toBeCloseTo(1300, 0);
  });

  it('follows a clock that runs slow, at up to 1 ms per second', () => {
    const clock = new AudioClock(RATE);
    // The context renders 0.05% fewer frames than real time: 0.5 ms per second.
    for (let s = 0; s <= 10; s++) clock.observe(s * RATE * 0.9995, 1000 + s * 1000);
    expect(clock.time(10 * RATE * 0.9995)).toBeCloseTo(11000, 0);
  });

  it('is shared by the microphone and the player of one context', () => {
    const a = new MockAudioContext() as unknown as AudioContext;
    const b = new MockAudioContext() as unknown as AudioContext;
    expect(audioClockOf(a)).toBe(audioClockOf(a));
    expect(audioClockOf(a)).not.toBe(audioClockOf(b));
  });
});

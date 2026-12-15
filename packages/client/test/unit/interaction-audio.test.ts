import { AudioUnavailableError } from '../../src/audio/errors';
import {
  createInteractionAudioContext,
  estimateOutputLatency,
  resumeAudioContext,
} from '../../src/audio/interaction-audio';
import { MockAudioContext, installWebAudio } from '../utils/web-audio';

describe('interaction audio helpers', () => {
  let restore: () => void;

  beforeEach(() => {
    restore = installWebAudio();
  });

  afterEach(() => {
    restore();
    jest.useRealTimers();
  });

  describe('createInteractionAudioContext', () => {
    it('creates a context synchronously at the device rate', () => {
      const ctx = createInteractionAudioContext();
      expect(ctx).toBeInstanceOf(MockAudioContext);
      expect((ctx as unknown as MockAudioContext).options).toBeUndefined();
    });

    it('passes options through', () => {
      const ctx = createInteractionAudioContext({ latencyHint: 'interactive' });
      expect((ctx as unknown as MockAudioContext).options).toEqual({ latencyHint: 'interactive' });
    });

    it('throws AudioUnavailableError without Web Audio', () => {
      delete (globalThis as any).AudioContext;
      expect(() => createInteractionAudioContext()).toThrow(AudioUnavailableError);
    });
  });

  describe('resumeAudioContext', () => {
    it('returns at once for a running context', async () => {
      const ctx = new MockAudioContext();
      ctx.state = 'running';
      const result = await resumeAudioContext(ctx.asAudioContext());
      expect(result.running).toBe(true);
      expect(ctx.resume).not.toHaveBeenCalled();
    });

    it('resumes a suspended context without gesture listeners', async () => {
      const ctx = new MockAudioContext();
      const target = new EventTarget();
      const add = jest.spyOn(target, 'addEventListener');
      const result = await resumeAudioContext(ctx.asAudioContext(), { target });
      expect(result.running).toBe(true);
      expect(add).not.toHaveBeenCalled();
    });

    it('falls back to the first pointerdown after the timeout', async () => {
      jest.useFakeTimers();
      const ctx = new MockAudioContext();
      ctx.resumeBehavior = 'hang';
      const target = new EventTarget();
      let settled = false;
      const promise = resumeAudioContext(ctx.asAudioContext(), { target }).then((r) => {
        settled = true;
        return r;
      });
      await jest.advanceTimersByTimeAsync(1499);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      const result = await promise;
      expect(result.running).toBe(false);

      ctx.resumeBehavior = 'run';
      target.dispatchEvent(new Event('pointerdown'));
      await Promise.resolve();
      await Promise.resolve();
      expect(ctx.state).toBe('running');
      expect(ctx.resume).toHaveBeenCalledTimes(2);

      // The listeners are gone once the context runs.
      target.dispatchEvent(new Event('keydown'));
      expect(ctx.resume).toHaveBeenCalledTimes(2);
    });

    it('keeps listening while a gesture does not start the context, and resumes on keydown', async () => {
      jest.useFakeTimers();
      const ctx = new MockAudioContext();
      ctx.resumeBehavior = 'reject';
      const target = new EventTarget();
      const promise = resumeAudioContext(ctx.asAudioContext(), { target, timeout_ms: 10 });
      await jest.advanceTimersByTimeAsync(10);
      expect((await promise).running).toBe(false);

      target.dispatchEvent(new Event('pointerdown'));
      await Promise.resolve();
      expect(ctx.state).toBe('suspended');

      ctx.resumeBehavior = 'run';
      target.dispatchEvent(new Event('keydown'));
      await Promise.resolve();
      expect(ctx.state).toBe('running');
      expect(ctx.resume).toHaveBeenCalledTimes(3);
    });

    it('dispose() removes the gesture listeners', async () => {
      const ctx = new MockAudioContext();
      ctx.resumeBehavior = 'reject';
      const target = new EventTarget();
      const result = await resumeAudioContext(ctx.asAudioContext(), { target, timeout_ms: 0 });
      expect(result.running).toBe(false);
      result.dispose();
      result.dispose();
      target.dispatchEvent(new Event('pointerdown'));
      target.dispatchEvent(new Event('keydown'));
      expect(ctx.resume).toHaveBeenCalledTimes(1);
    });

    it('listens on globalThis by default', async () => {
      const ctx = new MockAudioContext();
      ctx.resumeBehavior = 'reject';
      const add = jest.spyOn(globalThis, 'addEventListener');
      const result = await resumeAudioContext(ctx.asAudioContext(), { timeout_ms: 0 });
      expect(add).toHaveBeenCalledWith('pointerdown', expect.any(Function), true);
      expect(add).toHaveBeenCalledWith('keydown', expect.any(Function), true);
      result.dispose();
    });

    it('does nothing for a closed context', async () => {
      const ctx = new MockAudioContext();
      ctx.state = 'closed';
      const result = await resumeAudioContext(ctx.asAudioContext());
      expect(result.running).toBe(false);
      expect(ctx.resume).not.toHaveBeenCalled();
    });
  });

  describe('estimateOutputLatency', () => {
    it('is baseLatency + 0.05 s, capped at 0.5 s, and never reads outputLatency', () => {
      const ctx = new MockAudioContext();
      ctx.baseLatency = 0.01;
      expect(estimateOutputLatency(ctx.asAudioContext())).toBeCloseTo(0.06);
      ctx.baseLatency = 0.9;
      expect(estimateOutputLatency(ctx.asAudioContext())).toBe(0.5);
      expect(ctx.outputLatencyReads).toBe(0);
    });

    it('uses 0.05 s without a baseLatency', () => {
      const ctx = new MockAudioContext();
      (ctx as any).baseLatency = undefined;
      expect(estimateOutputLatency(ctx.asAudioContext())).toBe(0.05);
    });
  });
});

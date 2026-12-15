import { TypedEmitter } from '../../../src/realtime/emitter';
import {
  ConversationRegions,
  fitView,
  followUtterances,
  type ConversationViewState,
} from '../../../src/realtime/interaction/regions';
import { InteractionToolError } from '../../../src/realtime/interaction/tools';
import type { ConversationLogEntry } from '../../../src/types/interaction-helpers';

type Written = { name: string; content: unknown }[];

function create(options: ConstructorParameters<typeof ConversationRegions>[0] = {}) {
  const written: Written = [];
  const flush = jest.fn();
  const regions = new ConversationRegions(
    { update_ms: 0, ...options },
    { setAppState: (name, content) => written.push({ name, content }), flush }
  );
  // The fake timers move `Date.now()` too, timer by timer.
  const tick = (ms: number) => jest.advanceTimersByTime(ms);
  const screen = () => regions.current as ConversationViewState;
  return { regions, written, flush, tick, screen };
}

describe('ConversationRegions', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('writes the visible regions, with their parents, ranked by the share of the screen', () => {
    const { regions, written, tick, screen } = create();
    regions.set('pricing', { label: 'Pricing', visible: 0.4, coverage: 0.9 });
    regions.set('pro', { label: 'Pro plan card', parent: 'pricing', description: '€29', visible: 1, coverage: 0.2 });
    regions.set('faq', { label: 'FAQ', visible: 0 });
    tick(0);
    expect(written).toHaveLength(1);
    expect(written[0]?.name).toBe('view');
    expect(screen().visible).toEqual([
      { id: 'pricing', label: 'Pricing' },
      { id: 'pro', label: 'Pro plan card', in: 'Pricing', description: '€29' },
    ]);
    // Without a signal of the user, "this" is the region that fills most of the screen.
    expect(screen().this).toEqual({ id: 'pricing', label: 'Pricing', by: 'view' });
  });

  it('writes only when the result changes', () => {
    const { regions, written, tick } = create();
    regions.set('a', { label: 'A', visible: 1 });
    tick(0);
    regions.report('a', 1);
    regions.set('a', { label: 'A' });
    tick(0);
    expect(written).toHaveLength(1);
  });

  it('lists at most max_visible regions, the most prominent, in the order of the page', () => {
    const { regions, tick, screen } = create({ max_visible: 2 });
    regions.set('a', { label: 'A', visible: 1, coverage: 0.1 });
    regions.set('b', { label: 'B', visible: 1, coverage: 0.5 });
    regions.set('c', { label: 'C', visible: 1, coverage: 0.3 });
    tick(0);
    expect(screen().visible?.map((r) => r.id)).toEqual(['b', 'c']);
    regions.setOrder((x, y) => y.localeCompare(x));
    regions.report('a', 1, 0.05);
    tick(0);
    expect(screen().visible?.map((r) => r.id)).toEqual(['c', 'b']);
  });

  it('takes "this" from the latest press, rest of the mouse or focus', () => {
    const { regions, tick, screen } = create({ dwell_ms: 500 });
    regions.set('a', { label: 'A', visible: 1 });
    regions.set('b', { label: 'B', visible: 1 });
    regions.set('c', { label: 'C', visible: 1 });
    regions.focus('a');
    tick(10);
    expect(screen().this).toMatchObject({ id: 'a', by: 'focus' });
    regions.press('b');
    tick(10);
    expect(screen().this).toMatchObject({ id: 'b', by: 'press' });
    // A mouse that passes over a region does not count.
    regions.hover('c');
    tick(200);
    regions.hover(null);
    tick(1000);
    expect(screen().this).toMatchObject({ id: 'b' });
    regions.hover('c');
    tick(600);
    expect(screen().this).toMatchObject({ id: 'c', by: 'pointer' });
    expect(screen()).toMatchObject({ focus: { id: 'a' }, pressed: { id: 'b' }, pointer: { id: 'c' } });
  });

  it('forgets a signal after attention_ms, and skips a region that left the screen', () => {
    const { regions, tick, screen } = create({ attention_ms: 5000 });
    regions.set('a', { label: 'A', visible: 1, coverage: 0.9 });
    regions.set('b', { label: 'B', visible: 1, coverage: 0.1 });
    regions.press('b');
    tick(10);
    expect(screen().this?.id).toBe('b');
    regions.report('b', 0, 0);
    tick(10);
    expect(screen().this).toMatchObject({ id: 'a', by: 'view' });
    regions.report('b', 1, 0.1);
    tick(6000);
    regions.update();
    expect(screen().this).toMatchObject({ id: 'a', by: 'view' });
    expect(screen().pressed).toBeUndefined();
  });

  it('fixes "this" when the user starts to speak, looking back lookback_ms', () => {
    const { regions, flush, tick, screen } = create({ dwell_ms: 100, lookback_ms: 500 });
    regions.set('card', { label: 'Card', visible: 1 });
    regions.set('toolbar', { label: 'Toolbar', visible: 1 });
    regions.hover('card');
    tick(2000);
    // The user moves to the talk button in the toolbar and starts to speak; the server hears it 300 ms later.
    regions.hover('toolbar');
    tick(300);
    regions.freeze();
    expect(flush).toHaveBeenCalled();
    expect(screen().this).toMatchObject({ id: 'card', by: 'pointer' });
    // The live signals go on, and "this" stays.
    tick(1000);
    expect(screen().pointer?.id).toBe('toolbar');
    expect(screen().this?.id).toBe('card');
    regions.release();
    tick(0);
    expect(screen().this?.id).toBe('toolbar');
  });

  it('lets "this" go after freeze_ms', () => {
    const { regions, tick, screen } = create({ freeze_ms: 1000 });
    regions.set('a', { label: 'A', visible: 1 });
    regions.set('b', { label: 'B', visible: 1 });
    regions.press('a');
    tick(10);
    regions.freeze(0);
    regions.press('b');
    tick(500);
    expect(screen().this?.id).toBe('a');
    tick(600);
    expect(screen().this?.id).toBe('b');
  });

  it('holds the place', () => {
    const { regions, tick, screen, written } = create();
    regions.setPlace('Checkout');
    tick(0);
    expect(screen()).toEqual({ place: { label: 'Checkout' } });
    regions.setPlace(null);
    tick(0);
    expect(written[written.length - 1]?.content).toBeNull();
  });

  it('removes a region, and treats a region without visibility as visible', () => {
    const { regions, tick, screen } = create();
    regions.set('canvas-pin', { label: 'Pin: Ljubljana' });
    tick(0);
    expect(screen().visible).toEqual([{ id: 'canvas-pin', label: 'Pin: Ljubljana' }]);
    regions.delete('canvas-pin');
    tick(0);
    expect(regions.current).toBeNull();
  });

  it('runs the actions of the tools, by id or by label', async () => {
    const { regions } = create();
    const show = jest.fn();
    const point = jest.fn();
    regions.set('pro', { label: 'Pro plan card', actions: { show, point, focus: () => false } });
    regions.set('basic', { label: 'Basic plan card', actions: {} });
    await expect(regions.act('show', { target: 'pro' })).resolves.toEqual({
      target: { id: 'pro', label: 'Pro plan card' },
      done: 'shown',
    });
    expect(point).not.toHaveBeenCalled();
    await expect(
      regions.act('show', { target: 'pro plan card', point: true, duration_ms: 99_999 })
    ).resolves.toMatchObject({ done: 'shown and pointed out' });
    expect(point).toHaveBeenCalledWith({ duration_ms: 15_000 });
    await expect(regions.act('focus', { target: 'pro' })).rejects.toThrow(InteractionToolError);
    await expect(regions.act('show', { target: 'basic' })).rejects.toThrow('cannot be shown');
    await expect(regions.act('show', { target: 'basic', point: true })).rejects.toThrow('cannot be pointed out');
    await expect(regions.act('show', { target: 'plan card' })).rejects.toThrow('Several items match');
    await expect(regions.act('show', { target: 'nope' })).rejects.toThrow('No item "nope"');
    await expect(regions.act('show', {})).rejects.toThrow('`target` is required');
  });

  it('keeps the app state under 4000 bytes', () => {
    const big: ConversationViewState = {
      visible: Array.from({ length: 40 }, (_, i) => ({
        id: `region-${i}`,
        label: `Region ${i} ${'ž'.repeat(40)}`,
        description: 'd'.repeat(200),
      })),
    };
    const fitted = fitView(big)!;
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(4000);
    expect(fitted.visible?.[0]?.description).toBeUndefined();
    expect(fitted.visible!.length).toBeGreaterThan(5);
  });

  it('clears the app state on stop', () => {
    const { regions, tick, written } = create();
    regions.set('a', { label: 'A' });
    tick(0);
    regions.stop();
    expect(written[written.length - 1]).toEqual({ name: 'view', content: null });
    regions.set('b', { label: 'B' });
    tick(0);
    expect(written[written.length - 1]?.content).toBeNull();
  });

  it('rejects bad options', () => {
    expect(() => create({ name: 'bad name' })).toThrow(TypeError);
    expect(() => create({ dwell_ms: -1 })).toThrow(TypeError);
  });

  it('lists the actions apart, and activates only actions', async () => {
    const { regions, tick, screen } = create();
    const buy = jest.fn();
    regions.set('card', { label: 'Card', visible: 1 });
    regions.set('buy', { label: 'Buy', kind: 'action', parent: 'card', visible: 1, actions: { activate: buy } });
    regions.set('delete', { label: 'Delete account', kind: 'action', confirm: true, actions: { activate: jest.fn() } });
    tick(0);
    expect(screen().visible).toEqual([{ id: 'card', label: 'Card' }]);
    expect(screen().actions).toEqual([
      { id: 'buy', label: 'Buy', in: 'Card' },
      { id: 'delete', label: 'Delete account', confirm: true },
    ]);
    await expect(regions.act('activate', { target: 'buy' })).resolves.toMatchObject({ done: 'activated' });
    expect(buy).toHaveBeenCalledTimes(1);
    await expect(regions.act('activate', { target: 'card' })).rejects.toThrow('not an action');
    await expect(regions.act('activate', { target: 'delete' })).rejects.toThrow('needs the user');
    await expect(regions.act('activate', { target: 'Delete account', confirmed: true })).resolves.toMatchObject({
      done: 'activated',
    });
  });

  it('asks the confirm hook for actions marked confirm, without waiting for Omnio to confirm by voice', async () => {
    const confirm = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const written: Written = [];
    const regions = new ConversationRegions(
      { update_ms: 0 },
      { setAppState: (name, content) => written.push({ name, content }), confirm }
    );
    const pay = jest.fn();
    const next = jest.fn();
    regions.set('pay', { label: 'Pay', kind: 'action', description: '€29', confirm: true, actions: { activate: pay } });
    regions.set('next', { label: 'Next', kind: 'action', actions: { activate: next } });
    await regions.act('activate', { target: 'next' });
    expect(next).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    // With the hook, the hook asks the user: Omnio runs the action at once, with or without confirmed.
    await expect(regions.act('activate', { target: 'pay' })).rejects.toThrow('did not confirm');
    expect(pay).not.toHaveBeenCalled();
    await regions.act('activate', { target: 'pay' });
    expect(confirm).toHaveBeenLastCalledWith({ kind: 'control', name: 'pay', label: 'Pay', description: '€29' });
    expect(pay).toHaveBeenCalledTimes(1);
  });

  it('opens the routes of the navigation, and only those', async () => {
    const { regions, written } = create();
    const navigate = jest.fn();
    regions.setNavigation({
      routes: [
        { id: 'pricing', label: 'Pricing', path: '/pricing', description: 'Plans and prices' },
        { id: 'orders', label: 'My orders' },
      ],
      navigate,
    });
    expect(written[written.length - 1]).toEqual({
      name: 'navigation',
      content: {
        places: [
          { id: 'pricing', label: 'Pricing', description: 'Plans and prices' },
          { id: 'orders', label: 'My orders' },
        ],
      },
    });
    await expect(regions.navigate({ to: 'pricing' })).resolves.toEqual({ to: 'pricing', done: 'opened' });
    expect(navigate).toHaveBeenLastCalledWith('/pricing', expect.objectContaining({ id: 'pricing' }));
    await regions.navigate({ to: 'my orders' });
    expect(navigate).toHaveBeenLastCalledWith('orders', expect.objectContaining({ id: 'orders' }));
    await expect(regions.navigate({ to: '/admin' })).rejects.toThrow('No place "/admin"');
    navigate.mockReturnValueOnce(false);
    await expect(regions.navigate({ to: 'pricing' })).rejects.toThrow('did not open');
    regions.setNavigation({ routes: [], navigate, allow_any_path: true });
    await regions.navigate({ to: '/orders/1042' });
    expect(navigate).toHaveBeenLastCalledWith('/orders/1042', null);
    regions.setNavigation(null);
    expect(written[written.length - 1]).toEqual({ name: 'navigation', content: null });
    await expect(regions.navigate({ to: 'pricing' })).rejects.toThrow('no navigation');
    expect(() => regions.setNavigation({ routes: [{ id: 'x' }], navigate } as never)).toThrow(TypeError);
  });
});

describe('followUtterances', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  class Fake extends TypedEmitter<{ message: (entry: ConversationLogEntry) => void }> {
    send(dir: 'in' | 'out', message: Record<string, unknown>) {
      this.emit('message', { seq: 1, at: 0, dir, connection: 1, message } as unknown as ConversationLogEntry);
    }
  }

  it('freezes at the first word heard and releases after the answer', () => {
    const freeze = jest.fn();
    const release = jest.fn();
    const regions = { freeze, release } as unknown as ConversationRegions;
    const fake = new Fake();
    const stop = followUtterances(regions, fake);
    fake.send('in', { type: 'user_hearing', final: '', nonfinal: 'what' });
    fake.send('in', { type: 'user_hearing', final: 'what', nonfinal: ' is' });
    expect(freeze).toHaveBeenCalledTimes(1);
    // Omnio's output that the user talks over does not end the utterance.
    fake.send('in', { type: 'agent_output_cancel', output_index: 0 });
    expect(release).not.toHaveBeenCalled();
    fake.send('in', { type: 'user_hearing', final: '', nonfinal: '' });
    fake.send('in', { type: 'user_input', text: 'what is this', typed: false });
    fake.send('in', { type: 'agent_output_end', output_index: 1 });
    expect(release).toHaveBeenCalledTimes(1);
    fake.send('out', { type: 'user_text', text: 'and that?' });
    expect(freeze).toHaveBeenLastCalledWith(0);
    stop();
    fake.send('in', { type: 'user_hearing', final: '', nonfinal: 'hey' });
    expect(freeze).toHaveBeenCalledTimes(2);
  });
});

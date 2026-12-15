import { ConversationAppStateError, type ConversationAppStateOptions } from '@soniox/core';
import { AppStateManager } from '@soniox/core/realtime/interaction/app-state';

type Sent = [name: string, content: string | null];

function setup(options?: ConversationAppStateOptions) {
  const errors: ConversationAppStateError[] = [];
  const manager = new AppStateManager({
    on_error: (error) => errors.push(error as ConversationAppStateError),
    ...options,
  });
  const sent: Sent[] = [];
  const port = {
    accept: true,
    send: (name: string, content: string | null) => port.accept && !!sent.push([name, content]),
  };
  return { manager, sent, port, errors };
}

describe('ConversationAppStateManager', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('validation', () => {
    it('reports each invalid content once per connection, and keeps none of it', () => {
      const { manager, port, sent, errors } = setup();
      manager.attach(port);
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;

      for (let i = 0; i < 2; i++) {
        manager.set('bad name', 'x');
        manager.set('blank', '  \n');
        manager.set('long', 'é'.repeat(2001));
        manager.set('cyclic', cyclic);
      }

      expect(errors.map((e) => [e.stateName, e.reason, e.code])).toEqual([
        ['bad name', 'invalid_name', 'invalid_app_state'],
        ['blank', 'blank', 'invalid_app_state'],
        ['long', 'too_long', 'invalid_app_state'],
        ['cyclic', 'not_serializable', 'invalid_app_state'],
      ]);
      expect(errors[0]).toBeInstanceOf(ConversationAppStateError);
      expect(errors[0]!.message).toBe(
        'Invalid app state name "bad name": use 1 to 64 letters, digits, "_", "." or "-".'
      );
      expect(sent).toEqual([]);
      expect(manager.getSnapshot().rows).toEqual([]);

      manager.attach(port);
      manager.set('bad name', 'x');
      expect(errors).toHaveLength(5);
    });

    it('counts the limit in UTF-8 bytes', () => {
      const { manager, errors } = setup();
      manager.set('ok', 'é'.repeat(2000));
      manager.set('emoji', '😀'.repeat(1000));
      manager.set('over', `${'😀'.repeat(1000)}a`);

      expect(errors.map((e) => e.stateName)).toEqual(['over']);
      expect(manager.get('emoji')).toBe('😀'.repeat(1000));
    });

    it('keeps text as it is, sends objects and arrays as JSON, clears with null and ignores undefined', () => {
      const { manager } = setup();
      manager.set('a', 'text');
      manager.set('b', { id: 1 });
      manager.set('c', [1, 'x']);
      manager.set('d', 'here');
      manager.set('d', null);
      manager.set('a', undefined);

      expect(manager.get('a')).toBe('text');
      expect(manager.get('b')).toBe('{"id":1}');
      expect(manager.get('c')).toBe('[1,"x"]');
      expect(manager.get('d')).toBeNull();
      expect(manager.get('never')).toBeUndefined();
    });
  });

  describe('timing', () => {
    it('sends the first change at once, and the changes within 300 ms as one once the name holds still', () => {
      const { manager, port, sent } = setup();
      manager.attach(port);

      manager.set('field', 'a');
      expect(sent).toEqual([['field', 'a']]);

      jest.advanceTimersByTime(100);
      manager.set('field', 'ab');
      jest.advanceTimersByTime(100);
      manager.set('field', 'abc');
      jest.advanceTimersByTime(299);
      expect(sent).toHaveLength(1);
      jest.advanceTimersByTime(1);
      expect(sent).toEqual([
        ['field', 'a'],
        ['field', 'abc'],
      ]);

      // Quiet spell after that send: a change 2 s later goes out at once.
      jest.advanceTimersByTime(2000);
      manager.set('field', 'abcd');
      expect(sent.at(-1)).toEqual(['field', 'abcd']);
    });

    it('debounces each name on its own', () => {
      const { manager, port, sent } = setup();
      manager.attach(port);
      manager.set('a', '1');
      manager.set('a', '2');
      manager.set('b', '1');

      expect(sent).toEqual([
        ['a', '1'],
        ['b', '1'],
      ]);
    });

    it('sends a name that keeps changing at least every 1000 ms', () => {
      const { manager, port, sent } = setup();
      manager.attach(port);
      manager.set('slider', '0');
      for (let i = 1; i <= 25; i++) {
        jest.advanceTimersByTime(100);
        manager.set('slider', String(i));
      }

      // Sent at 0, then at 1100 (oldest waiting change at 100), then at 2100.
      expect(sent).toEqual([
        ['slider', '0'],
        ['slider', '10'],
        ['slider', '20'],
      ]);
      jest.advanceTimersByTime(300);
      expect(sent.at(-1)).toEqual(['slider', '25']);
    });

    it('does not send an unchanged content again', () => {
      const { manager, port, sent } = setup();
      manager.attach(port);
      manager.set('page', 'home');
      jest.advanceTimersByTime(1000);
      manager.set('page', 'home');
      manager.flush();

      expect(sent).toEqual([['page', 'home']]);
    });

    it('takes its timing from the options', () => {
      const { manager, port, sent } = setup({ debounce_ms: 50 });
      manager.attach(port);
      manager.set('a', '1');
      manager.set('a', '2');
      jest.advanceTimersByTime(50);

      expect(sent).toEqual([
        ['a', '1'],
        ['a', '2'],
      ]);
    });
  });

  describe('flush', () => {
    it('sends every waiting change at once and cancels the timers', () => {
      const { manager, port, sent } = setup();
      manager.attach(port);
      manager.set('a', '1');
      manager.set('a', '2');
      manager.set('b', '1');
      manager.set('b', '2');
      manager.flush();

      expect(sent).toEqual([
        ['a', '1'],
        ['b', '1'],
        ['a', '2'],
        ['b', '2'],
      ]);
      jest.advanceTimersByTime(5000);
      expect(sent).toHaveLength(4);
    });

    it('keeps changes made with no connection, and sends them on the flush after attach', () => {
      const { manager, port, sent } = setup();
      manager.set('page', 'home');
      manager.set('gone', null);
      manager.flush();
      expect(sent).toEqual([]);
      expect(manager.getSnapshot()).toEqual({
        rows: [
          { name: 'page', content: 'home', status: 'unsent' },
          { name: 'gone', content: null, status: 'sent' },
        ],
        live: false,
      });

      manager.attach(port);
      expect(sent).toEqual([]);
      manager.flush();
      // A name the interaction never had is not sent to clear it.
      expect(sent).toEqual([['page', 'home']]);
    });

    it('keeps a content the port could not send as unsent, for the next flush', () => {
      const { manager, port, sent } = setup();
      manager.attach(port);
      port.accept = false;
      manager.set('page', 'home');
      expect(manager.getSnapshot().rows[0]!.status).toBe('unsent');

      port.accept = true;
      manager.flush();
      expect(sent).toEqual([['page', 'home']]);
      expect(manager.getSnapshot().rows[0]!.status).toBe('sent');
    });

    it('sends nothing after detach', () => {
      const { manager, port, sent } = setup();
      manager.attach(port);
      manager.set('a', '1');
      manager.set('a', '2');
      manager.detach();
      jest.advanceTimersByTime(5000);
      manager.flush();

      expect(sent).toEqual([['a', '1']]);
      expect(manager.getSnapshot().live).toBe(false);
    });
  });

  describe('connections', () => {
    it('counts the names of initial_state as sent', () => {
      const { manager, port, sent } = setup();
      manager.set('page', 'home');
      manager.set('cart', '2 items');
      manager.attach(port, { initial_state: { page: 'home', cart: '1 item' } });
      manager.flush();

      expect(sent).toEqual([['cart', '2 items']]);
    });

    it('sends each cleared name again as null on a resumed interaction', () => {
      const { manager, port, sent } = setup();
      manager.set('page', 'home');
      manager.set('dialog', 'open');
      manager.set('dialog', null);
      manager.set('banner', 'x');
      manager.set('banner', null);

      manager.attach(port, { initial_state: { page: 'home', banner: null }, resumed: true });
      manager.flush();
      expect(sent).toEqual([['dialog', null]]);
    });

    it('does not clear names on a new interaction', () => {
      const { manager, port, sent } = setup();
      manager.set('dialog', 'open');
      manager.set('dialog', null);
      manager.attach(port, { initial_state: {} });
      manager.flush();

      expect(sent).toEqual([]);
    });

    it('sends the state again to a new connection', () => {
      const { manager, port, sent } = setup();
      manager.attach(port);
      manager.set('page', 'home');
      manager.detach();
      manager.attach(port);
      manager.flush();

      expect(sent).toEqual([
        ['page', 'home'],
        ['page', 'home'],
      ]);
    });

    it('gives the state for a new and for a resumed interaction', () => {
      const { manager } = setup();
      manager.set('page', 'home');
      manager.set('dialog', 'open');
      manager.set('dialog', null);

      expect(manager.toInitialState()).toEqual({ page: 'home' });
      expect(manager.toInitialState({ resume: false })).toEqual({ page: 'home' });
      expect(manager.toInitialState({ resume: true })).toEqual({ page: 'home', dialog: null });
    });
  });

  describe('state_rejected', () => {
    it('sends the name again after 1000 ms when rate_limited', () => {
      const { manager, port, sent, errors } = setup();
      manager.attach(port);
      manager.set('page', 'home');
      manager.handleRejected({ type: 'state_rejected', reason: 'rate_limited', name: 'page', message: 'Too fast.' });
      expect(manager.getSnapshot().rows[0]!.status).toBe('unsent');

      jest.advanceTimersByTime(999);
      expect(sent).toHaveLength(1);
      jest.advanceTimersByTime(1);
      expect(sent).toEqual([
        ['page', 'home'],
        ['page', 'home'],
      ]);
      expect(errors).toEqual([]);
    });

    it('does not send a rejected content again until it changes, and reports the rejection', () => {
      const { manager, port, sent, errors } = setup();
      manager.attach(port);
      manager.set('notes', 'big');
      manager.handleRejected({ type: 'state_rejected', reason: 'too_long', name: 'notes', message: 'Too long.' });

      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ stateName: 'notes', reason: 'too_long', code: 'app_state_rejected' });
      expect(errors[0]!.raw).toEqual({
        type: 'state_rejected',
        reason: 'too_long',
        name: 'notes',
        message: 'Too long.',
      });
      expect(manager.getSnapshot().rows).toEqual([
        { name: 'notes', content: 'big', status: 'rejected', reason: 'too_long' },
      ]);

      manager.flush();
      jest.advanceTimersByTime(5000);
      expect(sent).toEqual([['notes', 'big']]);

      manager.set('notes', 'small');
      expect(sent.at(-1)).toEqual(['notes', 'small']);
      expect(manager.getSnapshot().rows[0]!.status).toBe('sent');
    });

    it('forgets refusals on a new connection', () => {
      const { manager, port, sent } = setup();
      manager.attach(port);
      manager.set('extra', 'x');
      manager.handleRejected({ type: 'state_rejected', reason: 'too_many_names', name: 'extra', message: 'Full.' });
      manager.attach(port);
      manager.flush();

      expect(sent).toEqual([
        ['extra', 'x'],
        ['extra', 'x'],
      ]);
    });
  });

  describe('view', () => {
    it('notifies on change, with a new frozen snapshot', () => {
      const { manager, port } = setup();
      const listener = jest.fn();
      const unsubscribe = manager.subscribe(listener);
      const before = manager.getSnapshot();

      manager.attach(port);
      manager.set('page', 'home');
      const after = manager.getSnapshot();

      expect(listener).toHaveBeenCalled();
      expect(after).not.toBe(before);
      expect(Object.isFrozen(after)).toBe(true);
      expect(Object.isFrozen(after.rows)).toBe(true);
      expect(after).toEqual({ rows: [{ name: 'page', content: 'home', status: 'sent' }], live: true });
      expect(manager.getSnapshot()).toBe(after);

      unsubscribe();
      listener.mockClear();
      manager.set('page', 'cart');
      expect(listener).not.toHaveBeenCalled();
    });

    it('keeps the names in the order they were first set', () => {
      const { manager } = setup();
      manager.set('b', '1');
      manager.set('a', '1');
      manager.set('b', '2');

      expect(manager.getSnapshot().rows.map((r) => r.name)).toEqual(['b', 'a']);
    });
  });
});

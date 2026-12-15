import { OmnioForm, bindState, defineForm } from '../../../src/realtime/index.js';
import type { ConversationAppStateContent } from '../../../src/index.js';

const booking = defineForm({
  name: 'booking',
  fields: {
    email: { label: 'Email', type: 'email', required: true },
    phone: { label: 'Phone', type: 'phone' },
    birth: { label: 'Date of birth', type: 'date' },
    international: { label: 'International', type: 'boolean' },
  },
  repeat: {
    travelers: {
      label: 'Traveler',
      max: (v) => (Array.isArray(v.travelers) ? v.travelers.length : 0),
      fields: {
        first_name: { label: 'First name', required: true },
        last_name: { label: 'Last name', required: true },
      },
    },
  },
});

type Screen = {
  tab: string;
  contact: { email: string; phone: string };
  person: { born: Date | null };
  trip: { abroad: boolean };
  names: { firstName: string; lastName: string; type: string }[];
  by?: string;
};

const initial = (): Screen => ({
  tab: 'search',
  contact: { email: '', phone: '' },
  person: { born: null },
  trip: { abroad: true },
  names: [
    { firstName: '', lastName: '', type: 'adult' },
    { firstName: 'Ben', lastName: '', type: 'child' },
  ],
});

function setup(mutable = false) {
  let state = initial();
  const listeners = new Set<() => void>();
  const store = {
    get: () => state,
    set: (next: Screen) => {
      state = next;
      listeners.forEach((l) => l());
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  const binding = bindState(booking, store, {
    fields: {
      email: 'contact.email',
      phone: 'contact.phone',
      birth: {
        at: 'person.born',
        read: (d) => (d as Date).toISOString().slice(0, 10),
        write: (s) => new Date(`${String(s)}T00:00:00Z`),
      },
      international: { get: (s) => s.trip.abroad },
    },
    groups: { travelers: { at: 'names', fields: { first_name: 'firstName', last_name: 'lastName' }, extra: ['type'] } },
    empty: '',
    filled: (s) => ({ ...s, tab: 'travelers', by: 'omnio' }),
    errors: (s) => ({
      'contact.phone': s.contact.phone.length > 3 ? null : 'Too short',
      'names.1.lastName': 'Required',
    }),
    mutable,
  });
  const states = new Map<string, ConversationAppStateContent>();
  const form = new OmnioForm(booking, { bind: binding }, { setAppState: (n, c) => void states.set(n, c) });
  return { form, binding, states, state: () => state };
}

describe('bindState', () => {
  it('reads the form from nested, renamed and converted places, and keeps the same values until the state changes', () => {
    const { binding } = setup();
    const values = binding.get();
    expect(values).toEqual({
      email: null,
      phone: null,
      birth: null,
      international: true,
      travelers: [
        { type: 'adult', first_name: null, last_name: null },
        { type: 'child', first_name: 'Ben', last_name: null },
      ],
    });
    expect(binding.get()).toBe(values);
  });

  it('writes a fill back as a new state that keeps the rest, and runs `filled`', async () => {
    const { form, state } = setup();
    const before = state();
    const result = await form.fill({
      email: 'A@B.com',
      birth: '1990-05-02',
      travelers: [{ index: 1, first_name: 'Ana', last_name: 'Novak' }],
    });
    expect(result.rejected).toBeUndefined();
    const after = state();
    expect(after).not.toBe(before);
    expect(after.contact).toEqual({ email: 'a@b.com', phone: '' });
    expect(after.person.born?.toISOString()).toBe('1990-05-02T00:00:00.000Z');
    expect(after.names[0]).toEqual({ firstName: 'Ana', lastName: 'Novak', type: 'adult' });
    expect(after.names[1]).toBe(before.names[1]);
    expect(after.trip).toBe(before.trip);
    expect(after.tab).toBe('travelers');
    // A cleared field gets the app's empty value.
    await form.fill({ email: '' });
    expect(state().contact.email).toBe('');
  });

  it("names the app's messages for the form", () => {
    const { binding } = setup();
    expect(binding.errors?.()).toEqual({ phone: 'Too short', 'travelers.2.last_name': 'Required' });
  });

  it('writes into a state that is changed in place', async () => {
    const { form, state } = setup(true);
    const before = state();
    const names = before.names;
    await form.fill({ phone: '+386 41 222 333', travelers: [{ index: 2, last_name: 'Novak' }] });
    expect(state().contact.phone).toBe('+38641222333');
    expect(state().names).toBe(names);
    expect(names[1]).toMatchObject({ firstName: 'Ben', lastName: 'Novak' });
  });
});

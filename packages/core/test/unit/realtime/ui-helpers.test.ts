import {
  ConversationRegions,
  InteractionToolError,
  OmnioActions,
  OmnioForm,
  UiToolsError,
  closestOptions,
  defineForm,
  mergeUiTools,
} from '../../../src/realtime/index.js';
import type { ConversationAppStateContent, OmnioFormValues } from '../../../src/index.js';

const claim = defineForm({
  name: 'claim',
  label: 'Car accident claim',
  groups: { you: { label: 'About you' }, accident: { label: 'The accident' } },
  fields: {
    full_name: { label: 'Full name', required: true, group: 'you' },
    policy: { label: 'Policy number', format: 'AB-123456', required: true, group: 'you' },
    email: { label: 'Email', type: 'email', group: 'you' },
    date: { label: 'Date', type: 'date', required: true, group: 'accident' },
    cause: { label: 'Cause', type: 'select', options: ['rear-end', 'parking', 'other'], group: 'accident' },
    injured: { label: 'Was anyone hurt?', type: 'yes_no', group: 'accident' },
    injuries: { label: 'Injuries', type: 'longtext', enabled_by: 'injured', required: true, group: 'accident' },
    branch: { label: 'Branch', locked: 'Set by the account', group: 'you' },
  },
  repeat: {
    travelers: {
      label: 'Traveler',
      max: 3,
      same_person: ['first_name', 'last_name'],
      fields: { first_name: { label: 'First name', required: true }, last_name: { label: 'Last name' } },
    },
  },
  validate: {
    policy: (v) => {
      const s = String(v).toUpperCase();
      if (!/^[A-Z]{2}-\d{6}$/.test(s)) throw new Error('A policy number looks like AB-123456');
      return s;
    },
  },
});

function setup(initial: OmnioFormValues = {}) {
  const states = new Map<string, ConversationAppStateContent>();
  let values: OmnioFormValues = { ...initial };
  const listeners = new Set<() => void>();
  const writes: { patch: OmnioFormValues; by: string }[] = [];
  const bind = {
    get: () => values,
    set: (patch: OmnioFormValues, info: { by: string }) => {
      writes.push({ patch, by: info.by });
      values = { ...values, ...patch };
      listeners.forEach((l) => l());
    },
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    errors: () => ({}),
  };
  const form = new OmnioForm(claim, { bind }, { setAppState: (n, c) => states.set(n, c) });
  const userTypes = (patch: OmnioFormValues) => {
    values = { ...values, ...patch };
    listeners.forEach((l) => l());
  };
  return { form, states, writes, userTypes, values: () => values };
}

describe('OmnioForm', () => {
  it('fills many fields in one call, cleans them, and rejects with reasons', async () => {
    const { form, writes } = setup();
    const result = await form.fill({
      full_name: 'Ana Novak',
      policy: 'ab-123456',
      email: 'Ana @Example.com',
      date: '2026-2-30',
      cause: 'Parking',
      branch: 'X',
      nope: 1,
    });
    expect(result.saved).toEqual({
      full_name: 'Ana Novak',
      policy: 'AB-123456',
      email: 'ana@example.com',
      cause: 'parking',
    });
    expect(result.rejected).toEqual({
      date: '2026-2-30 is not a date',
      branch: 'Set by the account',
      nope: 'no such field',
    });
    expect(Object.keys(result.next ?? {})[0]).toBe('date');
    expect(result.next?.date).toMatch(/^Date · /);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.by).toBe('omnio');
  });

  it('opens a gated field in the same call', async () => {
    const { form } = setup();
    const r1 = await form.fill({ injuries: 'Whiplash' });
    expect(r1.rejected?.injuries).toMatch(/only when/);
    const r2 = await form.fill({ injuries: 'Whiplash', injured: true });
    expect(r2.saved).toEqual({ injured: true, injuries: 'Whiplash' });
  });

  it('opens a chain of gates in any order in one call, and closes the fields behind a gate that is no', async () => {
    const chain = defineForm({
      name: 'chain',
      fields: {
        name: { label: 'Hospital name', enabled_by: 'hospital' },
        hospital: { label: 'Went to a hospital?', type: 'yes_no', enabled_by: 'injured' },
        injured: { label: 'Was anyone hurt?', type: 'yes_no' },
      },
    });
    const form = new OmnioForm(chain, {}, { setAppState: () => undefined });
    const r1 = await form.fill({ name: 'UKC', hospital: true });
    expect(r1.rejected).toEqual({
      hospital: 'applies only when "Was anyone hurt?" is yes; set it too if the user said so',
      name: 'applies only when "Was anyone hurt?" and "Went to a hospital?" are yes; set them too if the user said so',
    });
    const r2 = await form.fill({ name: 'UKC', hospital: true, injured: true });
    expect(r2.saved).toEqual({ injured: true, hospital: true, name: 'UKC' });
    await form.fill({ injured: false });
    expect(Object.keys(form.look().fields)).toEqual(['injured']);
    expect(() =>
      defineForm({
        name: 'loop',
        fields: {
          a: { label: 'A', type: 'yes_no', enabled_by: 'b' },
          b: { label: 'B', type: 'yes_no', enabled_by: 'a' },
        },
      })
    ).toThrow('in a circle');
  });

  it('keeps what the user typed unless replace_user_values names it', async () => {
    const { form, userTypes, states } = setup();
    userTypes({ full_name: 'Ana Novak' });
    expect((states.get('form.claim') as any).typed_by_user).toEqual(['full_name']);
    const r1 = await form.fill({ full_name: 'Anna Novak' });
    expect(r1.rejected?.full_name).toMatch(/the user typed/);
    const r2 = await form.fill({ full_name: 'Anna Novak', replace_user_values: ['full_name'] });
    expect(r2.saved.full_name).toBe('Anna Novak');
    // An undo gives the user their value back, and keeps it theirs.
    await form.undo();
    expect((states.get('form.claim') as any).typed_by_user).toEqual(['full_name']);
    expect((await form.fill({ full_name: 'Anna Novak' })).rejected?.full_name).toMatch(/the user typed/);
    // A letter fix keeps it theirs too, and so does its undo.
    await form.fixLetters({ field: 'full_name', find: 'Novak', replace_with: 'Nowak' });
    expect((await form.fill({ full_name: 'Anna Nowak' })).rejected?.full_name).toMatch(/the user typed/);
    await form.undo();
    expect((await form.fill({ full_name: 'Anna Novak' })).rejected?.full_name).toMatch(/the user typed/);
  });

  it("keeps a typed value the user's through undo and a letter fix, also when the app tracks the typing", async () => {
    // As the insurance app does: the app marks a field typed when the user types it, and Omnio's when Omnio writes it.
    let values: OmnioFormValues = {};
    const byHand = new Set<string>();
    const states = new Map<string, ConversationAppStateContent>();
    const form = new OmnioForm(
      claim,
      {
        bind: {
          get: () => values,
          set: (patch, info) => {
            values = { ...values, ...patch };
            for (const key of Object.keys(patch)) {
              if (info?.by === 'user') byHand.add(key);
              else byHand.delete(key);
            }
          },
          typed_by_user: () => Array.from(byHand),
        },
      },
      { setAppState: (n, c) => states.set(n, c) }
    );
    form.set({ full_name: 'Ana Novak' });
    expect(byHand.has('full_name')).toBe(true);
    const typed = () => (states.get('form.claim') as any).typed_by_user;
    const refused = async (value: string) => (await form.fill({ full_name: value })).rejected?.full_name;
    expect(await refused('Bob')).toMatch(/the user typed/);
    expect((await form.fill({ full_name: 'Anna Novak', replace_user_values: ['full_name'] })).saved.full_name).toBe(
      'Anna Novak'
    );
    expect(byHand.has('full_name')).toBe(false);
    // The undo writes the user's value back as Omnio's, so the app forgets it was typed; the form keeps it the user's.
    await form.undo();
    expect(values.full_name).toBe('Ana Novak');
    expect(byHand.has('full_name')).toBe(false);
    expect(typed()).toEqual(['full_name']);
    expect(await refused('Bob')).toMatch(/the user typed "Ana Novak"/);
    // A letter fix of it keeps it the user's, and so does the undo of the fix.
    await form.fixLetters({ field: 'full_name', find: 'Novak', replace_with: 'Nowak' });
    expect(values.full_name).toBe('Ana Nowak');
    expect(await refused('Bob')).toMatch(/the user typed/);
    await form.undo();
    expect(values.full_name).toBe('Ana Novak');
    expect(await refused('Bob')).toMatch(/the user typed/);
    // Once Omnio replaces it at the user's word, it is Omnio's.
    await form.fill({ full_name: 'Bob', replace_user_values: ['full_name'] });
    expect(typed()).toBeUndefined();
    expect((await form.fill({ full_name: 'Carl' })).saved.full_name).toBe('Carl');
  });

  it('looks at a form in pages and groups, takes the keys it shows, and names the next fields', async () => {
    const { form, values } = setup();
    const overview = form.look();
    expect(overview.groups).toMatchObject({ you: expect.stringMatching(/needed/) });
    const you = form.look('you');
    expect(Object.keys(you.fields)).toEqual(expect.arrayContaining(['full_name', 'policy', 'branch']));
    expect(you.fields.policy).toMatch(/AB-123456.*required/);
    expect(() => form.look('nope')).toThrow(/you, accident/);
    const r = await form.fill({ values: { 'travelers.1.first_name': 'Ana', 'travelers.1.last_name': 'Novak' } });
    expect(r.saved).toEqual({ 'travelers.1.first_name': 'Ana', 'travelers.1.last_name': 'Novak' });
    expect(values().travelers).toEqual([{ first_name: 'Ana', last_name: 'Novak' }]);
    expect(Object.keys(form.nextFields(2))).toEqual(['full_name', 'policy']);
  });

  it('lists the actions with their arguments for the fixed tools, and names missing ones', async () => {
    const states = new Map<string, ConversationAppStateContent>();
    const actions = new OmnioActions({ setAppState: (n, c) => states.set(n, c), sendEvent: () => undefined });
    actions.define({
      name: 'confirm_step',
      description: 'Confirm a step.',
      params: { step: { type: 'integer', enum: [1, 2, 3] }, note: { type: 'string' } },
      required: ['step'],
      run: ({ step }) => ({ confirmed: step }),
    });
    expect(states.get('actions')).toEqual({ available: ['confirm_step(step: 1|2|3, note?: string)'] });
    await expect(actions.call('confirm_step', {})).rejects.toThrow(
      /missing step\. Call omnio_act with target "confirm_step" and args for confirm_step\(step: 1\|2\|3/
    );
    await expect(actions.call('confirm_step', { step: 2 })).resolves.toEqual({ confirmed: 2 });
    await expect(actions.call('confirm_step', { step: '3' })).resolves.toEqual({ confirmed: 3 });
    await expect(actions.call('confirm_step', { step: 4 })).rejects.toThrow('step must be one of 1|2|3, not 4');
  });

  it('guards the items of a repeating group by who they are', async () => {
    const { form, values } = setup();
    await form.fill({ travelers: [{ index: 1, first_name: 'Ana', last_name: 'Novak' }] });
    const r = await form.fill({
      travelers: [
        { index: 1, first_name: 'Ben' },
        { index: 2, first_name: 'Ben' },
      ],
    });
    expect(r.rejected?.['travelers.1']).toMatch(/Traveler 1 is Ana Novak/);
    expect(r.saved).toEqual({ 'travelers.2.first_name': 'Ben' });
    expect(values().travelers).toEqual([{ first_name: 'Ana', last_name: 'Novak' }, { first_name: 'Ben' }]);
    const over = await form.fill({ travelers: [{ index: 4, first_name: 'X' }] });
    expect(over.rejected?.['travelers.4']).toMatch(/use 1 to 3/);
    // A spelling fix is the same person, by fill or by letters.
    const fix = await form.fill({ travelers: [{ index: 1, last_name: 'Nowak' }] });
    expect(fix.rejected).toBeUndefined();
    const letters = await form.fixLetters({ field: 'travelers.1.first_name', find: 'Ana', replace_with: 'Benedikta' });
    expect(letters.value).toBe('Benedikta');
  });

  it('writes a status state in screen order, and undoes the last fill', async () => {
    const { form, states, values } = setup();
    await form.fill({ full_name: 'Ana' });
    await form.fill({ policy: 'AB-000001', date: '2026-03-04' });
    const state = states.get('form.claim') as any;
    expect(state.values).toEqual({ full_name: 'Ana', policy: 'AB-000001', date: '2026-03-04' });
    expect(state.needed).toEqual(['travelers.1.first_name']);
    expect(state.filled).toBe('3/7');
    await form.undo();
    expect(values().policy).toBeNull();
    expect(form.missing('you')).toEqual(['policy']);
  });

  it('fixes letters and spells the result', async () => {
    const { form } = setup();
    await form.fill({ full_name: 'Ana Novack' });
    const r = await form.fixLetters({ field: 'full_name', find: 'ck', replace_with: 'k' });
    expect(r).toEqual({ field: 'full_name', value: 'Ana Novak', spelled: 'A-n-a-space-N-o-v-a-k' });
  });

  it('gives spelled letters the case of the letters they replace', async () => {
    const { form } = setup();
    await form.fill({ full_name: 'Ana Novak' });
    expect((await form.fixLetters({ field: 'full_name', find: 'V', replace_with: 'W' })).value).toBe('Ana Nowak');
    expect((await form.fixLetters({ field: 'full_name', find: 'n', replace_with: 'H' })).value).toBe(
      'Ana Nowak'.replace('An', 'Ah')
    );
    // Mixed case is deliberate.
    expect((await form.fixLetters({ field: 'full_name', find: 'Ah', replace_with: 'McA' })).value).toBe('McAa Nowak');
  });

  it('takes true and false for a yes/no choice', async () => {
    const yesNo = defineForm({
      name: 'yn',
      fields: { towed: { label: 'Was the car towed?', type: 'select', options: ['yes', 'no'] } },
    });
    const values: OmnioFormValues = {};
    const form = new OmnioForm(
      yesNo,
      { get: () => values, set: (patch: OmnioFormValues) => void Object.assign(values, patch) },
      { setAppState: () => undefined }
    );
    expect((await form.fill({ towed: true })).saved).toEqual({ towed: 'yes' });
    expect((await form.fill({ towed: false })).saved).toEqual({ towed: 'no' });
  });

  it('names the closest options of a long list for a value that matches none', async () => {
    const countries = [
      ...Array.from({ length: 30 }, (_, i) => `Land ${String(i + 1)}`),
      'Slovakia',
      'Slovenia',
      'Spain',
    ];
    const trip = defineForm({
      name: 'trip',
      fields: { nationality: { label: 'Nationality', type: 'select', options: countries } },
    });
    const values: OmnioFormValues = {};
    const form = new OmnioForm(
      trip,
      { get: () => values, set: (patch: OmnioFormValues) => void Object.assign(values, patch) },
      { setAppState: () => undefined }
    );
    const result = await form.fill({ nationality: 'Slovenian' });
    expect(result.saved).toEqual({});
    expect(JSON.stringify(result.rejected)).toMatch(/closest of 33: Slovenia, Slovakia, /);
    expect(closestOptions(['France', 'Germany', 'Slovenia', 'Slovakia'], 'slovenian', 2)).toEqual([
      'Slovenia',
      'Slovakia',
    ]);
    expect(closestOptions(['United Kingdom', 'United States', 'Ukraine'], 'kingdom', 1)).toEqual(['United Kingdom']);
  });

  it('shows a field it saved without Omnio having seen its description', async () => {
    const { form } = setup();
    const first = await form.fill({ full_name: 'Ana', policy: 'AB-123456' });
    expect(first.check).toEqual({ policy: expect.stringContaining('AB-123456') });
    expect(first.check).not.toHaveProperty('full_name');
    // Once shown, not again.
    expect((await form.fill({ policy: 'AB-654321' })).check).toBeUndefined();
    // A look shows it too.
    const { form: looked } = setup();
    looked.look();
    expect((await looked.fill({ policy: 'AB-123456' })).check).toBeUndefined();
  });

  it('keeps a secret field from Omnio: only whether it is filled, never the value, and no fill or fix', async () => {
    const login = defineForm({
      name: 'login',
      fields: {
        user: { label: 'User' },
        pin: { label: 'PIN', secret: true, required: true },
      },
      repeat: { cards: { label: 'Card', fields: { number: { label: 'Card number', secret: true } } } },
    });
    const states = new Map<string, ConversationAppStateContent>();
    let values: OmnioFormValues = { user: 'ana', pin: '4321', cards: [{ number: '4111111111111111' }] };
    const form = new OmnioForm(
      login,
      { bind: { get: () => values, set: (patch) => void (values = { ...values, ...patch }) } },
      { setAppState: (n, c) => states.set(n, c) }
    );
    const everything = JSON.stringify([
      Array.from(states.values()),
      form.look(),
      form.lookField('pin'),
      form.lookField('cards.1.number'),
    ]);
    expect(everything).not.toContain('4321');
    expect(everything).not.toContain('4111');
    expect(form.lookField('pin')).toBe('PIN · required · secret: the user types it · filled');
    const result = await form.fill({ pin: '1111', cards: [{ index: 1, number: '5500' }], user: 'bo' });
    expect(result.saved).toEqual({ user: 'bo' });
    expect(result.rejected).toEqual({
      pin: '"PIN" is secret: ask the user to type it. You see only whether it is filled.',
      'cards.1.number': '"Card number" is secret: ask the user to type it. You see only whether it is filled.',
    });
    await expect(form.fixLetters({ field: 'pin', find: '4', replace_with: '5' })).rejects.toThrow('is secret');
    expect(values.pin).toBe('4321');
  });

  it('holds all fills while can_fill says no', async () => {
    const gated = defineForm({ ...claim, name: 'gated', can_fill: (v) => (v.full_name ? true : 'Ask the name first') });
    const form = new OmnioForm(gated, {}, { setAppState: () => undefined });
    await expect(form.fill({ policy: 'AB-123456' })).rejects.toThrow('Ask the name first');
  });
});

describe('OmnioActions', () => {
  it('runs the same function for a tap and a tool call, and tells Omnio about taps', async () => {
    const events: unknown[] = [];
    const states = new Map<string, unknown>();
    const actions = new OmnioActions({ setAppState: (n, c) => states.set(n, c), sendEvent: (_, e) => events.push(e) });
    const runs: string[] = [];
    let empty = true;
    const pay = actions.define({
      name: 'pay',
      label: 'Pay',
      description: 'Pay for the order.',
      confirm: true,
      available: () => (empty ? 'The order is empty' : true),
      run: (_args, { by }) => {
        runs.push(by);
        return { total: 12 };
      },
    });
    expect(states.get('actions')).toEqual({ unavailable: { pay: 'The order is empty' } });
    await expect(actions.call('pay', {})).rejects.toThrow('The order is empty');
    empty = false;
    actions.refresh();
    await expect(actions.call('pay', {})).rejects.toBeInstanceOf(InteractionToolError);
    await expect(actions.call('pay', { confirmed: true })).resolves.toEqual({ total: 12 });
    await pay.run();
    expect(runs).toEqual(['omnio', 'user']);
    expect(events).toEqual(['The user did "Pay".']);
  });

  it('checks the arguments of omnio_act, coerces what is safe, and names the right call', async () => {
    const runs: unknown[] = [];
    const actions = new OmnioActions({ setAppState: () => undefined, sendEvent: () => undefined });
    actions.define({
      name: 'add_items',
      description: 'Add items.',
      params: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              item: { type: 'string' },
              quantity: { type: 'integer' },
              size: { type: 'string', enum: ['normal', 'large'] },
            },
            required: ['item'],
            additionalProperties: false,
          },
        },
        ask_add_ons: { type: 'array', items: { type: 'string', enum: ['fries', 'sauces', 'drinks'] } },
        note: { type: 'string' },
      },
      required: ['items', 'ask_add_ons'],
      run: (args) => {
        runs.push(args);
        return 'added';
      },
    });
    // A number given as text and an option in another case become what the schema says.
    await expect(
      actions.call('add_items', { items: [{ item: '1', quantity: '2', size: 'Large' }], ask_add_ons: ['fries'] })
    ).resolves.toBe('added');
    expect(runs).toEqual([{ items: [{ item: '1', quantity: 2, size: 'large' }], ask_add_ons: ['fries'] }]);

    const error = (args: Record<string, unknown>) =>
      actions.call('add_items', args).then(
        () => 'ran',
        (e: Error) => e.message
      );
    expect(await error({ items: [{ item: '1' }] })).toBe(
      '"add_items" did not run: missing ask_add_ons. Call omnio_act with target "add_items" and args for ' +
        'add_items(items: list, ask_add_ons: list of fries|sauces|drinks, note?: string); omnio_look at the action ' +
        'shows the whole schema.'
    );
    const message = await error({
      items: [{ item: '1', size: 'huge', extra: 1 }, { quantity: 1.5 }],
      ask_add_ons: 'fries',
      dish: 'x',
    });
    expect(message).toContain('items[0].size must be one of normal|large, not "huge"');
    expect(message).toContain('items[0] has no "extra" (it takes item, quantity, size)');
    expect(message).toContain('items[1] needs item');
    expect(message).toContain('items[1].quantity must be a whole number');
    expect(message).toContain('ask_add_ons must be a list');
    expect(message).toContain('no argument "dish" (it takes items, ask_add_ons, note)');
    expect(runs).toHaveLength(1);
  });

  it('asks the confirm_action hook only for actions with confirm, and tells run that the user said yes', async () => {
    const confirm = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const actions = new OmnioActions({ setAppState: () => undefined, sendEvent: () => undefined, confirm });
    const infos: unknown[] = [];
    actions.define({
      name: 'submit',
      label: 'Submit',
      description: 'Submits the claim.',
      confirm: 'Submit the claim?',
      params: { note: { type: 'string' } },
      run: (args, info) => {
        infos.push({ args, info });
        return 'sent';
      },
    });
    actions.define({ name: 'next', description: 'Next step.', run: (_args, info) => infos.push({ info }) });
    await expect(actions.call('submit', { confirmed: true, note: 'x' })).rejects.toThrow('did not confirm "Submit"');
    expect(infos).toEqual([]);
    await expect(actions.call('submit', { confirmed: true, note: 'x' })).resolves.toBe('sent');
    expect(confirm).toHaveBeenLastCalledWith({
      kind: 'action',
      name: 'submit',
      label: 'Submit',
      question: 'Submit the claim?',
      description: 'Submits the claim.',
      args: { note: 'x' },
    });
    expect(infos[0]).toEqual({ args: { note: 'x' }, info: { by: 'omnio', confirmed: true } });
    await actions.call('next', { confirmed: true });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(infos[1]).toEqual({ info: { by: 'omnio' } });
    // With the hook, Omnio does not ask by voice first: the call goes straight to the hook.
    confirm.mockResolvedValueOnce(true);
    await expect(actions.call('submit', { note: 'y' })).resolves.toBe('sent');
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(actions.describe('submit').confirm).toMatch(/^on screen/);
  });

  it('keeps confirm a rule for Omnio without the hook', async () => {
    const actions = new OmnioActions({ setAppState: () => undefined, sendEvent: () => undefined });
    actions.define({ name: 'submit', description: 'Submits.', confirm: true, run: () => 'sent' });
    await expect(actions.call('submit', {})).rejects.toThrow('confirmed: true');
    expect(actions.describe('submit').confirm).toBe('ask the user first, then pass confirmed: true');
    await expect(actions.call('submit', { confirmed: true })).resolves.toBe('sent');
  });
});

describe('mergeUiTools', () => {
  const fn = (name: string) => ({ type: 'function', name, description: 'x', parameters: { type: 'object' } });
  it('appends the four UI tools, or those that allow names', () => {
    const merged = mergeUiTools([fn('omnio_look'), fn('omnio_act')], { tools: [fn('lookup') as any] });
    expect(merged.map((t: any) => t.name)).toEqual(['lookup', 'omnio_look', 'omnio_act']);
    expect(mergeUiTools([fn('omnio_show')], { allow: ['omnio_look', 'omnio_show'] })).toHaveLength(1);
    expect(() => mergeUiTools([fn('omnio_act')], { allow: ['omnio_look'] })).toThrow(
      'The UI tool "omnio_act" is not allowed: `allow_ui` of createGrant leaves it out'
    );
    expect(() => mergeUiTools([], { allow: ['omnio_*'] })).toThrow(
      '`allow_ui` names "omnio_*": it takes only the UI tools omnio_look, omnio_show, omnio_fill, omnio_act'
    );
  });
  it('refuses other tools, types, clashes and oversize', () => {
    expect(() => mergeUiTools([{ ...fn('omnio_look'), type: 'webhook' }])).toThrow(UiToolsError);
    expect(() => mergeUiTools([fn('drop_tables')])).toThrow(
      '"drop_tables" is not a UI tool: only the Omnio UI tools are accepted; define your own tools on the server'
    );
    expect(() => mergeUiTools([fn('omnio_x')])).toThrow(/"omnio_x" is not a UI tool/);
    expect(() => mergeUiTools([fn('omnio_look')], { tools: [fn('omnio_look') as any] })).toThrow(/name of another/);
    expect(() => mergeUiTools([fn('omnio_look')], { instructions: 'x'.repeat(32_000) })).toThrow(/limit/);
    // The API refuses a tool description over 1024 characters: say so before the interaction is created.
    expect(() => mergeUiTools([{ ...fn('omnio_look'), description: 'x'.repeat(1025) }])).toThrow(
      /1025 characters, more than the API's limit of 1024/
    );
  });
});

describe('ConversationRegions additions', () => {
  it('reveals an item that is not registered, and shows several targets', async () => {
    const shown: string[] = [];
    const regions = new ConversationRegions(
      {
        reveal: (id) => {
          if (id === 'closed') throw new Error('Step 2 cannot open yet.');
          regions.set(id, {
            label: `Card ${id}`,
            actions: { show: () => void shown.push(id), point: () => undefined },
          });
        },
      },
      { setAppState: () => undefined }
    );
    regions.set('a', { label: 'A', actions: { show: () => void shown.push('a'), point: () => undefined } });
    const one = await regions.act('show', { target: 'later' });
    expect(one.target.id).toBe('later');
    const many = await regions.act('show', { targets: ['a', 'later'], point: true });
    expect(many.targets?.map((t) => t.id)).toEqual(['a', 'later']);
    expect(shown).toEqual(['later', 'a']);
    const some = await regions.act('show', { targets: ['closed', 'a'] });
    expect(some.targets?.map((t) => t.id)).toEqual(['a']);
    expect(some.not_shown).toEqual({ closed: expect.stringContaining('not on screen now') });
    await expect(regions.act('show', { targets: ['closed'] })).rejects.toThrow('Step 2 cannot open yet.');
    regions.set('folded', {
      label: 'Folded',
      actions: {
        point: () => {
          throw new Error('Its step is closed.');
        },
      },
    });
    const partly = await regions.act('show', { targets: ['a', 'folded'], point: true });
    expect(partly.targets?.map((t) => t.id)).toEqual(['a']);
    expect(partly.not_shown).toEqual({ folded: 'Its step is closed.' });
    regions.stop();
  });

  /** Two steps of a form, of which one is open: to show or point at a field opens its step. */
  function steps(open: number, withReveal: boolean) {
    const opened: string[] = [];
    const pointed: string[] = [];
    const fields: Record<string, number> = { policy: 1, name: 1, make: 2, model: 2 };
    const go = (id: string) => {
      if (fields[id] === open) return;
      open = fields[id] as number;
      opened.push(id);
      for (const [other, step] of Object.entries(fields)) regions.report(other, step === open ? 1 : 0);
    };
    const reveal = jest.fn((id: string) => (id in fields ? go(id) : false));
    const regions = new ConversationRegions(withReveal ? { reveal } : {}, { setAppState: () => undefined });
    for (const [id, step] of Object.entries(fields)) {
      regions.set(id, {
        label: id,
        visible: step === open ? 1 : 0,
        actions: {
          show: () => go(id),
          point: () => {
            go(id);
            pointed.push(id);
          },
        },
      });
    }
    return { regions, reveal, opened, pointed };
  }

  it.each([true, false])(
    'stays where the user is when some of several targets are in view (reveal: %s)',
    async (has) => {
      const { regions, reveal, opened, pointed } = steps(2, has);
      const result = await regions.act('show', { targets: ['policy', 'make', 'model', 'nope'], point: true });
      expect(result.target.id).toBe('make');
      expect(result.targets?.map((t) => t.id)).toEqual(['make', 'model']);
      expect(result.not_shown).toEqual({
        policy: expect.stringContaining('show it on its own to go there'),
        nope: expect.stringContaining(has ? 'not on screen now' : 'No item "nope"'),
      });
      expect(pointed).toEqual(['make', 'model']);
      expect(opened).toEqual([]);
      expect(reveal).not.toHaveBeenCalled();
      regions.stop();
    }
  );

  it.each([true, false])('goes to the targets when none of them is in view (reveal: %s)', async (has) => {
    const { regions, reveal, opened, pointed } = steps(1, has);
    const result = await regions.act('show', { targets: ['make', 'model'], point: true });
    expect(opened).toEqual(['make']);
    expect(pointed).toEqual(['make', 'model']);
    expect(result.not_shown).toBeUndefined();
    expect(reveal.mock.calls.map(([id]) => id)).toEqual(has ? ['make'] : []);
    regions.stop();
  });

  it.each([{ target: 'policy' }, { targets: ['policy'] }])('goes to a single target out of view: %j', async (args) => {
    const { regions, reveal, opened, pointed } = steps(2, true);
    const result = await regions.act('show', { ...args, point: true });
    expect(result.target.id).toBe('policy');
    expect(reveal).toHaveBeenCalledWith('policy', []);
    expect(opened).toEqual(['policy']);
    expect(pointed).toEqual(['policy']);
    regions.stop();
  });

  it('refuses a place that cannot open, with the reason', async () => {
    const regions = new ConversationRegions({}, { setAppState: () => undefined });
    regions.setNavigation({
      routes: [{ id: 'pay', label: 'Payment', can_open: () => 'Choose the flights first' }],
      navigate: () => undefined,
    });
    await expect(regions.navigate({ to: 'pay' })).rejects.toThrow('Choose the flights first');
    regions.stop();
  });
});

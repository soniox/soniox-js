import { BrowserConversation, defineForm, type InteractionClientGrant } from '../../src';

const GRANT: InteractionClientGrant = {
  interaction_id: 'int-1',
  ws_url: 'wss://interactions.test/ws/int-1',
  temp_api_key: 'temp-key',
  expires_at: '2026-12-03T12:00:00Z',
};

type Internals = {
  lookupToolHandler(name: string): ((args: unknown, call?: unknown) => unknown) | undefined;
};

const signup = defineForm({
  name: 'signup',
  fields: {
    email: { label: 'Email', type: 'email', required: true },
    plan: { label: 'Plan', type: 'select', options: ['basic', 'pro'] },
  },
});

describe('BrowserConversation UI tools', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('gives the four UI tools and answers forms, actions and undo through them', async () => {
    const voice = new BrowserConversation({ get_grant: () => GRANT, watch_forms: false, regions: { watch: false } });
    const form = voice.form(signup);
    const runs: string[] = [];
    voice.action({
      name: 'add_to_cart',
      description: 'Add to the cart.',
      params: { dish: { type: 'string' } },
      run: ({ dish }, { by }) => {
        runs.push(`${String(dish)} by ${by}`);
        return { total: 3 };
      },
    });

    expect(voice.uiTools().map((t) => ('name' in t ? t.name : ''))).toEqual([
      'omnio_look',
      'omnio_show',
      'omnio_fill',
      'omnio_act',
    ]);

    const lookup = (name: string) => (voice as unknown as Internals).lookupToolHandler(name);
    await expect(lookup('omnio_fill')?.({ values: { email: 'A@B.co', plan: 'Pro' } })).resolves.toMatchObject({
      saved: { email: 'a@b.co', plan: 'pro' },
    });
    expect(form.values).toEqual({ email: 'a@b.co', plan: 'pro' });
    await expect(lookup('omnio_fill')?.({ undo: true })).resolves.toEqual({ restored: ['email', 'plan'] });
    await expect(lookup('omnio_act')?.({ target: 'add_to_cart', args: { dish: 'Pizza' } })).resolves.toEqual({
      total: 3,
    });
    expect(runs).toEqual(['Pizza by omnio']);
    // An action is no tool of its own.
    expect(lookup('add_to_cart')).toBeUndefined();
    await expect(lookup('omnio_act')?.({ target: 'add_to_cart', args: { dish: 3, size: 'L' } })).rejects.toThrow(
      '"add_to_cart" did not run: dish must be a string; no argument "size" (it takes dish).'
    );
    expect(lookup('add_to_cart')).toBeUndefined();
    expect(lookup('omnio_fill_signup')).toBeUndefined();
    voice.dispose();
  });

  it('gives the four tools when the page uses UI, on request, or never', () => {
    const bare = new BrowserConversation({ get_grant: () => GRANT });
    expect(bare.uiTools()).toEqual([]);
    bare.dispose();
    const always = new BrowserConversation({ get_grant: () => GRANT, ui_tools: true });
    expect(always.uiTools()).toHaveLength(4);
    document.body.innerHTML = '<form data-omnio-form="a"><input name="x"></form>';
    const never = new BrowserConversation({ get_grant: () => GRANT, ui_tools: false });
    expect(never.uiTools()).toEqual([]);
    const marked = new BrowserConversation({ get_grant: () => GRANT });
    expect(marked.uiTools()).toHaveLength(4);
    [always, never, marked].forEach((v) => v.dispose());
  });

  it("marks the presses of omnio_act as Omnio's", async () => {
    document.body.innerHTML = '<button data-omnio="Buy" data-omnio-action id="buy">Buy</button>';
    const voice = new BrowserConversation({ get_grant: () => GRANT, watch_forms: false, regions: { watch: false } });
    const seen: boolean[] = [];
    const button = document.getElementById('buy') as HTMLButtonElement;
    button.addEventListener('click', () => seen.push(voice.isOmnioAction()));
    voice.addRegion(button, { label: 'Buy', id: 'buy', kind: 'action' } as never);
    const lookup = (name: string) => (voice as unknown as Internals).lookupToolHandler(name);
    button.click();
    await lookup('omnio_act')?.({ target: 'buy' });
    expect(seen).toEqual([false, true]);
    voice.dispose();
  });

  it('asks confirm_action before Omnio presses a control or runs an action marked confirm', async () => {
    document.body.innerHTML = '<button id="pay">Pay</button><button id="next">Next</button>';
    const confirm = jest.fn().mockResolvedValue(true);
    const voice = new BrowserConversation({
      get_grant: () => GRANT,
      watch_forms: false,
      regions: { watch: false },
      confirm_action: confirm,
    });
    const pay = document.getElementById('pay') as HTMLButtonElement;
    const next = document.getElementById('next') as HTMLButtonElement;
    const clicks: string[] = [];
    pay.addEventListener('click', () => clicks.push('pay'));
    next.addEventListener('click', () => clicks.push('next'));
    voice.addRegion(pay, { label: 'Pay', id: 'pay', kind: 'action', confirm: true } as never);
    voice.addRegion(next, { label: 'Next', id: 'next', kind: 'action' } as never);
    voice.action({ name: 'submit', description: 'Submits.', confirm: true, run: () => 'sent' });
    const lookup = (name: string) => (voice as unknown as Internals).lookupToolHandler(name);
    await lookup('omnio_act')?.({ target: 'next' });
    expect(confirm).not.toHaveBeenCalled();
    await lookup('omnio_act')?.({ target: 'pay', confirmed: true });
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'control', name: 'pay' }));
    await expect(lookup('omnio_act')?.({ target: 'submit', confirmed: true })).resolves.toBe('sent');
    expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'action', name: 'submit' }));
    confirm.mockResolvedValueOnce(false);
    await expect(lookup('omnio_act')?.({ target: 'pay', confirmed: true })).rejects.toThrow('did not confirm');
    expect(clicks).toEqual(['next', 'pay']);
    // With the hook, the dialog is the only question: Omnio need not ask by voice and pass confirmed first.
    confirm.mockClear();
    await lookup('omnio_act')?.({ target: 'pay' });
    expect(confirm).toHaveBeenCalledTimes(1);
    await expect(lookup('omnio_act')?.({ target: 'submit' })).resolves.toBe('sent');
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(clicks).toEqual(['next', 'pay', 'pay']);
    expect(await lookup('omnio_look')?.({ target: 'pay' })).toEqual(
      expect.objectContaining({ id: 'pay', confirm: expect.stringMatching(/^on screen/) })
    );
    voice.dispose();
  });

  it('keeps confirm a rule for Omnio without the confirm_action hook', async () => {
    document.body.innerHTML = '<button id="pay">Pay</button>';
    const voice = new BrowserConversation({ get_grant: () => GRANT, watch_forms: false, regions: { watch: false } });
    const pay = document.getElementById('pay') as HTMLButtonElement;
    let clicks = 0;
    pay.addEventListener('click', () => clicks++);
    voice.addRegion(pay, { label: 'Pay', id: 'pay', kind: 'action', confirm: true } as never);
    voice.action({ name: 'submit', description: 'Submits.', confirm: true, run: () => 'sent' });
    const lookup = (name: string) => (voice as unknown as Internals).lookupToolHandler(name);
    await expect(lookup('omnio_act')?.({ target: 'pay' })).rejects.toThrow('confirmed: true');
    await expect(lookup('omnio_act')?.({ target: 'submit' })).rejects.toThrow('confirmed: true');
    expect(clicks).toBe(0);
    await lookup('omnio_act')?.({ target: 'pay', confirmed: true });
    expect(clicks).toBe(1);
    voice.dispose();
  });

  it('answers look, show, fill and act from the page', async () => {
    document.body.innerHTML = '<button data-omnio="Buy" data-omnio-action id="buy">Buy</button>';
    const voice = new BrowserConversation({
      get_grant: () => GRANT,
      watch_forms: false,
      regions: { watch: false },
    });
    const form = voice.form(signup);
    voice.action({
      name: 'add_to_cart',
      description: 'Add to the cart.',
      params: { dish: { type: 'string' } },
      run: () => ({ total: 3 }),
    });
    voice.regions.set('pricing', { label: 'Pricing', actions: { show: () => undefined } });
    voice.regions.setNavigation({ routes: [{ id: 'home', label: 'Home' }], navigate: () => undefined });
    const tools = voice.uiTools();
    expect(tools.map((t) => ('name' in t ? t.name : ''))).toEqual([
      'omnio_look',
      'omnio_show',
      'omnio_fill',
      'omnio_act',
    ]);

    const lookup = (name: string) => (voice as unknown as Internals).lookupToolHandler(name);
    expect(lookup('omnio_fill_signup')).toBeUndefined();
    const overview = (await lookup('omnio_look')?.({})) as Record<string, unknown>;
    expect(overview).toMatchObject({ places: { home: 'Home' }, actions: ['add_to_cart'] });
    expect(Object.keys(overview.forms as object)).toEqual(['signup']);
    const look = (await lookup('omnio_look')?.({ target: 'signup' })) as { fields: Record<string, string> };
    expect(look.fields.email).toMatch(/Email.*required/);
    expect(look.fields.plan).toMatch(/basic\|pro/);

    const filled = (await lookup('omnio_fill')?.({ target: 'signup', values: { email: 'A@B.co' } })) as Record<
      string,
      unknown
    >;
    expect(filled).toMatchObject({ saved: { email: 'a@b.co' } });
    expect(Object.keys(filled.next as object)).toEqual(['plan']);
    expect(form.values).toEqual({ email: 'a@b.co' });
    await expect(
      lookup('omnio_fill')?.({ target: 'signup', fix: { field: 'email', find: 'a@', replace_with: 'x@' } })
    ).resolves.toMatchObject({});
    expect(form.values.email).toBe('x@b.co');
    await lookup('omnio_fill')?.({ undo: true });
    await expect(lookup('omnio_act')?.({ target: 'add_to_cart', args: { dish: 'Pizza' } })).resolves.toEqual({
      total: 3,
    });
    await expect(lookup('omnio_act')?.({ target: 'nope' })).rejects.toThrow(/No action "nope"/);
    // The names the model tries, values of a field, and the arguments of an action.
    await expect(lookup('omnio_look')?.({ target: 'form.signup' })).resolves.toMatchObject({ form: 'signup' });
    await expect(lookup('omnio_look')?.({ target: 'form' })).resolves.toMatchObject({ form: 'signup' });
    await lookup('omnio_fill')?.({ values: { email: 'c@d.co' } });
    await expect(lookup('omnio_look')?.({ target: 'email' })).resolves.toEqual({
      field: 'signup.email',
      is: expect.stringContaining('= "c@d.co"'),
    });
    await expect(lookup('omnio_act')?.({ target: 'add_to_cart' })).resolves.toEqual({ total: 3 });
    voice.dispose();
  });

  it('takes omnio_show, omnio_fill and omnio_look calls by their rules, and says the right call otherwise', async () => {
    const voice = new BrowserConversation({ get_grant: () => GRANT, watch_forms: false, regions: { watch: false } });
    const form = voice.form(signup);
    const shown: string[] = [];
    const pointed: string[] = [];
    const focused: string[] = [];
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']) {
      voice.regions.set(id, {
        label: id.toUpperCase(),
        actions: {
          show: () => void shown.push(id),
          point: () => void pointed.push(id),
          focus: () => void focused.push(id),
        },
      });
    }
    const navigate = jest.fn();
    voice.regions.setNavigation({ routes: [{ id: 'home', label: 'Home' }], navigate });
    const lookup = (name: string) => (voice as unknown as Internals).lookupToolHandler(name)!;
    const show = lookup('omnio_show');

    // target is a place, targets the items.
    await show({ target: 'home' });
    expect(navigate).toHaveBeenCalledTimes(1);
    await show({ target: 'home', point: true, focus: true });
    expect(navigate).toHaveBeenCalledTimes(2);
    await expect(show({ targets: ['a'], point: true })).resolves.toMatchObject({ done: 'shown and pointed out' });
    expect(pointed).toEqual(['a']);
    // Forgiving where it does no harm: an item in target, a place alone in targets, a single id as a string.
    await expect(show({ target: 'b' })).resolves.toMatchObject({ target: { id: 'b' }, done: 'shown' });
    await show({ targets: ['home'] });
    expect(navigate).toHaveBeenCalledTimes(3);
    await expect(show({ targets: 'c' })).resolves.toMatchObject({ target: { id: 'c' } });
    // Both, or neither, is refused with the right call.
    await expect(show({ target: 'home', targets: ['a'] })).rejects.toThrow(
      'Use either target (a place to go to) or targets (a list of item IDs to show), not both.'
    );
    await expect(show({})).rejects.toThrow('Give target (a place ID) or targets (a list of item IDs');
    await expect(show({ targets: [] })).rejects.toThrow('Give target (a place ID) or targets');
    // focus takes one item.
    await expect(show({ targets: ['a', 'b'], focus: true })).rejects.toThrow('focus takes one item');
    await expect(show({ targets: ['d'], focus: true })).resolves.toMatchObject({ done: 'ready for input' });
    expect(focused).toEqual(['d']);
    // More than 8: the first 8, and the rest in not_shown, with the reason.
    const many = (await show({ targets: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'] })) as {
      not_shown?: Record<string, string>;
    };
    expect(many.not_shown).toMatchObject({
      i: 'only 8 items at once: show it in another call',
      j: 'only 8 items at once: show it in another call',
    });

    // omnio_fill: exactly one of values, fix or undo.
    const fill = lookup('omnio_fill');
    const one = 'Use exactly one of values, fix or undo.';
    await expect(fill({})).rejects.toThrow(one);
    await expect(fill({ values: {} })).rejects.toThrow(one);
    await expect(fill({ values: { email: 'a@b.co' }, undo: true })).rejects.toThrow(one);
    await expect(
      fill({ values: { email: 'a@b.co' }, fix: { field: 'email', find: 'a', replace_with: 'b' } })
    ).rejects.toThrow(one);
    await expect(fill({ undo: true, replace_user_values: ['email'] })).rejects.toThrow(
      'replace_user_values goes only with values.'
    );
    expect(form.values).toEqual({});
    // Values at the top level count as values.
    await expect(fill({ email: 'A@B.co' })).resolves.toMatchObject({ saved: { email: 'a@b.co' } });
    await expect(fill({ undo: true })).resolves.toMatchObject({ restored: ['email'] });

    // omnio_look: page is a whole number from 1.
    const look = lookup('omnio_look');
    await expect(look({ page: 0 })).rejects.toThrow('page is a whole number from 1, not 0.');
    await expect(look({ page: 1.5 })).rejects.toThrow('page is a whole number from 1');
    await expect(look({ page: 2 })).resolves.toBeDefined();
    voice.dispose();
  });

  it('looks at a field of a list that has the name of its form, such as travelers.1.nationality', async () => {
    const voice = new BrowserConversation({ get_grant: () => GRANT, watch_forms: false, regions: { watch: false } });
    voice.form(
      defineForm({
        name: 'travelers',
        fields: {},
        repeat: { travelers: { label: 'Traveler', fields: { nationality: { label: 'Nationality' } } } },
      }),
      { initial: { travelers: [{ nationality: 'Slovenia' }] } }
    );
    const lookup = (name: string) => (voice as unknown as Internals).lookupToolHandler(name);
    await expect(lookup('omnio_look')?.({ target: 'travelers.1.nationality' })).resolves.toEqual({
      field: 'travelers.1.nationality',
      is: expect.stringContaining('= "Slovenia"'),
    });
    voice.dispose();
  });
});

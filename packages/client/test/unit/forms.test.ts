import {
  BrowserConversation,
  ConversationForm,
  InteractionToolError,
  omnioFillTool,
  omnioLookTool,
  type InteractionClientGrant,
} from '../../src';
import { fitAppState, flattenErrors } from '../../src/forms/form';
import { matchOption, scanDom } from '../../src/forms/dom';

/** A tool handler, as the conversation calls it. */
type ConversationToolHandler = (args: unknown, call: unknown) => unknown;

const GRANT: InteractionClientGrant = {
  interaction_id: 'int-1',
  ws_url: 'wss://interactions.test/ws/int-1',
  temp_api_key: 'temp-key',
  expires_at: '2026-12-03T12:00:00Z',
};

const SIGNUP = `
  <label for="first">First name</label><input id="first" name="firstName" required>
  <label for="email">Email</label><input id="email" name="email" type="email">
  <label for="age">Age</label><input id="age" name="age" type="number">
  <label for="country">Country</label>
  <select id="country" name="country"><option value="">Choose…</option><option value="de">Germany</option><option value="si">Slovenia</option></select>
  <fieldset><legend>Plan</legend>
    <label><input type="radio" name="plan" value="free" checked> Free</label>
    <label><input type="radio" name="plan" value="pro"> Pro</label>
  </fieldset>
  <label><input type="checkbox" name="terms"> I accept the terms</label>
  <label for="notes">Notes</label><textarea id="notes" name="notes"></textarea>
  <label for="pw">Password</label><input id="pw" name="password" type="password">
  <label for="cc">Card</label><input id="cc" name="card" autocomplete="cc-number">
  <div data-omnio="off"><label for="secret">Secret</label><input id="secret" name="secret"></div>
  <input type="hidden" name="csrf" value="x">
  <button type="submit">Send</button>`;

function mount(html: string): HTMLFormElement {
  const form = document.createElement('form');
  form.innerHTML = html;
  document.body.appendChild(form);
  return form;
}

function create(): BrowserConversation {
  return new BrowserConversation({ get_grant: async () => GRANT });
}

/**
 * `omnio_fill` for one field, as `{ form?, field, value }`: answers `{ field, value }`, with `error` for a value that
 * the page set but flags, and throws for one it did not set.
 */
function fillHandler(voice: BrowserConversation): ConversationToolHandler {
  const lookup = voice.controller.toolHandlers as (name: string) => ConversationToolHandler | undefined;
  const handler = lookup(omnioFillTool.name);
  if (!handler) throw new Error('no omnio_fill handler');
  return async (args, call) => {
    const { form, field, value } = args as { form?: string; field: string; value: unknown };
    const result = (await handler({ ...(form && { target: form }), values: { [field]: value } }, call)) as {
      saved: Record<string, unknown>;
      rejected?: Record<string, string>;
    };
    const name = Object.keys(result.saved)[0];
    if (name === undefined) {
      throw new InteractionToolError(Object.values(result.rejected ?? {})[0] ?? `"${field}" was not saved`);
    }
    const problem = result.rejected?.[name];
    return { field: name, value: result.saved[name], ...(problem !== undefined && { error: problem }) };
  };
}

function appState(voice: BrowserConversation, name: string): { fields: Array<Record<string, unknown>> } | null {
  const text = voice.appState.get(name);
  return text ? JSON.parse(text) : null;
}

/** An input whose own `value` property is patched, as React does to track changes. */
function trackLikeReact(input: HTMLInputElement): string[] {
  const seen: string[] = [];
  let tracked = input.value;
  Object.defineProperty(input, 'value', {
    configurable: true,
    get() {
      return Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!.call(this);
    },
    set(v: string) {
      tracked = v; // React's tracker: an event whose value equals the tracked value is ignored
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(this, v);
    },
  });
  input.addEventListener('input', () => {
    if (input.value !== tracked) seen.push(input.value);
    tracked = input.value;
  });
  return seen;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('scanDom', () => {
  it('marks passwords, PINs, card numbers and codes by autocomplete, name or id, but not selects or look-alikes', () => {
    const fields = scanDom(
      mount(`
      <label for="a">Current</label><input id="a" name="a" autocomplete="current-password">
      <label for="b">New</label><input id="b" name="b" autocomplete="new-password">
      <label for="c">PIN</label><input id="c" name="pin" inputmode="numeric">
      <label for="d">Card</label><input id="d" name="cardNumber">
      <label for="e">CVC</label><input id="e" name="card_cvc">
      <label for="f">Code</label><input id="f" name="otp">
      <label for="g">Passport</label><input id="g" name="passport_number">
      <label for="h">Shipping</label><input id="h" name="shipping_pin_ok" type="checkbox">
      <label for="i">Plan</label><input id="i" role="combobox" autocomplete="new-password" readonly>
      <label for="j">Spin</label><input id="j" name="spin">
      <label for="k">Login</label><input id="k" name="user_password" type="text">`)
    );
    expect(fields.filter((f) => f.secret).map((f) => f.label)).toEqual([
      'Current',
      'New',
      'PIN',
      'Card',
      'CVC',
      'Code',
      'Login',
    ]);
  });

  it('keeps a password secret after a "show password" button makes it a text input', () => {
    const form = mount('<label for="p">Password</label><input id="p" type="password">');
    expect(scanDom(form)[0]!.secret).toBe(true);
    (form.querySelector('#p') as HTMLInputElement).type = 'text';
    expect(scanDom(form)[0]!.secret).toBe(true);
  });

  it('finds native fields with their labels, types and options, marks secrets, and skips hidden and off ones', () => {
    const fields = scanDom(mount(SIGNUP));
    expect(fields.map((f) => [f.name, f.label, f.type])).toEqual([
      ['firstName', 'First name', 'text'],
      ['email', 'Email', 'email'],
      ['age', 'Age', 'number'],
      ['country', 'Country', 'select'],
      ['plan', 'Plan', 'radio'],
      ['terms', 'I accept the terms', 'checkbox'],
      ['notes', 'Notes', 'textarea'],
      ['password', 'Password', 'password'],
      ['card', 'Card', 'text'],
    ]);
    expect(fields.filter((f) => f.secret).map((f) => f.name)).toEqual(['password', 'card']);
    expect(fields[0]!.required).toBe(true);
    expect(fields[3]!.options).toEqual([
      { value: '', label: 'Choose…' },
      { value: 'de', label: 'Germany' },
      { value: 'si', label: 'Slovenia' },
    ]);
    expect(fields[4]!.options).toEqual([
      { value: 'free', label: 'Free' },
      { value: 'pro', label: 'Pro' },
    ]);
  });

  it('reads ARIA widgets, datalists and data-omnio hints', () => {
    const fields = scanDom(
      mount(`
      <span id="size-l">Size</span><button type="button" role="combobox" aria-labelledby="size-l" aria-expanded="false">Medium</button>
      <input role="combobox" aria-label="City" value="">
      <label for="fruit">Fruit</label><input id="fruit" list="fruits"><datalist id="fruits"><option value="Apple"></option><option value="Pear"></option></datalist>
      <div role="switch" aria-checked="true" aria-label="Notify me"></div>
      <div contenteditable="true" aria-label="Bio"><p>Hi</p></div>
      <input name="x" data-omnio-id="coupon" data-omnio="Coupon code" data-omnio-options='["A1","B2"]'>`)
    );
    expect(fields.map((f) => [f.kind, f.name, f.label, f.type])).toEqual([
      ['combobox-button', 'Size', 'Size', 'select'],
      ['combobox-input', 'City', 'City', 'select'],
      ['text', 'fruit', 'Fruit', 'text'],
      ['aria-checkbox', 'Notify me', 'Notify me', 'checkbox'],
      ['richtext', 'Bio', 'Bio', 'richtext'],
      ['text', 'coupon', 'Coupon code', 'text'],
    ]);
    expect(fields[2]!.options).toEqual([
      { value: 'Apple', label: 'Apple' },
      { value: 'Pear', label: 'Pear' },
    ]);
    expect(fields[5]!.options).toEqual([
      { value: 'A1', label: 'A1' },
      { value: 'B2', label: 'B2' },
    ]);
  });

  it('keeps inputs that set autocomplete="new-password" to block autofill, such as antd selects', () => {
    const fields = scanDom(mount('<input role="combobox" aria-label="City" readonly autocomplete="new-password">'));
    expect(fields.map((f) => f.kind)).toEqual(['combobox-button']);
  });
});

describe('BrowserConversation.connectForm', () => {
  it('publishes the fields as app state form.<name>', () => {
    const voice = create();
    const form = voice.connectForm(mount(SIGNUP), { name: 'signup', description: 'Sign-up form' });
    expect(form.appStateName).toBe('form.signup');
    expect(voice.forms.get('signup')).toBe(form);
    const state = appState(voice, 'form.signup')!;
    expect(state).toMatchObject({ description: 'Sign-up form' });
    expect(state.fields.map((f) => f['name'])).toEqual([
      'firstName',
      'email',
      'age',
      'country',
      'plan',
      'terms',
      'notes',
      'password',
      'card',
    ]);
    expect(state.fields[0]).toEqual({
      name: 'firstName',
      label: 'First name',
      type: 'text',
      required: true,
      value: '',
    });
    expect(state.fields[4]).toMatchObject({ name: 'plan', value: 'free' });
  });

  it('fills native fields through the tool, so that frameworks see the input', async () => {
    const voice = create();
    const root = mount(SIGNUP);
    const seen = trackLikeReact(root.querySelector<HTMLInputElement>('#first')!);
    const changes: string[] = [];
    root.addEventListener('change', (e) => changes.push((e.target as HTMLInputElement).name));
    const blurs: string[] = [];
    root.addEventListener('focusout', (e) => blurs.push((e.target as HTMLInputElement).name));
    voice.connectForm(root, { name: 'signup' });
    const fill = fillHandler(voice);
    const call = {} as Parameters<ConversationToolHandler>[1];

    await expect(fill({ field: 'firstName', value: 'Ana' }, call)).resolves.toEqual({
      field: 'firstName',
      value: 'Ana',
    });
    expect(seen).toEqual(['Ana']);
    await expect(fill({ field: 'Country', value: 'Slovenia' }, call)).resolves.toEqual({
      field: 'country',
      value: 'si',
    });
    await expect(fill({ field: 'plan', value: 'Pro' }, call)).resolves.toEqual({ field: 'plan', value: 'pro' });
    await expect(fill({ field: 'terms', value: 'yes' }, call)).resolves.toEqual({ field: 'terms', value: true });
    await expect(fill({ field: 'age', value: 34 }, call)).resolves.toEqual({ field: 'age', value: '34' });
    await expect(fill({ field: 'notes', value: 'hello' }, call)).resolves.toEqual({ field: 'notes', value: 'hello' });

    expect(changes).toEqual(expect.arrayContaining(['firstName', 'country', 'plan', 'terms', 'age', 'notes']));
    expect(blurs).toEqual(expect.arrayContaining(['firstName', 'country']));
    const state = appState(voice, 'form.signup')!;
    expect(Object.fromEntries(state.fields.map((f) => [f['name'], f['value']]))).toEqual({
      firstName: 'Ana',
      email: '',
      age: '34',
      country: 'si',
      plan: 'pro',
      terms: true,
      notes: 'hello',
    });
  });

  it('fails with a message for Omnio on an unknown field or option, or a value that does not hold', async () => {
    const voice = create();
    const root = mount(SIGNUP);
    // A field that the app resets on input, as a form library with a mask might.
    const email = root.querySelector<HTMLInputElement>('#email')!;
    email.addEventListener('input', () => {
      email.value = '';
    });
    voice.connectForm(root, { name: 'signup' });
    const fill = fillHandler(voice);
    const call = {} as Parameters<ConversationToolHandler>[1];

    await expect(fill({ field: 'phone', value: '1' }, call)).rejects.toThrow(
      new InteractionToolError(
        'The form "signup" has no field "phone". Fields: firstName, email, age, country, plan, terms, notes, password, card.'
      )
    );
    await expect(fill({ field: 'country', value: 'France' }, call)).rejects.toThrow(
      new InteractionToolError('"Country" has no option "France". Options: Choose…, Germany, Slovenia.')
    );
    await expect(fill({ field: 'email', value: 'a@b.co' }, call)).rejects.toThrow(
      new InteractionToolError('"Email" did not take the value "a@b.co": it shows "".')
    );
    await expect(fill({ field: 'password', value: 'x' }, call)).rejects.toThrow(
      new InteractionToolError('"Password" is secret: ask the user to type it. You see only whether it is filled.')
    );
  });

  it('shows Omnio a secret field and whether it is filled, never its value', async () => {
    const voice = create();
    const root = mount(SIGNUP);
    voice.connectForm(root, { name: 'signup' });
    const pw = root.querySelector<HTMLInputElement>('#pw')!;
    const look = voice.controller.toolHandlers as (name: string) => ConversationToolHandler | undefined;
    const call = {} as Parameters<ConversationToolHandler>[1];
    const field = () => appState(voice, 'form.signup')!.fields.find((f) => f['name'] === 'password');
    expect(field()).toEqual({ name: 'password', label: 'Password', type: 'password', secret: true, filled: false });

    pw.value = 'hunter22';
    pw.dispatchEvent(new Event('input', { bubbles: true }));
    voice.forms.get('signup')!.refresh();
    expect(field()).toEqual({ name: 'password', label: 'Password', type: 'password', secret: true, filled: true });
    expect(JSON.stringify(appState(voice, 'form.signup'))).not.toContain('hunter22');

    const one = await look(omnioLookTool.name)!({ target: 'signup.password' }, call);
    expect(one).toEqual({
      field: 'signup.password',
      label: 'Password',
      type: 'password',
      secret: 'the user types it; you never see or fill it',
      filled: true,
    });
    const all = (await look(omnioLookTool.name)!({ target: 'signup' }, call)) as { fields: Record<string, string> };
    expect(all.fields['password']).toBe('Password · password · secret: the user types it · filled');
    expect(JSON.stringify(all)).not.toContain('hunter22');
  });

  it('names the closest options of a long list for a value that matches none', async () => {
    const voice = create();
    const countries = ['Slovakia', 'Slovenia', 'Spain', 'Sweden', 'Switzerland'];
    const others = Array.from({ length: 30 }, (_, i) => `Country ${String(i + 1)}`);
    const options = [...others, ...countries].map((c) => `<option>${c}</option>`).join('');
    voice.connectForm(
      mount(`<label for="n">Nationality</label><select id="n" name="nationality">${options}</select>`),
      {
        name: 'trip',
      }
    );
    const call = {} as Parameters<ConversationToolHandler>[1];
    await expect(fillHandler(voice)({ field: 'nationality', value: 'Slovenian' }, call)).rejects.toThrow(
      /^"Nationality" has no option "Slovenian"\. Closest of its 35 options: Slovenia, Slovakia, /
    );
  });

  it('takes any text in a tags input, and leaves no typed text behind in a list that has no such option', async () => {
    const voice = create();
    const root = mount(`
      <div><div><span id="chips"></span><input role="combobox" aria-label="Tags" id="tags"></div></div>
      <div><div><input role="combobox" aria-label="City" id="city"></div></div>`);
    const tags = root.querySelector<HTMLInputElement>('#tags')!;
    tags.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !tags.value) return;
      const chip = document.createElement('span');
      chip.textContent = tags.value;
      root.querySelector('#chips')!.appendChild(chip);
      tags.value = '';
    });
    voice.connectForm(root, { name: 'kw', timings: { open_ms: 20, load_ms: 20, settle_ms: 0, validate_ms: 0 } });
    const handler = (voice.controller.toolHandlers as (n: string) => ConversationToolHandler)(omnioFillTool.name);
    const call = {} as Parameters<ConversationToolHandler>[1];
    const result = (await handler({ values: { Tags: 'hello', City: 'Atlantis' } }, call)) as {
      saved: Record<string, unknown>;
      rejected?: Record<string, string>;
    };
    expect(root.querySelector('#chips')!.textContent).toBe('hello');
    expect(Object.keys(result.saved)).toContain('tags');
    expect(result.rejected?.city).toMatch(/has no option "Atlantis"/);
    expect(root.querySelector<HTMLInputElement>('#city')!.value).toBe('');
  });

  it('applies overrides and declared fields', async () => {
    const voice = create();
    const root = mount(SIGNUP);
    let promo = '';
    const setTerms = jest.fn();
    voice.connectForm(root, {
      name: 'signup',
      fields: {
        notes: { skip: true },
        age: { label: 'Your age', description: 'In years' },
        terms: { set: setTerms, get: () => 'custom' },
      },
      extra: [{ name: 'promo', label: 'Promo code', get: () => promo, set: (v) => void (promo = String(v)) }],
    });
    const state = appState(voice, 'form.signup')!;
    const byName = Object.fromEntries(state.fields.map((f) => [f['name'], f]));
    expect(byName['notes']).toBeUndefined();
    expect(byName['age']).toMatchObject({ label: 'Your age', description: 'In years' });
    expect(byName['terms']).toMatchObject({ value: 'custom' });
    expect(byName['promo']).toEqual({ name: 'promo', label: 'Promo code', type: 'text', value: '' });

    const fill = fillHandler(voice);
    const call = {} as Parameters<ConversationToolHandler>[1];
    await expect(fill({ field: 'Promo code', value: 'XMAS' }, call)).resolves.toEqual({
      field: 'promo',
      value: 'XMAS',
    });
    await fill({ field: 'terms', value: true }, call);
    expect(setTerms).toHaveBeenCalledWith(true);
    expect(root.querySelector<HTMLInputElement>('[name=terms]')!.checked).toBe(false);
  });

  it('updates the app state after input and after fields appear', async () => {
    const voice = create();
    const root = mount(SIGNUP);
    voice.connectForm(root, { name: 'signup', debounce_ms: 0 });
    const first = root.querySelector<HTMLInputElement>('#first')!;
    first.value = 'Bo';
    first.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 10));
    expect(appState(voice, 'form.signup')!.fields[0]).toMatchObject({ value: 'Bo' });

    root.insertAdjacentHTML('beforeend', '<label for="phone">Phone</label><input id="phone" name="phone" type="tel">');
    await new Promise((r) => setTimeout(r, 10));
    expect(appState(voice, 'form.signup')!.fields.map((f) => f['name'])).toContain('phone');
  });

  it('shows the validation message of a field that the page marks invalid', () => {
    const voice = create();
    voice.connectForm(
      mount(
        '<label for="e">Email</label><input id="e" name="email" aria-invalid="true" aria-describedby="e-err"><p id="e-err">Enter a valid email</p>'
      ),
      { name: 'f' }
    );
    expect(appState(voice, 'form.f')!.fields[0]).toMatchObject({ error: 'Enter a valid email' });
  });

  it('reads validation messages from the errors option, and keeps errors of no field for the form', () => {
    const voice = create();
    const errors: Record<string, unknown> = {
      email: { type: 'pattern', message: 'Enter a valid email', ref: {} },
      firstName: { type: 'required', message: '' },
      root: { server: { type: 'server', message: 'The email is taken' } },
    };
    voice.connectForm(mount(SIGNUP), { name: 'signup', errors: () => errors });
    const state = appState(voice, 'form.signup')! as { fields: Array<Record<string, unknown>>; errors?: string[] };
    expect(state.fields.find((f) => f['name'] === 'email')).toMatchObject({ error: 'Enter a valid email' });
    expect(state.fields.find((f) => f['name'] === 'firstName')).toMatchObject({ error: 'required' });
    expect(state.errors).toEqual(['The email is taken']);
  });

  it('looks at the errors again after a submit, for validation that ends later', async () => {
    jest.useFakeTimers();
    try {
      const voice = create();
      const root = mount(SIGNUP);
      let errors: Record<string, string> = {};
      voice.connectForm(root, { name: 'signup', errors: () => errors });
      root.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      jest.advanceTimersByTime(200);
      errors = { email: 'The email is taken' }; // the server answered, with no change of the page
      jest.advanceTimersByTime(400);
      expect(appState(voice, 'form.signup')!.fields.find((f) => f['name'] === 'email')).toMatchObject({
        error: 'The email is taken',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('lets a field override read its own validation message', () => {
    const voice = create();
    voice.connectForm(mount(SIGNUP), {
      name: 'signup',
      errors: () => ({ email: 'from the map' }),
      fields: { email: { error: () => 'from the override' } },
      extra: [{ name: 'promo', get: () => '', set: () => undefined, error: () => 'Unknown code' }],
    });
    const fields = appState(voice, 'form.signup')!.fields;
    expect(fields.find((f) => f['name'] === 'email')).toMatchObject({ error: 'from the override' });
    expect(fields.find((f) => f['name'] === 'promo')).toMatchObject({ error: 'Unknown code' });
  });

  it('waits for validation after a fill, so that the result carries the message', async () => {
    const voice = create();
    const root = mount(SIGNUP);
    const email = root.querySelector<HTMLInputElement>('#email')!;
    let message = '';
    // validation that lands later than the first read, as a server check does
    email.addEventListener('change', () => setTimeout(() => (message = 'This email is taken'), 120));
    voice.connectForm(root, { name: 'signup', errors: () => ({ email: message }) });
    const result = await fillHandler(voice)({ field: 'email', value: 'bo@example.com' }, {});
    expect(result).toEqual({ field: 'email', value: 'bo@example.com', error: 'This email is taken' });
  });

  it('answers a valid fill after validate_ms', async () => {
    const voice = create();
    voice.connectForm(mount(SIGNUP), { name: 'signup', timings: { validate_ms: 60 } });
    const started = Date.now();
    const result = await fillHandler(voice)({ field: 'notes', value: 'hi' }, {});
    expect(result).toEqual({ field: 'notes', value: 'hi' });
    expect(Date.now() - started).toBeGreaterThanOrEqual(55);
    expect(Date.now() - started).toBeLessThan(250);
  });

  it('reads data-omnio-description and data-omnio-error', () => {
    const voice = create();
    const root = mount(`
      <label for="e">Email</label><input id="e" name="email" data-omnio-description="Work email only" data-omnio-error="e-err">
      <p id="e-err">Enter a valid email</p>
      <label for="c">Code</label><input id="c" name="code" data-omnio-error="c-err">
      <p id="c-err" style="display:none">Wrong code</p>
      <fieldset data-omnio-description="Billed monthly"><legend>Plan</legend>
        <label><input type="radio" name="plan" value="free"> Free</label>
      </fieldset>`);
    root.dataset['omnioDescription'] = 'Sign-up form';
    voice.connectForm(root, { name: 'f' });
    const state = appState(voice, 'form.f') as { description?: string; fields: Array<Record<string, unknown>> };
    expect(state.description).toBe('Sign-up form');
    expect(state.fields[0]).toMatchObject({ description: 'Work email only', error: 'Enter a valid email' });
    expect(state.fields[1]).not.toHaveProperty('error'); // the message element is hidden
    expect(state.fields[2]).toMatchObject({ name: 'plan', description: 'Billed monthly' });
  });

  it('connects forms with data-omnio-form from start() until dispose()', async () => {
    jest.useFakeTimers();
    try {
      const voice = new BrowserConversation({ get_grant: () => new Promise<InteractionClientGrant>(() => {}) });
      const warnings: Error[] = [];
      voice.on('warning', (e) => warnings.push(e));
      const first = mount(SIGNUP);
      first.dataset['omnioForm'] = 'signup';
      expect(voice.forms.size).toBe(0); // nothing before start()
      void voice.start({ microphone: false }).catch(() => undefined);
      expect([...voice.forms.keys()]).toEqual(['signup']);
      expect(appState(voice, 'form.signup')).not.toBeNull();

      const second = mount(SIGNUP);
      second.dataset['omnioForm'] = 'billing';
      const taken = mount(SIGNUP);
      taken.dataset['omnioForm'] = 'signup';
      await jest.advanceTimersByTimeAsync(150);
      expect([...voice.forms.keys()]).toEqual(['signup', 'billing']);
      expect(warnings.map((w) => w.message)).toEqual(['A form named "signup" is already connected']);

      first.remove();
      await jest.advanceTimersByTimeAsync(150);
      expect([...voice.forms.keys()]).toEqual(['billing', 'signup']); // the other "signup" takes the name
      voice.dispose();
      expect(voice.forms.size).toBe(0);
      expect(warnings).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves data-omnio-form alone with watch_forms: false', () => {
    const voice = new BrowserConversation({
      get_grant: () => new Promise<InteractionClientGrant>(() => {}),
      watch_forms: false,
    });
    mount(SIGNUP).dataset['omnioForm'] = 'signup';
    void voice.start({ microphone: false }).catch(() => undefined);
    expect(voice.forms.size).toBe(0);
    voice.dispose();
  });

  it('names the form when several are open, and lets an own handler win', async () => {
    const own = jest.fn(() => 'mine');
    const voice = create();
    voice.connectForm(mount(SIGNUP), { name: 'a' });
    voice.connectForm(mount(SIGNUP), { name: 'b' });
    const fill = fillHandler(voice);
    const call = {} as Parameters<ConversationToolHandler>[1];
    await expect(fill({ field: 'firstName', value: 'X' }, call)).rejects.toThrow(
      new InteractionToolError('Name the form: a, b.')
    );
    await expect(fill({ form: 'b', field: 'firstName', value: 'X' }, call)).resolves.toEqual({
      field: 'firstName',
      value: 'X',
    });
    expect(document.querySelectorAll<HTMLInputElement>('#first')[1]!.value).toBe('X');

    const lookup = voice.controller.toolHandlers as (n: string) => ConversationToolHandler;
    await expect(lookup(omnioFillTool.name)({ target: 'a', undo: true }, call)).rejects.toThrow('Nothing to undo.');
    await expect(lookup(omnioFillTool.name)({ target: 'c', values: { x: 1 } }, call)).rejects.toThrow(
      'No form "c" is open. Forms: a, b.'
    );

    voice.toolHandlers = { omnio_fill: own };
    expect(voice.toolHandlers).toEqual({ omnio_fill: own });
    expect((voice.controller.toolHandlers as (n: string) => unknown)(omnioFillTool.name)).toBe(own);
  });

  it("keeps what the user typed, undoes Omnio's last fill, and fixes letters of a page form", async () => {
    const voice = create();
    const form = mount(SIGNUP);
    voice.connectForm(form, { name: 'signup', debounce_ms: 0 });
    const lookup = voice.controller.toolHandlers as (n: string) => ConversationToolHandler;
    const fill = (args: Record<string, unknown>) => lookup(omnioFillTool.name)({ target: 'signup', ...args }, {});
    const seen = async () => {
      await new Promise((r) => setTimeout(r, 10));
      return appState(voice, 'form.signup')!.fields.find((f) => f['name'] === 'firstName');
    };
    const first = form.querySelector('#first') as HTMLInputElement;
    const email = form.querySelector('#email') as HTMLInputElement;

    // The user types a name: a trusted input event, as a real key press gives (jsdom cannot dispatch one).
    first.value = 'Ana';
    const connected = voice.forms.get('signup') as unknown as { onEvent(e: Partial<Event>): void };
    connected.onEvent({ type: 'input', isTrusted: true, target: first });
    await expect(fill({ values: { firstName: 'Anna', email: 'a@b.si' } })).resolves.toEqual({
      saved: { email: 'a@b.si' },
      rejected: {
        firstName: 'the user typed "Ana"; keep it, or pass replace_user_values if the user asked to change it',
      },
    });
    expect(first.value).toBe('Ana');
    expect(voice.forms.get('signup')!.fields[0]).toMatchObject({ name: 'firstName', typed_by_user: true });
    await expect(fill({ values: { firstName: 'Anna' }, replace_user_values: ['firstName'] })).resolves.toEqual({
      saved: { firstName: 'Anna' },
    });

    // Undo takes back the last fill, then the one before. The user's value is back, and is kept again.
    await expect(fill({ undo: true })).resolves.toEqual({ restored: ['firstName'] });
    expect(first.value).toBe('Ana');
    expect(voice.forms.get('signup')!.fields[0]).toMatchObject({ typed_by_user: true });
    // Omnio sees it at once, in the app state.
    expect(await seen()).toMatchObject({ typed_by_user: true });
    await expect(fill({ values: { firstName: 'Bob' } })).resolves.toMatchObject({
      rejected: { firstName: expect.stringContaining('the user typed "Ana"') },
    });
    await expect(fill({ undo: true })).resolves.toEqual({ restored: ['email'] });
    expect(email.value).toBe('');

    // A letter fix keeps the case, and can be undone too.
    await expect(fill({ fix: { field: 'firstName', find: 'n', replace_with: 'm' } })).resolves.toEqual({
      field: 'firstName',
      value: 'Ama',
      spelled: 'A-m-a',
    });
    // A letter fix of the user's value keeps it the user's; so does its undo.
    expect(voice.forms.get('signup')!.fields[0]).toMatchObject({ typed_by_user: true });
    expect(await seen()).toMatchObject({ value: 'Ama', typed_by_user: true });
    await fill({ undo: true });
    expect(first.value).toBe('Ana');
    expect(await seen()).toMatchObject({ value: 'Ana', typed_by_user: true });
    await expect(fill({ values: { firstName: 'Bob' } })).resolves.toMatchObject({
      rejected: { firstName: expect.stringContaining('the user typed') },
    });
    await expect(fill({ fix: { field: 'password', find: 'a', replace_with: 'b' } })).rejects.toThrow('is secret');
    voice.dispose();
  });

  it('disconnects: clears the app state and stops answering the tool', async () => {
    const voice = create();
    const form = voice.connectForm(mount(SIGNUP), { name: 'signup' });
    expect(() => voice.connectForm(mount(SIGNUP), { name: 'signup' })).toThrow(
      new TypeError('A form named "signup" is already connected')
    );
    form.disconnect();
    expect(form.isConnected).toBe(false);
    expect(voice.forms.size).toBe(0);
    expect(voice.appState.get('form.signup')).toBeNull();
    const lookup = voice.controller.toolHandlers as (name: string) => ConversationToolHandler | undefined;
    await expect(lookup(omnioFillTool.name)!({ values: { firstName: 'X' } }, {})).rejects.toThrow('No form is open.');
    expect(() => voice.connectForm(mount(SIGNUP), { name: 'sign up' })).toThrow(TypeError);
  });

  it('passes other tool calls to the application handlers', () => {
    const hang_up = jest.fn();
    const voice = new BrowserConversation({ get_grant: async () => GRANT, tool_handlers: { hang_up } });
    const lookup = voice.controller.toolHandlers as (name: string) => ConversationToolHandler | undefined;
    expect(lookup('hang_up')).toBe(hang_up);
    expect(lookup('omnio_fill')).not.toBe(hang_up);
    expect(voice.toolHandlers).toEqual({ hang_up });
  });
});

describe('matchOption', () => {
  const options = ['', 'North Korea', 'South Korea', 'New York', 'Newark', 'Slovenia (SI)', 'Rear-end'].map(
    (label, i) => ({
      value: i === 0 ? '' : `v${i}`,
      label,
      el: label,
    })
  );
  const pick = (wanted: string) => matchOption(options, wanted)?.label;
  it('matches by value, by label, or the one option whose words start with the words given', () => {
    expect(pick('v2')).toBe('South Korea');
    expect(pick('new york')).toBe('New York');
    expect(pick('York')).toBe('New York');
    expect(pick('slovenia')).toBe('Slovenia (SI)');
    expect(pick('rear')).toBe('Rear-end');
    expect(pick('')).toBe('');
  });
  it('matches nothing for several fits or a piece inside a word', () => {
    expect(pick('Korea')).toBeUndefined();
    expect(pick('New')).toBeUndefined();
    expect(pick('ork')).toBeUndefined();
    expect(pick('end')).toBe('Rear-end');
    expect(pick('Spain')).toBeUndefined();
  });
});

describe('fitAppState', () => {
  it('cuts long option lists to fit 4000 bytes, and keeps them when they fit', () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ value: `c${i}`, label: `Country number ${i}` }));
    const small = fitAppState(undefined, [
      { name: 'x', label: 'X', type: 'select', value: '', options: many.slice(0, 3) },
    ]);
    expect(small).toEqual({
      fields: [{ name: 'x', label: 'X', type: 'select', value: '', options: many.slice(0, 3) }],
    });
    const big = fitAppState('d', [{ name: 'x', label: 'X', type: 'select', value: '', options: many }]);
    expect(Buffer.byteLength(JSON.stringify(big))).toBeLessThanOrEqual(4000);
    expect(big).toEqual({
      description: 'd',
      fields: [{ name: 'x', label: 'X', type: 'select', value: '', options: many.slice(0, 20), more_options: 280 }],
    });
  });

  it('gives a form too big to list a status in place of its fields', () => {
    const fields = Array.from({ length: 150 }, (_, i) => ({
      name: `field_${i}`,
      label: `A rather long label of field number ${i}`,
      type: 'text',
      value: i < 10 ? `value ${i}` : '',
      ...(i % 3 === 0 && { required: true }),
      ...(i === 5 && { error: 'Too short' }),
    }));
    fields.push({ name: 'pin', label: 'PIN', type: 'password', value: undefined, secret: true, filled: true } as never);
    const state = fitAppState('A big form', fields);
    expect(Buffer.byteLength(JSON.stringify(state))).toBeLessThanOrEqual(4000);
    expect(state).toMatchObject({
      description: 'A big form',
      fields: '151, too many to list here: omnio_look shows them, a page at a time',
      filled: '11/151',
      needed: [
        'field_12',
        'field_15',
        'field_18',
        'field_21',
        'field_24',
        'field_27',
        'field_30',
        'field_33',
        'field_36',
        'field_39',
        'field_42',
        'field_45',
      ],
      more_needed: 34,
      problems: { field_5: 'Too short' },
    });
    expect((state as { values: Record<string, unknown> }).values).toMatchObject({
      field_0: 'value 0',
      field_9: 'value 9',
    });
    expect(JSON.stringify(state)).not.toContain('pin');
  });
});

describe('flattenErrors', () => {
  it('reads the errors of the usual form libraries by dotted name', () => {
    const out = new Map<string, string>();
    flattenErrors(
      {
        name: 'Required', // Formik, VeeValidate
        message: 'Too short', // a Formik field named "message"
        tags: ['Pick one', 'At most 3'], // arrays of messages
        address: { city: { type: 'required', message: 'Enter a city' } }, // React Hook Form, nested
        items: [undefined, { qty: 'Too many' }], // field arrays
        ok: undefined,
      },
      '',
      out
    );
    expect(Object.fromEntries(out)).toEqual({
      name: 'Required',
      message: 'Too short',
      tags: 'Pick one At most 3',
      'address.city': 'Enter a city',
      'items.1.qty': 'Too many',
    });
  });
});

describe('omnioFillTool', () => {
  it('is a function tool named omnio_fill', () => {
    expect(omnioFillTool).toMatchObject({ type: 'function', name: 'omnio_fill' });
    expect(Object.keys(omnioFillTool.parameters.properties ?? {})).toEqual(
      expect.arrayContaining(['target', 'values', 'fix', 'undo'])
    );
  });
});

it('ConversationForm is exported', () => {
  expect(typeof ConversationForm).toBe('function');
});

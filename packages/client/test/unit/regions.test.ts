import { BrowserConversation, type InteractionClientGrant } from '../../src';

const GRANT: InteractionClientGrant = {
  interaction_id: 'int-1',
  ws_url: 'wss://interactions.test/ws/int-1',
  temp_api_key: 'temp-key',
  expires_at: '2026-12-03T12:00:00Z',
};

const PAGE = `
  <main>
    <section data-omnio="Pricing" id="pricing">
      <div data-omnio="Pro plan card" data-omnio-description="€29 a month" id="pro-el">
        <p id="pro-text">Pro includes SSO.</p>
        <input id="seats" aria-label="Seats">
      </div>
      <div data-omnio="Basic plan card" data-omnio-id="basic"><p id="basic-text">Basic.</p></div>
    </section>
    <section data-omnio="FAQ"><p id="faq-text">Questions.</p></section>
    <section data-omnio="Plans: Ūnique"></section>
    <section data-omnio="Plans: Ūnique"></section>
    <div data-omnio="off"><div data-omnio="Hidden"></div><button id="talk">Talk</button></div>
  </main>`;

type Internals = {
  watchRegions(): void;
  lookupToolHandler(name: string): ((args: unknown, call?: unknown) => unknown) | undefined;
};

/** A stand-in for `IntersectionObserver`, driven by the test. */
class FakeIO {
  static last: FakeIO | null = null;
  readonly targets = new Set<Element>();
  constructor(readonly callback: IntersectionObserverCallback) {
    FakeIO.last = this;
  }
  observe(el: Element) {
    this.targets.add(el);
  }
  unobserve(el: Element) {
    this.targets.delete(el);
  }
  disconnect() {
    this.targets.clear();
  }
  show(el: Element, ratio: number, coverage: number) {
    const rect = { width: 1000 * coverage, height: 1000 } as DOMRectReadOnly;
    this.callback(
      [
        {
          target: el,
          isIntersecting: ratio > 0,
          intersectionRatio: ratio,
          intersectionRect: rect,
          rootBounds: { width: 1000, height: 1000 } as DOMRectReadOnly,
        } as IntersectionObserverEntry,
      ],
      this as unknown as IntersectionObserver
    );
  }
}

function create(options: ConstructorParameters<typeof BrowserConversation>[0]['regions'] = {}) {
  const voice = new BrowserConversation({ get_grant: async () => GRANT, regions: { update_ms: 0, ...options } });
  return voice;
}

type ViewState = Record<string, any>;

function view(voice: BrowserConversation): ViewState | null {
  const text = voice.appState.get('view');
  return text ? JSON.parse(text) : null;
}

const byId = (id: string) => document.getElementById(id)!;

describe('BrowserConversation.regions (web)', () => {
  let voice: BrowserConversation;

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = PAGE;
  });
  afterEach(() => {
    voice?.regions.stop();
    voice?.dispose();
    jest.useRealTimers();
    delete (window as { IntersectionObserver?: unknown }).IntersectionObserver;
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it('finds the elements with data-omnio, with ids, parents and descriptions', () => {
    voice = create();
    (voice as unknown as Internals).watchRegions();
    jest.advanceTimersByTime(0);
    expect(voice.regions.ids()).toEqual(['pricing', 'pro-el', 'basic', 'faq', 'plans-unique', 'plans-unique-2']);
    expect(view(voice)?.visible).toEqual([
      { id: 'pricing', label: 'Pricing' },
      { id: 'pro-el', label: 'Pro plan card', in: 'Pricing', description: '€29 a month' },
      { id: 'basic', label: 'Basic plan card', in: 'Pricing' },
      { id: 'faq', label: 'FAQ' },
      { id: 'plans-unique', label: 'Plans: Ūnique' },
      { id: 'plans-unique-2', label: 'Plans: Ūnique' },
    ]);
  });

  it('follows the regions that appear, change and go, once per frame', async () => {
    const settle = async () => {
      await Promise.resolve(); // the MutationObserver
      jest.advanceTimersByTime(50); // jsdom runs requestAnimationFrame on a timer
    };
    voice = create();
    (voice as unknown as Internals).watchRegions();
    const added = document.createElement('div');
    added.setAttribute('data-omnio', 'Enterprise plan card');
    byId('pricing').appendChild(added);
    byId('pricing').querySelector('[data-omnio-id=basic]')!.remove();
    await settle();
    expect(voice.regions.get('enterprise-plan-card')).toMatchObject({ parent: 'pricing' });
    expect(voice.regions.get('basic')).toBeUndefined();

    byId('pro-el').setAttribute('data-omnio', 'Pro plan');
    await settle();
    expect(voice.regions.get('pro-el')?.label).toBe('Pro plan');

    byId('pricing').setAttribute('data-omnio', 'off');
    await settle();
    expect(voice.regions.ids()).toEqual(['faq', 'plans-unique', 'plans-unique-2']);
  });

  it('reports visibility from IntersectionObserver', () => {
    (window as { IntersectionObserver?: unknown }).IntersectionObserver = FakeIO;
    voice = create();
    (voice as unknown as Internals).watchRegions();
    jest.advanceTimersByTime(0);
    expect(view(voice)).toBeNull(); // nothing reported yet
    FakeIO.last!.show(byId('pricing'), 0.5, 0.9);
    FakeIO.last!.show(byId('pro-el'), 1, 0.3);
    jest.advanceTimersByTime(0);
    expect(view(voice)).toEqual({
      this: { id: 'pricing', label: 'Pricing', by: 'view' },
      visible: [
        { id: 'pricing', label: 'Pricing' },
        { id: 'pro-el', label: 'Pro plan card', in: 'Pricing', description: '€29 a month' },
      ],
    });
  });

  it('reports focus, presses and the resting pointer, and ignores data-omnio="off"', () => {
    (window as { matchMedia?: unknown }).matchMedia = (query: string) => ({ matches: query === '(pointer: fine)' });
    voice = create({ dwell_ms: 300 });
    (voice as unknown as Internals).watchRegions();
    byId('seats').focus();
    jest.advanceTimersByTime(0);
    expect(view(voice)?.this).toMatchObject({ id: 'pro-el', by: 'focus' });
    byId('faq-text').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    jest.advanceTimersByTime(0);
    expect(view(voice)?.this).toMatchObject({ id: 'faq', by: 'press' });
    byId('basic-text').dispatchEvent(new Event('pointerover', { bubbles: true }));
    jest.advanceTimersByTime(400);
    expect(view(voice)?.this).toMatchObject({ id: 'basic', by: 'pointer' });
    // The talk button is in `data-omnio="off"`: pressing it does not move "this".
    byId('talk').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    jest.advanceTimersByTime(0);
    expect(view(voice)?.this).toMatchObject({ id: 'basic' });
  });

  it('adds an element as a region, which keeps its place until removed', () => {
    voice = create();
    const el = document.createElement('div');
    document.body.appendChild(el);
    const region = voice.addRegion(el, { label: 'Chart', description: 'Revenue by month' });
    jest.advanceTimersByTime(20);
    expect(region.id).toBe('chart');
    region.update({ label: 'Revenue chart' });
    jest.advanceTimersByTime(0);
    expect(view(voice)?.visible).toEqual([{ id: 'chart', label: 'Revenue chart', description: 'Revenue by month' }]);
    region.remove();
    jest.advanceTimersByTime(0);
    expect(view(voice)).toBeNull();
    expect(() => voice.addRegion(el, { label: '' })).toThrow(TypeError);
  });

  it('finds the parent of a region added inside one added later, as React does', () => {
    voice = create();
    const outer = document.createElement('section');
    const inner = document.createElement('div');
    outer.appendChild(inner);
    document.body.appendChild(outer);
    voice.addRegion(inner, { label: 'Inner' });
    voice.addRegion(outer, { label: 'Outer' });
    jest.advanceTimersByTime(20);
    expect(voice.regions.get('inner')?.parent).toBe('outer');
  });

  it('answers the region tools: scroll, outline and focus', async () => {
    voice = create();
    (voice as unknown as Internals).watchRegions();
    const scroll = jest.fn();
    byId('pro-el').scrollIntoView = scroll;
    const lookup = (name: string) => (voice as unknown as Internals).lookupToolHandler(name)!;

    await expect(lookup('omnio_show')({ target: 'pro-el' })).resolves.toMatchObject({ done: 'shown' });
    expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });

    // The tool takes no duration_ms: the page's default holds.
    await lookup('omnio_show')({ targets: ['Pro plan card'], point: true, duration_ms: 1000 });
    expect(byId('pro-el').hasAttribute('data-omnio-highlight')).toBe(true);
    expect(byId('pro-el').style.outline).toContain('--omnio-highlight-outline');
    jest.advanceTimersByTime(1000);
    expect(byId('pro-el').hasAttribute('data-omnio-highlight')).toBe(true);
    jest.advanceTimersByTime(2000);
    expect(byId('pro-el').hasAttribute('data-omnio-highlight')).toBe(false);
    expect(byId('pro-el').style.outline).toBe('');

    await lookup('omnio_show')({ targets: ['pro-el'], focus: true });
    expect(document.activeElement).toBe(byId('seats'));
    await expect(lookup('omnio_show')({ targets: ['faq'], focus: true })).rejects.toThrow('nothing that takes input');
  });

  it('lets the page draw the highlight', async () => {
    const undo = jest.fn();
    const draw = jest.fn(() => undo);
    voice = create({ highlight: draw });
    (voice as unknown as Internals).watchRegions();
    await voice.regions.act('show', { target: 'faq', point: true, duration_ms: 500 });
    expect(draw).toHaveBeenCalledWith(voice.regions.get('faq') && expect.any(HTMLElement), {
      id: 'faq',
      duration_ms: 500,
    });
    expect(document.querySelector('[data-omnio-highlight]')?.getAttribute('data-omnio')).toBe('FAQ');
    jest.advanceTimersByTime(500);
    expect(undo).toHaveBeenCalled();
    expect(document.querySelector('[data-omnio-highlight]')).toBeNull();
  });

  it('only sets the attribute with highlight: "attribute"', async () => {
    voice = create({ highlight: 'attribute' });
    (voice as unknown as Internals).watchRegions();
    await voice.regions.act('show', { target: 'faq', point: true });
    const faq = document.querySelector<HTMLElement>('[data-omnio=FAQ]')!;
    expect(faq.hasAttribute('data-omnio-highlight')).toBe(true);
    expect(faq.style.outline).toBe('');
  });

  it('leaves a UI tool to the application with its own handler', () => {
    voice = new BrowserConversation({
      get_grant: async () => GRANT,
      tool_handlers: { omnio_show: () => 'mine' },
    });
    const lookup = (name: string) => (voice as unknown as Internals).lookupToolHandler(name);
    (voice as unknown as Internals).watchRegions();
    expect(lookup('omnio_show')?.({})).toBe('mine');
    expect(lookup('omnio_look')).toBeDefined();
    expect(lookup('omnio_focus')).toBeUndefined();
  });

  it('gives the selection the region it is in', () => {
    voice = create();
    (voice as unknown as Internals).watchRegions();
    const tracker = voice.trackSelection({ debounce_ms: 0 });
    const range = document.createRange();
    range.selectNodeContents(byId('pro-text'));
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    tracker.refresh();
    expect(tracker.current).toMatchObject({ text: 'Pro includes SSO.', section: 'Pro plan card', region: 'pro-el' });
    tracker.stop();
  });

  it('finds the actions of data-omnio-action and clicks only them', async () => {
    document.body.innerHTML = `
      <section data-omnio="Cart">
        <button id="buy" data-omnio-action>Add to cart</button>
        <button id="del" data-omnio-action="Delete cart" data-omnio-confirm>×</button>
        <button id="off" data-omnio-action="Disabled one" disabled>x</button>
        <button id="plain">Not marked</button>
      </section>`;
    voice = create();
    (voice as unknown as Internals).watchRegions();
    jest.advanceTimersByTime(0);
    expect(view(voice)?.visible).toEqual([{ id: 'cart', label: 'Cart' }]);
    expect(view(voice)?.actions).toEqual([
      { id: 'buy', label: 'Add to cart', in: 'Cart' },
      { id: 'del', label: 'Delete cart', in: 'Cart', confirm: true },
      { id: 'off', label: 'Disabled one', in: 'Cart' },
    ]);
    const clicks: string[] = [];
    document.body.addEventListener('click', (e) => clicks.push((e.target as Element).id));
    const click = (voice as unknown as Internals).lookupToolHandler('omnio_act')!;
    await expect(click({ target: 'buy' })).resolves.toMatchObject({ done: 'activated' });
    await expect(click({ target: 'Delete cart' })).rejects.toThrow('confirmation');
    await click({ target: 'del', confirmed: true });
    await expect(click({ target: 'off' })).rejects.toThrow('disabled');
    await expect(click({ target: 'Not marked' })).rejects.toThrow('No action');
    await expect(click({ target: 'cart' })).rejects.toThrow('not an action');
    expect(clicks).toEqual(['buy', 'del']);
  });

  it('makes a form and its fields regions, linked to the app state of the form', async () => {
    document.body.innerHTML = `
      <form id="signup" data-omnio="Sign-up form">
        <label for="email">Email</label><input id="email" name="email">
        <input id="code" data-omnio-id="coupon" data-omnio="Coupon code">
        <fieldset><legend>Plan</legend>
          <label><input type="radio" name="plan" value="basic">Basic</label>
          <label><input type="radio" name="plan" value="pro">Pro</label>
        </fieldset>
        <input type="password" name="pw" aria-label="Password">
      </form>`;
    voice = create();
    const form = voice.connectForm(byId('signup'));
    jest.advanceTimersByTime(20);
    expect(voice.regions.ids()).toEqual(['signup', 'signup.email', 'signup.coupon', 'signup.plan', 'signup.pw']);
    expect(view(voice)?.visible).toEqual([
      { id: 'signup', label: 'Sign-up form', state: 'form.signup' },
      { id: 'signup.email', label: 'Email', in: 'Sign-up form', state: 'form.signup', key: 'email' },
      { id: 'signup.coupon', label: 'Coupon code', in: 'Sign-up form', state: 'form.signup', key: 'coupon' },
      { id: 'signup.plan', label: 'Plan', in: 'Sign-up form', state: 'form.signup', key: 'plan' },
      // A secret field is an item too, so Omnio can point at it; its value stays out of the app state.
      { id: 'signup.pw', label: 'Password', in: 'Sign-up form', state: 'form.signup', key: 'pw' },
    ]);
    byId('email').focus();
    jest.advanceTimersByTime(0);
    expect(view(voice)?.this).toMatchObject({ id: 'signup.email', by: 'focus', key: 'email' });
    await voice.regions.act('focus', { target: 'signup.plan' });
    expect((document.activeElement as HTMLInputElement).value).toBe('basic');
    form.disconnect();
    jest.advanceTimersByTime(0);
    expect(voice.regions.size).toBe(0);
  });

  it('starts a new registry after stop()', () => {
    voice = create();
    const first = voice.regions;
    first.set('x', { label: 'X' });
    first.stop();
    expect(voice.regions).not.toBe(first);
    expect(voice.regions.size).toBe(0);
  });

  it('stops watching on dispose, and keeps the regions that the application added', () => {
    voice = create();
    (voice as unknown as Internals).watchRegions();
    const el = document.createElement('div');
    document.body.appendChild(el);
    voice.addRegion(el, { label: 'Mine' });
    voice.dispose();
    expect(voice.regions.ids()).toEqual(['mine']);
  });
});

import { BrowserConversation, ConversationSelection, type InteractionClientGrant } from '../../src';
import { fitSelection } from '../../src/selection';

const GRANT: InteractionClientGrant = {
  interaction_id: 'int-1',
  ws_url: 'wss://interactions.test/ws/int-1',
  temp_api_key: 'temp-key',
  expires_at: '2026-12-03T12:00:00Z',
};

const PAGE = `
  <h1>Pricing</h1>
  <section aria-label="Enterprise plan">
    <p id="p1">The enterprise plan includes SSO, audit logs and a 99.9% uptime SLA for all regions.</p>
  </section>
  <h2>Glossary</h2>
  <p id="p2">LTV means lifetime value.</p>
  <div data-omnio="Invoice 1042"><span id="amount">€1,200.00</span></div>
  <div data-omnio="off"><p id="secret">Account number 1234</p></div>
  <label for="notes">Notes</label><textarea id="notes">Call the customer about the renewal on Friday.</textarea>
  <label for="pw">Password</label><input id="pw" type="password" value="hunter2">
  <label for="cc">Card</label><input id="cc" autocomplete="cc-number" value="4111111111111111">
  <button id="talk">Talk</button>`;

function create(): BrowserConversation {
  return new BrowserConversation({ get_grant: async () => GRANT });
}

function state(voice: BrowserConversation, name = 'selection'): Record<string, unknown> | null {
  const text = voice.appState.get(name);
  return text ? JSON.parse(text) : null;
}

/** Selects the text of an element, or a part of its first text node. */
function select(id: string, start?: number, end?: number): void {
  const el = document.getElementById(id)!;
  const range = document.createRange();
  if (start === undefined) range.selectNodeContents(el);
  else {
    const text = el.firstChild!;
    range.setStart(text, start);
    range.setEnd(text, end ?? (text.textContent ?? '').length);
  }
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

function unselect(): void {
  document.getSelection()!.removeAllRanges();
}

describe('BrowserConversation.trackSelection', () => {
  let voice: BrowserConversation;
  let tracker: ConversationSelection | null = null;

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = PAGE;
    unselect();
    voice = create();
  });

  afterEach(() => {
    tracker?.stop();
    tracker = null;
    voice.dispose();
    jest.useRealTimers();
    document.body.innerHTML = '';
  });

  it('reports the selected text with its section and the text around it', () => {
    select('p1', 4, 19);
    tracker = voice.trackSelection();
    expect(state(voice)).toEqual({
      text: 'enterprise plan',
      section: 'Enterprise plan',
      context: 'The enterprise plan includes SSO, audit logs and a 99.9% uptime SLA for all regions.',
    });
    expect(tracker.current?.text).toBe('enterprise plan');
  });

  it('names the section by data-omnio, or by the heading before the selection', () => {
    tracker = voice.trackSelection();
    select('amount');
    tracker.refresh();
    expect(state(voice)).toEqual({
      text: '€1,200.00',
      section: 'Invoice 1042',
    });
    select('p2', 0, 3);
    tracker.refresh();
    expect(state(voice)).toEqual({
      text: 'LTV',
      section: 'Glossary',
      context: 'LTV means lifetime value.',
    });
  });

  it('follows selectionchange after the debounce, and waits for the mouse button to go up', () => {
    tracker = voice.trackSelection({ debounce_ms: 100 });
    expect(state(voice)).toBeNull();

    select('p2', 0, 3);
    document.dispatchEvent(new Event('selectionchange'));
    jest.advanceTimersByTime(99);
    expect(state(voice)).toBeNull();
    jest.advanceTimersByTime(1);
    expect(state(voice)?.['text']).toBe('LTV');

    // A drag: no update until mouseup.
    document.getElementById('p1')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    select('p1', 4, 19);
    document.dispatchEvent(new Event('selectionchange'));
    jest.advanceTimersByTime(500);
    expect(state(voice)?.['text']).toBe('LTV');
    document.getElementById('p1')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    jest.advanceTimersByTime(100);
    expect(state(voice)?.['text']).toBe('enterprise plan');
  });

  it('keeps a cleared selection for hold_ms, and replaces it at once with a new one', () => {
    tracker = voice.trackSelection({ hold_ms: 5000, debounce_ms: 0 });
    select('p2', 0, 3);
    tracker.refresh();
    expect(state(voice)?.['text']).toBe('LTV');

    // The click on the talk button clears the selection.
    unselect();
    tracker.refresh();
    jest.advanceTimersByTime(4999);
    expect(state(voice)?.['text']).toBe('LTV');
    jest.advanceTimersByTime(1);
    expect(state(voice)).toBeNull();
    expect(tracker.current).toBeNull();

    select('p2', 0, 3);
    tracker.refresh();
    unselect();
    tracker.refresh();
    jest.advanceTimersByTime(2000);
    select('amount');
    tracker.refresh();
    expect(state(voice)?.['text']).toBe('€1,200.00');
    jest.advanceTimersByTime(10_000);
    expect(state(voice)?.['text']).toBe('€1,200.00'); // still selected: no hold runs
  });

  it('clear() forgets the selection at once', () => {
    tracker = voice.trackSelection();
    select('p2', 0, 3);
    tracker.refresh();
    tracker.clear();
    expect(state(voice)).toBeNull();
  });

  it('reports the text selected in a text area, with the label of the field', () => {
    tracker = voice.trackSelection();
    const notes = document.getElementById('notes') as HTMLTextAreaElement;
    notes.focus();
    notes.setSelectionRange(5, 17);
    tracker.refresh();
    expect(state(voice)).toEqual({
      text: 'the customer',
      field: 'Notes',
      section: 'Glossary',
      context: 'Call the customer about the renewal on Friday.',
    });
  });

  it('skips passwords, payment cards and data-omnio="off"', () => {
    tracker = voice.trackSelection({ hold_ms: 0 });
    for (const id of ['pw', 'cc']) {
      const input = document.getElementById(id) as HTMLInputElement;
      input.focus();
      input.setSelectionRange(0, 4);
      tracker.refresh();
      expect(state(voice)).toBeNull();
      input.blur();
    }
    select('secret');
    tracker.refresh();
    expect(state(voice)).toBeNull();

    // A selection across the off region is dropped as a whole.
    const range = document.createRange();
    range.setStart(document.getElementById('p2')!.firstChild!, 0);
    range.setEnd(document.getElementById('notes')!, 0);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    tracker.refresh();
    expect(state(voice)).toBeNull();
  });

  it('reports only the selections inside root', () => {
    const root = document.querySelector('section')!;
    tracker = voice.trackSelection({ root, hold_ms: 0 });
    select('p2', 0, 3);
    tracker.refresh();
    expect(state(voice)).toBeNull();
    select('p1', 4, 19);
    tracker.refresh();
    expect(state(voice)?.['text']).toBe('enterprise plan');
  });

  it('cuts long selections to max_chars, and the context to context_chars', () => {
    document.body.innerHTML = `<p id="long">${'word '.repeat(400)}</p>`;
    tracker = voice.trackSelection({ max_chars: 100, context_chars: 0 });
    select('long');
    tracker.refresh();
    const content = state(voice)!;
    expect(content['truncated']).toBe(true);
    expect((content['text'] as string).length).toBe(100);
    expect(content['context']).toBeUndefined();
  });

  it('fits the app-state limit of 4000 bytes, for text of any script', () => {
    const fitted = fitSelection({
      text: 'ž'.repeat(3000),
      context: 'x'.repeat(300),
      section: 'S',
    });
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(4000);
    expect(fitted.truncated).toBe(true);
    expect(fitted.context).toBeUndefined();
    expect(fitted.text.length).toBeGreaterThan(1500);
    const emoji = fitSelection({ text: '😀'.repeat(1500) });
    expect(Buffer.byteLength(JSON.stringify(emoji))).toBeLessThanOrEqual(4000);
    expect(emoji.text).not.toMatch(/[\ud800-\udbff]$/);
  });

  it('lets filter change or drop the selection', () => {
    tracker = voice.trackSelection({
      hold_ms: 0,
      filter: (info, node) =>
        (node as Element).closest('#amount') ? null : ({ ...info, record: 'pricing' } as typeof info),
    });
    select('p2', 0, 3);
    tracker.refresh();
    expect(state(voice)?.['record']).toBe('pricing');
    select('amount');
    tracker.refresh();
    expect(state(voice)).toBeNull();
  });

  it('notifies subscribers, refuses a second tracker of the same name, and clears the app state on stop', () => {
    tracker = voice.trackSelection();
    const listener = jest.fn();
    tracker.subscribe(listener);
    expect(() => voice.trackSelection()).toThrow(TypeError);
    const other = voice.trackSelection({ name: 'selection.main' });
    other.stop();

    select('p2', 0, 3);
    tracker.refresh();
    expect(listener).toHaveBeenCalledTimes(1);
    tracker.refresh();
    expect(listener).toHaveBeenCalledTimes(1); // no change, no call

    tracker.stop();
    expect(tracker.isTracking).toBe(false);
    expect(state(voice)).toBeNull();
    // The name is free again, and the stopped tracker no longer listens.
    tracker = voice.trackSelection();
    expect(state(voice)?.['text']).toBe('LTV');
  });

  it('refuses bad options', () => {
    expect(() => voice.trackSelection({ name: 'bad name' })).toThrow(TypeError);
    expect(() => voice.trackSelection({ hold_ms: -1 })).toThrow(TypeError);
  });

  it('keeps the selection in the app state across connections, for the first grant', () => {
    tracker = voice.trackSelection();
    select('p2', 0, 3);
    tracker.refresh();
    expect(Object.keys(voice.appState.toInitialState({ resume: false }))).toContain('selection');
  });
});

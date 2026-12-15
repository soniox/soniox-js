import type { ConversationAppStateContent } from '@soniox/core';

import { isSecretControl, labelOf, norm, omnioLabel } from './forms/dom.js';
import { MAX_APP_STATE_BYTES, byteLength } from './forms/form.js';

/**
 * The text that the user selected, as Omnio sees it in the app state. See {@link ConversationSelection}.
 */
export type ConversationSelectionInfo = {
  /** The selected text. */
  text: string;
  /** `true` when the selected text was longer than the app state holds, and `text` holds its start. */
  truncated?: boolean;
  /** The label of the input, text area or editor that holds the selection, when the selection is in one. */
  field?: string;
  /**
   * The part of the page that holds the selection: the label of its region (see `BrowserConversation.regions`), or
   * the `data-omnio="<label>"` of the nearest element that has one, or
   * the label or heading of the nearest section, or the heading before the selection.
   */
  section?: string;
  /** The text around a short selection: its paragraph, list item or table cell, or the value of its field. */
  context?: string;
  /** The id of the region (see `BrowserConversation.regions`) that holds the selection, when it is in one. */
  region?: string;
};

/** The options of {@link BrowserConversation.trackSelection}. */
export type ConversationSelectionOptions = {
  /**
   * The app-state name that holds the selection.
   *
   * @defaultValue `'selection'`
   */
  name?: string | undefined;
  /** Reports only the selections inside this element. By default, the selections anywhere in the document. */
  root?: Element | null | undefined;
  /**
   * How long the app state keeps a selection after the user clears it, in milliseconds. A click or a tap outside the
   * selection clears it, such as on a talk button on mobile or on one that is not a `<button>`, so a selection must
   * outlast it for "explain this" to work. A new
   * selection replaces the one that the app state keeps at once.
   *
   * @defaultValue 10000
   */
  hold_ms?: number | undefined;
  /**
   * The wait after a change of the selection before the app state follows, in milliseconds. While the user drags
   * with the mouse, the app state waits for the button to go up.
   *
   * @defaultValue 250
   */
  debounce_ms?: number | undefined;
  /**
   * The most characters of the selected text that the app state holds. A longer selection is cut, with
   * `truncated: true`. The app state also cuts the text to fit its limit of 4000 bytes per name.
   *
   * @defaultValue 2000
   */
  max_chars?: number | undefined;
  /**
   * The most characters of the text around the selection that the app state holds in `context`. The app state holds
   * the context of a selection of at most half as many characters. With `0`, the app state holds no context.
   *
   * @defaultValue 300
   */
  context_chars?: number | undefined;
  /**
   * Changes or drops a selection before it goes to the app state. Return `null` to drop it: the app state then
   * holds no selection. The application can, for example, add a field of its own, such as the id of the record
   * that the user looks at.
   */
  filter?:
    ((selection: ConversationSelectionInfo, node: Node) => ConversationSelectionInfo | null | undefined) | undefined;
};

type Host = {
  setAppState: (name: string, content: ConversationAppStateContent) => void;
  detach: (selection: ConversationSelection) => void;
  /** Throws when the name is taken. */
  reserve: (name: string) => void;
  /** The region that holds a node, if the page has regions. */
  regionOf?: ((node: Node) => { id: string; label: string } | null) | undefined;
};

const DEFAULT_HOLD_MS = 10_000;
const DEFAULT_DEBOUNCE_MS = 250;
const DEFAULT_MAX_CHARS = 2000;
const DEFAULT_CONTEXT_CHARS = 300;
const MAX_SECTION_CHARS = 120;
/** The most nodes that the search for the heading before the selection visits. */
const MAX_HEADING_STEPS = 3000;

/** The events after which the selection may have changed. `mouseup` and `keyup` cross shadow roots; the others need not. */
const CHANGE_EVENTS = ['selectionchange', 'select', 'mouseup', 'keyup', 'touchend', 'touchcancel'];
/** The input types with the selection API (`selectionStart`). `email` and `number` have none. */
const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'tel']);
const SECTION_SELECTOR =
  'section,article,aside,nav,main,form,dialog,fieldset,figure,table,[role=region],[role=dialog],[role=article],[role=group]';
const HEADING_SELECTOR = 'h1,h2,h3,h4,h5,h6,[role=heading]';
const BLOCK_SELECTOR = 'p,li,td,th,dd,dt,blockquote,pre,figcaption,caption,summary,label,h1,h2,h3,h4,h5,h6';

/**
 * Reports the text that the user selects on the page to Omnio, in the app state, so that the user can say "explain
 * this" or "translate that". Started with {@link BrowserConversation.trackSelection}.
 *
 * The app state `selection` holds the selected text, the label of its field or the name of its part of the page, and
 * the text around a short selection (see {@link ConversationSelectionInfo}). The app state holds nothing while the
 * user has selected nothing.
 *
 * The tracker follows selections of text on the page, in inputs and text areas, in rich text editors, and in open
 * shadow roots where the browser can report them. It keeps a selection for `hold_ms` after the user clears it,
 * because a click or a tap on the talk button can clear the selection. It skips passwords, payment card fields
 * (`autocomplete="cc-…"`), one-time codes, and any selection that touches an element with `data-omnio="off"`.
 *
 * The tracker runs until the application calls `stop()`, across `start()`, `stop()` and `resume()` of the
 * conversation: a selection made before the conversation starts goes to Omnio with the first connection.
 */
export class ConversationSelection {
  /** The app-state name that holds the selection. */
  readonly name: string;

  private readonly options: ConversationSelectionOptions;
  private readonly host: Host;
  private readonly doc: Document;
  private readonly holdMs: number;
  private readonly debounceMs: number;
  private currentInfo: ConversationSelectionInfo | null = null;
  private last = 'null';
  private tracking = true;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private pointerDown = false;
  /** The open shadow roots around the target of the last mouse or key event, where the selection may be. */
  private shadowRoots: ShadowRoot[] = [];
  private readonly listeners = new Set<() => void>();

  private readonly onChange = (event: Event): void => {
    if (event.type !== 'selectionchange' && event.type !== 'select') {
      this.pointerDown = false;
      this.shadowRoots = shadowRootsOf(event);
    }
    if (this.pointerDown) return; // the user still drags: wait for the button to go up
    this.schedule();
  };
  private readonly onPointerDown = (event: Event): void => {
    // Only the primary button selects text; a touch counts too.
    if ((event as MouseEvent).button !== undefined && (event as MouseEvent).button !== 0) return;
    this.pointerDown = true;
    this.shadowRoots = shadowRootsOf(event);
  };
  private readonly onBlur = (): void => {
    // The button can go up outside the window, where the page hears nothing.
    if (!this.pointerDown) return;
    this.pointerDown = false;
    this.schedule();
  };

  /** @internal Use {@link BrowserConversation.trackSelection}. */
  constructor(options: ConversationSelectionOptions, host: Host) {
    const doc = options.root?.ownerDocument ?? (typeof document === 'undefined' ? undefined : document);
    if (!doc) throw new TypeError('trackSelection needs a document');
    const name = options.name ?? 'selection';
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name)) {
      throw new TypeError(`Invalid app-state name "${name}": use 1 to 64 letters, digits, "_", "." or "-"`);
    }
    for (const [key, value] of [
      ['hold_ms', options.hold_ms],
      ['debounce_ms', options.debounce_ms],
      ['max_chars', options.max_chars],
      ['context_chars', options.context_chars],
    ] as const) {
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
        throw new TypeError(`\`${key}\` must be a non-negative number`);
      }
    }
    this.name = name;
    this.options = options;
    this.host = host;
    this.doc = doc;
    this.holdMs = options.hold_ms ?? DEFAULT_HOLD_MS;
    this.debounceMs = options.debounce_ms ?? DEFAULT_DEBOUNCE_MS;
    host.reserve(name);
    for (const type of CHANGE_EVENTS) doc.addEventListener(type, this.onChange, true);
    doc.addEventListener('mousedown', this.onPointerDown, true);
    doc.addEventListener('touchstart', this.onPointerDown, true);
    doc.defaultView?.addEventListener('blur', this.onBlur);
    this.refresh();
  }

  /** The selection that the app state holds now, or `null`. */
  get current(): ConversationSelectionInfo | null {
    return this.currentInfo;
  }

  /** Whether the tracker still runs. */
  get isTracking(): boolean {
    return this.tracking;
  }

  /**
   * Registers a listener for changes of {@link ConversationSelection.current}.
   *
   * @returns A function that removes the listener.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Reads the selection now and updates the app state. The tracker does this by itself after each change of the
   * selection.
   */
  refresh(): void {
    if (!this.tracking) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const read = readSelection(this.doc, this.shadowRoots, this.options, this.host.regionOf);
    if (read) {
      if (this.holdTimer !== null) clearTimeout(this.holdTimer);
      this.holdTimer = null;
      this.publish(read);
      return;
    }
    // Nothing is selected: keep the last selection for a while, as a click on the talk button clears it.
    if (this.currentInfo === null || this.holdTimer !== null) return;
    if (this.holdMs === 0) {
      this.publish(null);
      return;
    }
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      this.publish(null);
    }, this.holdMs);
  }

  /**
   * Forgets the selection now, without the wait of `hold_ms`, such as after Omnio answered about it. The tracker
   * reports the next selection that the user makes.
   */
  clear(): void {
    if (!this.tracking) return;
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
    this.publish(null);
  }

  /** Stops following the selection and clears its app state. */
  stop(): void {
    if (!this.tracking) return;
    this.tracking = false;
    if (this.timer !== null) clearTimeout(this.timer);
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.timer = null;
    this.holdTimer = null;
    for (const type of CHANGE_EVENTS) this.doc.removeEventListener(type, this.onChange, true);
    this.doc.removeEventListener('mousedown', this.onPointerDown, true);
    this.doc.removeEventListener('touchstart', this.onPointerDown, true);
    this.doc.defaultView?.removeEventListener('blur', this.onBlur);
    this.publish(null);
    this.host.detach(this);
    this.listeners.clear();
  }

  private schedule(): void {
    if (!this.tracking) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), this.debounceMs);
  }

  private publish(info: ConversationSelectionInfo | null): void {
    const json = JSON.stringify(info);
    if (json === this.last) return;
    this.last = json;
    this.currentInfo = info;
    this.host.setAppState(this.name, info);
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch {
        // A listener of the application must not stop the tracker.
      }
    }
  }
}

/** The open shadow roots on the path of an event, innermost first. */
function shadowRootsOf(event: Event): ShadowRoot[] {
  const roots: ShadowRoot[] = [];
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  for (const target of path) {
    if (typeof ShadowRoot !== 'undefined' && target instanceof ShadowRoot) roots.push(target);
  }
  return roots;
}

/** The parent of a node, across the boundary of a shadow root. */
function parentOf(node: Node): Node | null {
  if (node.parentNode) {
    return typeof ShadowRoot !== 'undefined' && node.parentNode instanceof ShadowRoot
      ? node.parentNode.host
      : node.parentNode;
  }
  return null;
}

/** The element of a node, or its parent element. */
function elementOf(node: Node): Element | null {
  return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

/** The nearest element, from `node` up across shadow roots, that matches `selector`. */
function closestComposed(node: Node, selector: string): Element | null {
  for (let current: Node | null = node; current; current = parentOf(current)) {
    if (current.nodeType === 1 && (current as Element).matches(selector)) return current as Element;
  }
  return null;
}

function containsComposed(root: Node, node: Node): boolean {
  for (let current: Node | null = node; current; current = parentOf(current)) {
    if (current === root) return true;
  }
  return false;
}

/** The focused element, inside open shadow roots too. */
function deepActiveElement(doc: Document): Element | null {
  let active: Element | null = doc.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

/** Collapses runs of spaces and of blank lines, and keeps single line breaks. */
function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  // Do not split a surrogate pair.
  let end = max;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return text.slice(0, end);
}

/** The text around `selected` in `whole`, at most `max` characters, with `…` where it is cut. */
function around(whole: string, selected: string, max: number): string | undefined {
  // A long selection carries its own context; a short one, such as a word or a number, needs the text around it.
  if (max <= 0 || selected.length > max / 2 || whole.length <= selected.length + 10) return undefined;
  if (whole.length <= max) return whole;
  const at = whole.indexOf(selected.slice(0, 200));
  const center = at < 0 ? 0 : at + Math.min(selected.length, max) / 2;
  let start = Math.max(0, Math.round(center - max / 2));
  const end = Math.min(whole.length, start + max);
  start = Math.max(0, end - max);
  return `${start > 0 ? '…' : ''}${whole.slice(start, end).trim()}${end < whole.length ? '…' : ''}`;
}

/** The label of the part of the page that holds `node`. */
function sectionOf(node: Node, doc: Document): string | undefined {
  for (let current: Node | null = node; current; current = parentOf(current)) {
    if (current.nodeType !== 1) continue;
    const el = current as HTMLElement;
    const hint = omnioLabel(el);
    if (hint) return cut(hint, MAX_SECTION_CHARS);
    if (!el.matches(SECTION_SELECTOR)) continue;
    const labelledBy = el.getAttribute('aria-labelledby');
    const byIds = labelledBy
      ? norm(
          labelledBy
            .split(/\s+/)
            .map((id) => (el.getRootNode() as Document | ShadowRoot).getElementById?.(id)?.textContent ?? '')
            .join(' ')
        )
      : '';
    const own =
      byIds ||
      norm(el.getAttribute('aria-label')) ||
      norm(el.querySelector(':scope > legend, :scope > caption, :scope > figcaption')?.textContent) ||
      norm(el.querySelector(HEADING_SELECTOR)?.textContent);
    if (own) return cut(own, MAX_SECTION_CHARS);
  }
  const heading = headingBefore(node, doc);
  return heading ? cut(heading, MAX_SECTION_CHARS) : undefined;
}

/** The text of the nearest heading before `node` in the order of the document. */
function headingBefore(node: Node, doc: Document): string | undefined {
  const root = node.getRootNode();
  const walker = doc.createTreeWalker(root, 1 /* NodeFilter.SHOW_ELEMENT */);
  walker.currentNode = node;
  for (let i = 0; i < MAX_HEADING_STEPS; i++) {
    const previous = walker.previousNode() as Element | null;
    if (!previous) break;
    if (previous.matches(HEADING_SELECTOR)) {
      const text = norm(previous.textContent);
      if (text) return text;
    }
  }
  if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot) return headingBefore(root.host, doc);
  return undefined;
}

/** Whether a range touches an element with `data-omnio="off"`. */
function touchesOff(range: Range): boolean {
  if (closestComposed(range.startContainer, '[data-omnio="off"]')) return true;
  if (closestComposed(range.endContainer, '[data-omnio="off"]')) return true;
  const root = range.commonAncestorContainer.getRootNode() as Document | ShadowRoot;
  for (const el of Array.from(root.querySelectorAll('[data-omnio="off"]'))) {
    if (range.intersectsNode(el)) return true;
  }
  return false;
}

/**
 * The focused input or text area and its selected text. `text` is `null` for an input type without the selection API
 * (such as `email`), where only the document selection can tell, in some browsers.
 */
function readControl(
  active: Element | null
): { blocked: true } | { text: string | null; whole: string; el: Element } | undefined {
  if (!(active instanceof HTMLInputElement) && !(active instanceof HTMLTextAreaElement)) return undefined;
  if (isSecretControl(active) || closestComposed(active, '[data-omnio="off"]')) return { blocked: true };
  if (active instanceof HTMLInputElement && !TEXT_INPUT_TYPES.has(active.type.toLowerCase())) {
    const type = active.type.toLowerCase();
    return type === 'email' || type === 'number' ? { text: null, whole: active.value, el: active } : undefined;
  }
  let start: number | null = null;
  let end: number | null = null;
  try {
    // An input type without the selection API throws or answers null.
    start = active.selectionStart;
    end = active.selectionEnd;
  } catch {
    // fall through to the document selection
  }
  if (start === null || end === null) return { text: null, whole: active.value, el: active };
  return { text: active.value.slice(Math.min(start, end), Math.max(start, end)), whole: active.value, el: active };
}

/** A range that a selection holds, as a live `Range`, or `null`. */
function toRange(doc: Document, range: StaticRange | Range | undefined): Range | null {
  if (!range || range.collapsed) return null;
  try {
    const live = doc.createRange();
    live.setStart(range.startContainer, range.startOffset);
    live.setEnd(range.endContainer, range.endOffset);
    return live;
  } catch {
    return null;
  }
}

/**
 * The selected text and its range. For a selection inside a shadow root, where the document selection shows only the
 * host, the range inside the shadow root, where the browser can tell: `getSelection()` of the shadow root (Chromium),
 * or `getComposedRanges()` (the standard API).
 */
function selectionRange(doc: Document, shadowRoots: ShadowRoot[]): { text: string; range: Range | null } | null {
  const selection = doc.getSelection();
  if (!selection) return null;
  const text = selection.toString();
  const range = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  if (shadowRoots.length === 0) return { text, range };
  const own = (shadowRoots[0] as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.();
  if (own && own.rangeCount > 0 && own.toString().trim()) return { text: own.toString(), range: own.getRangeAt(0) };
  const withComposed = selection as Selection & { getComposedRanges?: (...args: unknown[]) => StaticRange[] };
  if (typeof withComposed.getComposedRanges !== 'function') return { text, range };
  let ranges: StaticRange[] = [];
  try {
    ranges = withComposed.getComposedRanges({ shadowRoots });
  } catch {
    try {
      ranges = withComposed.getComposedRanges(...shadowRoots); // the first form of the API: the roots as arguments
    } catch {
      return { text, range };
    }
  }
  const composed = toRange(doc, ranges[0]);
  if (!composed) return { text, range };
  // The text of the document selection, where the browser gives it, leaves out hidden text and keeps line breaks.
  return { text: text.trim() ? text : composed.toString(), range: composed };
}

/** Reads the selection of the page, as the app state holds it, or `null` when there is none to report. */
export function readSelection(
  doc: Document,
  shadowRoots: ShadowRoot[],
  options: ConversationSelectionOptions,
  regionOf?: (node: Node) => { id: string; label: string } | null
): ConversationSelectionInfo | null {
  const maxChars = options.max_chars ?? DEFAULT_MAX_CHARS;
  const contextChars = options.context_chars ?? DEFAULT_CONTEXT_CHARS;
  const root = options.root ?? null;

  let text: string;
  let node: Node;
  let field: string | undefined;
  let whole: string | undefined;

  const control = readControl(deepActiveElement(doc));
  if (control && 'blocked' in control) return null;
  if (control) {
    // Some browsers give the text of an input without the selection API (email) in the document selection.
    text = control.text ?? doc.getSelection()?.toString() ?? '';
    if (!text.trim()) return null;
    node = control.el;
    field = norm(labelOf(control.el as HTMLElement)) || undefined;
    whole = control.whole;
  } else {
    const found = selectionRange(doc, shadowRoots);
    if (!found || !found.text.trim()) return null;
    text = found.text;
    const range = found.range;
    node = range ? range.startContainer : (doc.getSelection()?.anchorNode ?? doc.body);
    if (range && touchesOff(range)) return null;
    const editor = closestComposed(node, '[contenteditable]:not([contenteditable=false]),[role=textbox]');
    if (editor && isSecretControl(editor)) return null;
    if (editor) field = norm(labelOf(editor as HTMLElement)) || undefined;
    const start = elementOf(range ? range.commonAncestorContainer : node);
    // The paragraph, list item or cell around the selection; never the whole page.
    const container = start
      ? (closestComposed(start, BLOCK_SELECTOR) ?? (start.matches('body,html') ? null : start))
      : null;
    whole = container ? (container as HTMLElement).innerText || container.textContent || '' : undefined;
  }
  if (root && !containsComposed(root, node)) return null;

  text = tidy(text);
  if (!text) return null;
  const truncated = text.length > maxChars;
  if (truncated) text = cut(text, maxChars);
  // The region of the page, where it has them, names the part of the page better than a heading.
  const region = regionOf?.(node) ?? null;
  const section = region ? cut(norm(region.label), MAX_SECTION_CHARS) : sectionOf(node, doc);
  const context = whole !== undefined ? around(tidy(whole), text, contextChars) : undefined;

  let info: ConversationSelectionInfo | null = compact({
    text,
    truncated: truncated || undefined,
    field,
    section: section && section !== field ? section : undefined,
    context,
    region: region?.id,
  });
  if (options.filter) {
    const elementNode = elementOf(node) ?? node;
    info = options.filter(info, elementNode) ?? null;
    if (!info || typeof info.text !== 'string' || !info.text) return null;
  }
  return fitSelection(info);
}

/** The selection, made to fit the size limit of an app-state name: first without context, then with less text. */
export function fitSelection(info: ConversationSelectionInfo): ConversationSelectionInfo {
  const fits = (value: ConversationSelectionInfo) => byteLength(JSON.stringify(value)) <= MAX_APP_STATE_BYTES;
  if (fits(info)) return info;
  const { context: _context, ...rest } = info;
  let smaller: ConversationSelectionInfo = rest;
  let text = smaller.text;
  while (!fits(smaller) && text.length > 0) {
    // Cut by the excess in bytes, at the average bytes per character of the text, and by one character at least.
    const excess = byteLength(JSON.stringify(smaller)) - MAX_APP_STATE_BYTES;
    const perChar = Math.max(1, byteLength(JSON.stringify(text)) / Math.max(1, text.length));
    text = cut(text, Math.max(0, Math.min(text.length - 1, Math.floor(text.length - excess / perChar))));
    smaller = { ...smaller, text, truncated: true };
  }
  return smaller;
}

/** Drops the keys whose value is `undefined`, so that the app state stays small. */
function compact<R>(value: { [K in keyof R]: R[K] | undefined }): R {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as R;
}

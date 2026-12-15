import { InteractionToolError } from '@soniox/core';
import type { ConversationRegionActions, ConversationRegions } from '@soniox/core';

/** The options of {@link BrowserConversation.addRegion}. */
export type ConversationRegionOptions = {
  /** The name of the region, as the user would say it, such as "Pro plan card". */
  label: string;
  /**
   * The id that Omnio uses for the region in the tools. Defaults to the `data-omnio-id` or `id` attribute of the
   * element, or a short form of the label.
   */
  id?: string | undefined;
  /** A hint for Omnio about the region, such as "€29 a month, 5 seats". */
  description?: string | undefined;
  /**
   * The id of the region that holds this one. Defaults to the nearest element above that is a region.
   */
  parent?: string | null | undefined;
  /** Replaces the actions of the web adapter: scroll into view, outline, focus and click. */
  actions?: ConversationRegionActions | undefined;
  /**
   * `'action'` for a control that Omnio may press with the `omnio_act` tool, as `data-omnio-action` marks it.
   * Only actions can be clicked.
   */
  kind?: 'region' | 'action' | undefined;
  /** For an action: Omnio must ask the user first, as `data-omnio-confirm` marks it. */
  confirm?: boolean | undefined;
  /** The app state with more about the region, and the key there, such as `form.signup` and `email`. */
  state?: string | undefined;
  key?: string | undefined;
};

/**
 * How the `omnio_show` tool points out a region (`point: true`). In every mode, the element carries `data-omnio-highlight` while the
 * highlight lasts, for the CSS of the page.
 *
 * - `'outline'`: an inline outline, `var(--omnio-highlight-outline, 3px solid #3b82f6)` with
 *   `var(--omnio-highlight-offset, 4px)`. The page changes it with these custom properties.
 * - `'attribute'`: only the attribute; the page styles `[data-omnio-highlight]` itself.
 * - A function: the page draws the highlight. It may return a function that removes it, which runs after
 *   `duration_ms`.
 */
export type ConversationRegionHighlight =
  'outline' | 'attribute' | ((element: Element, info: { id: string; duration_ms: number }) => void | (() => void));

/** A region that {@link BrowserConversation.addRegion} added. */
export type ConversationRegionHandle = {
  /** The id of the region. */
  readonly id: string;
  /** Changes the label, the description or the actions of the region. */
  update(options: Partial<Omit<ConversationRegionOptions, 'id'>>): void;
  /** Removes the region. */
  remove(): void;
};

type Tracked = {
  id: string;
  /** Whether `addRegion()` added it, rather than the watch of `data-omnio`. */
  explicit: boolean;
  options: ConversationRegionOptions;
};

const ATTRIBUTE = 'data-omnio';
const ACTION = 'data-omnio-action';
const ATTRIBUTES = [ATTRIBUTE, ACTION, 'data-omnio-confirm', 'data-omnio-id', 'data-omnio-description'];
const SELECTOR = `[${ATTRIBUTE}]:not([${ATTRIBUTE}="off"]),[${ACTION}]`;
const MAX_TEXT_LABEL = 80;
const FOCUSABLE =
  'input:not([type=hidden]):not([disabled]),select:not([disabled]),textarea:not([disabled]),button:not([disabled]),' +
  'a[href],[tabindex]:not([tabindex="-1"]),[contenteditable]:not([contenteditable=false])';
/** How long a tool waits for an element to come into view before it reports a failure, in milliseconds. */
const SHOW_TIMEOUT_MS = 2000;

/** Fine steps, so that a region much taller than the screen still reports as the user scrolls through it. */
const THRESHOLDS = Array.from({ length: 21 }, (_, i) => i / 20);

/**
 * The web adapter of the region registry: it reports the elements of the page to the registry of `@soniox/core`.
 *
 * - Visibility: one `IntersectionObserver` over the regions, which the browser computes off the main path. The
 *   adapter reads no layout and listens to no scroll.
 * - Focus, press and pointer: one listener each for `focusin`, `focusout`, `pointerdown` and `pointerover` on the
 *   document. The pointer counts only on a device with a fine pointer, and the registry waits for the pointer to rest.
 * - Discovery of `data-omnio="<label>"`: one scan at the start, then a `MutationObserver` that looks only at the
 *   added and changed elements, batched once per animation frame.
 *
 * @internal Created by `BrowserConversation.regions`.
 */
export class DomRegions {
  private readonly registry: ConversationRegions;
  private readonly doc: Document;
  private readonly byElement = new Map<Element, Tracked>();
  private readonly byId = new Map<string, Element>();
  private readonly observer: IntersectionObserver | null;
  private mutations: MutationObserver | null = null;
  private watchRoot: Element | null = null;
  private pending: { added: Set<Element>; removed: boolean; frame: number | null } = {
    added: new Set(),
    removed: false,
    frame: null,
  };
  private readonly finePointer: boolean;
  private highlightTimers = new Map<Element, { timer: ReturnType<typeof setTimeout>; restore: () => void }>();
  private stopped = false;

  private readonly onFocusIn = (event: Event): void => {
    this.registry.focus(this.regionOf(event.target));
  };
  private readonly onFocusOut = (event: Event): void => {
    // Focus that moves to another element sends `focusin` there; focus that leaves for nothing does not.
    if (!(event as FocusEvent).relatedTarget) this.registry.focus(null);
  };
  private readonly onPointerDown = (event: Event): void => {
    const id = this.regionOf(event.target);
    if (id) this.registry.press(id);
  };
  private readonly onPointerOver = (event: Event): void => {
    if ((event as PointerEvent).pointerType && (event as PointerEvent).pointerType !== 'mouse') return;
    this.registry.hover(this.regionOf(event.target));
  };
  private readonly onPointerLeave = (event: Event): void => {
    if (!(event as PointerEvent).relatedTarget) this.registry.hover(null);
  };

  private readonly highlightMode: ConversationRegionHighlight;

  constructor(registry: ConversationRegions, doc: Document, highlight: ConversationRegionHighlight = 'outline') {
    this.registry = registry;
    this.highlightMode = highlight;
    this.doc = doc;
    const view = doc.defaultView;
    this.finePointer = Boolean(view?.matchMedia?.('(pointer: fine)').matches);
    const IO = view?.IntersectionObserver ?? globalThis.IntersectionObserver;
    this.observer =
      typeof IO === 'function' ? new IO((entries) => this.onIntersect(entries), { threshold: THRESHOLDS }) : null;
    doc.addEventListener('focusin', this.onFocusIn, true);
    doc.addEventListener('focusout', this.onFocusOut, true);
    doc.addEventListener('pointerdown', this.onPointerDown, true);
    if (this.finePointer) {
      doc.addEventListener('pointerover', this.onPointerOver, true);
      doc.addEventListener('pointerout', this.onPointerLeave, true);
    }
    registry.setOrder((a, b) => {
      const ea = this.byId.get(a);
      const eb = this.byId.get(b);
      if (!ea || !eb || ea === eb) return 0;
      return ea.compareDocumentPosition(eb) & 4 /* DOCUMENT_POSITION_FOLLOWING */ ? -1 : 1;
    });
  }

  /** The number of elements that the adapter reports. */
  get size(): number {
    return this.byElement.size;
  }

  /** Adds an element as a region, for the React adapter and for the application. */
  add(element: Element, options: ConversationRegionOptions): ConversationRegionHandle {
    if (!element || typeof element.getAttribute !== 'function') throw new TypeError('addRegion needs an element');
    if (!options || typeof options.label !== 'string' || !options.label.trim()) {
      throw new TypeError('addRegion needs a label');
    }
    const old = this.byElement.get(element);
    if (old) this.drop(element);
    const tracked = this.track(element, options, true);
    // React adds the regions inside before the ones around them: find the parents again after this frame.
    this.scheduleReparent();
    const handle: ConversationRegionHandle = {
      id: tracked.id,
      update: (changes) => {
        if (this.byElement.get(element) !== tracked) return;
        tracked.options = { ...tracked.options, ...changes };
        this.push(element, tracked);
      },
      remove: () => {
        if (this.byElement.get(element) === tracked) this.drop(element);
      },
    };
    return handle;
  }

  /** The id of the region that holds a node, or `null`. An element with `data-omnio="off"` stops the search. */
  regionOf(target: EventTarget | Node | null): string | null {
    let el: Element | null =
      target && (target as Node).nodeType === 1
        ? (target as Element)
        : ((target as Node | null)?.parentElement ?? null);
    for (; el; el = el.parentElement ?? hostOf(el)) {
      if (el.getAttribute(ATTRIBUTE) === 'off') return null;
      const tracked = this.byElement.get(el);
      if (tracked) return tracked.id;
    }
    return null;
  }

  /** The region that holds a node, with its label, for the selection. */
  regionInfo(target: Node | null): { id: string; label: string } | null {
    const id = this.regionOf(target);
    const region = id ? this.registry.get(id) : undefined;
    return id && region ? { id, label: region.label } : null;
  }

  /** Starts to find the elements with `data-omnio` in `root`, and to follow the changes of the page. */
  watch(root: Element = this.doc.documentElement): void {
    if (this.stopped || this.mutations) return;
    const Observer = this.doc.defaultView?.MutationObserver;
    if (typeof Observer !== 'function') return;
    this.watchRoot = root;
    this.mutations = new Observer((records) => this.onMutations(records));
    this.mutations.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ATTRIBUTES });
    this.scan(root);
  }

  /** Stops the watch of `data-omnio`, and removes the regions that it found. */
  unwatch(): void {
    this.mutations?.disconnect();
    this.mutations = null;
    this.watchRoot = null;
    if (this.pending.frame !== null) this.cancelFrame(this.pending.frame);
    this.pending = { added: new Set(), removed: false, frame: null };
    for (const [element, tracked] of Array.from(this.byElement)) {
      if (!tracked.explicit) this.drop(element);
    }
  }

  /** Stops everything: the watch, the listeners and the observer. */
  stop(): void {
    if (this.stopped) return;
    this.unwatch();
    for (const element of Array.from(this.byElement.keys())) this.drop(element);
    this.observer?.disconnect();
    this.doc.removeEventListener('focusin', this.onFocusIn, true);
    this.doc.removeEventListener('focusout', this.onFocusOut, true);
    this.doc.removeEventListener('pointerdown', this.onPointerDown, true);
    this.doc.removeEventListener('pointerover', this.onPointerOver, true);
    this.doc.removeEventListener('pointerout', this.onPointerLeave, true);
    for (const { timer, restore } of this.highlightTimers.values()) {
      clearTimeout(timer);
      restore();
    }
    this.highlightTimers.clear();
    if (this.reparentFrame !== null) this.cancelFrame(this.reparentFrame);
    this.reparentFrame = null;
    this.registry.setOrder(null);
    this.stopped = true;
  }

  // ---------------------------------------------------------------------------

  private scan(root: Element): void {
    if (root.matches(SELECTOR)) this.found(root);
    for (const el of Array.from(root.querySelectorAll(SELECTOR))) this.found(el);
  }

  /** An element with `data-omnio` or `data-omnio-action` that the watch found or that changed. */
  private found(el: Element): void {
    const tracked = this.byElement.get(el);
    if (tracked?.explicit) return; // `addRegion()` owns it
    const isAction = el.hasAttribute(ACTION);
    const named = (el.getAttribute(ATTRIBUTE) ?? '').trim();
    // An action takes its label from `data-omnio-action`, else `data-omnio`, else its accessible name or its text.
    const label = isAction
      ? (el.getAttribute(ACTION) ?? '').trim() ||
        (named !== 'off' ? named : '') ||
        (el.getAttribute('aria-label') ?? '').trim() ||
        (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_LABEL)
      : named;
    if (!label || named === 'off' || el.closest('[data-omnio="off"]')) {
      if (tracked) this.drop(el);
      return;
    }
    const options: ConversationRegionOptions = {
      label,
      id: el.getAttribute('data-omnio-id') ?? undefined,
      description: el.getAttribute('data-omnio-description') ?? undefined,
      kind: isAction ? 'action' : undefined,
      confirm: isAction && el.hasAttribute('data-omnio-confirm') ? true : undefined,
    };
    // An action whose name changed, such as "Next" that turns into "Create account" on the last step, gets the new id.
    const wanted = options.id || attributeId(el) || (isAction ? slug(label) : tracked?.id);
    if (tracked && wanted && (tracked.id === wanted || tracked.id.startsWith(`${wanted}-`))) {
      tracked.options = options;
      this.push(el, tracked);
      return;
    }
    if (tracked) this.drop(el);
    this.track(el, options, false);
  }

  private track(el: Element, options: ConversationRegionOptions, explicit: boolean): Tracked {
    const id = this.uniqueId(options.id || attributeId(el) || slug(options.label));
    const tracked: Tracked = { id, explicit, options };
    this.byElement.set(el, tracked);
    this.byId.set(id, el);
    this.push(el, tracked);
    this.observer?.observe(el);
    return tracked;
  }

  /** Sends the label, the parent and the actions of a region to the registry. */
  private push(el: Element, tracked: Tracked): void {
    const { options } = tracked;
    this.registry.set(tracked.id, {
      label: options.label,
      description: options.description,
      parent: options.parent !== undefined ? options.parent : this.parentOf(el),
      actions: { ...this.actionsFor(el, tracked.id, options.kind === 'action'), ...options.actions },
      kind: options.kind ?? 'region',
      confirm: options.confirm ?? false,
      state: options.state,
      key: options.key,
      // Without an IntersectionObserver, every region counts as visible.
      visible: this.observer ? (this.registry.get(tracked.id)?.visible ?? 0) : undefined,
    });
  }

  private drop(el: Element): void {
    const tracked = this.byElement.get(el);
    if (!tracked) return;
    this.byElement.delete(el);
    if (this.byId.get(tracked.id) === el) this.byId.delete(tracked.id);
    this.observer?.unobserve(el);
    this.registry.delete(tracked.id);
  }

  private parentOf(el: Element): string | null {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const tracked = this.byElement.get(p);
      if (tracked) return tracked.id;
    }
    return null;
  }

  private uniqueId(base: string): string {
    const root = base.slice(0, 48) || 'region';
    if (!this.byId.has(root)) return root;
    for (let n = 2; ; n++) {
      const id = `${root}-${n}`;
      if (!this.byId.has(id)) return id;
    }
  }

  private onIntersect(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      const tracked = this.byElement.get(entry.target);
      if (!tracked) continue;
      const root = entry.rootBounds;
      const viewport =
        root && root.width * root.height > 0
          ? root.width * root.height
          : (this.doc.defaultView?.innerWidth ?? 0) * (this.doc.defaultView?.innerHeight ?? 0);
      const rect = entry.intersectionRect;
      const coverage = entry.isIntersecting && viewport > 0 ? Math.min(1, (rect.width * rect.height) / viewport) : 0;
      this.registry.report(tracked.id, entry.isIntersecting ? round(entry.intersectionRatio) : 0, round(coverage));
    }
  }

  private onMutations(records: MutationRecord[]): void {
    const pending = this.pending;
    for (const record of records) {
      if (record.type === 'attributes') {
        pending.added.add(record.target as Element);
        continue;
      }
      for (const node of Array.from(record.addedNodes)) if (node.nodeType === 1) pending.added.add(node as Element);
      if (record.removedNodes.length > 0) pending.removed = true;
    }
    if (pending.frame === null && (pending.added.size > 0 || pending.removed)) {
      pending.frame = this.requestFrame(() => this.flushMutations());
    }
  }

  private flushMutations(): void {
    const { added, removed } = this.pending;
    this.pending = { added: new Set(), removed: false, frame: null };
    if (!this.mutations) return;
    let reparent = false;
    if (removed) {
      for (const [el, tracked] of Array.from(this.byElement)) {
        if (el.isConnected) continue;
        // An element that `addRegion()` added stays until the application removes it, as React may move it.
        if (tracked.explicit) continue;
        this.drop(el);
        reparent = true;
      }
    }
    for (const el of added) {
      if (!el.isConnected) continue;
      if (this.watchRoot && !this.watchRoot.contains(el)) continue;
      const before = this.byElement.size;
      const tracked = this.byElement.get(el);
      if (tracked && !tracked.explicit && !el.matches(SELECTOR)) this.drop(el);
      if (el.getAttribute(ATTRIBUTE) === 'off') {
        // An element that turns `data-omnio="off"` takes its subtree out.
        for (const inner of Array.from(el.querySelectorAll(SELECTOR))) {
          if (this.byElement.get(inner)?.explicit === false) this.drop(inner);
        }
      } else {
        this.scan(el);
      }
      if (this.byElement.size !== before) reparent = true;
    }
    // A region that appeared around others, or that went away, changes their parents.
    if (reparent) this.reparent();
  }

  private reparentFrame: number | null = null;

  private scheduleReparent(): void {
    if (this.reparentFrame !== null) return;
    this.reparentFrame = this.requestFrame(() => {
      this.reparentFrame = null;
      if (!this.stopped) this.reparent();
    });
  }

  /** Sends the parent of each region again, where the nearest region above it changed. */
  private reparent(): void {
    for (const [el, tracked] of this.byElement) {
      if (tracked.options.parent !== undefined) continue;
      if (this.registry.get(tracked.id)?.parent !== this.parentOf(el)) this.push(el, tracked);
    }
  }

  private requestFrame(fn: () => void): number {
    const view = this.doc.defaultView;
    if (view && typeof view.requestAnimationFrame === 'function') return view.requestAnimationFrame(fn);
    return setTimeout(fn, 16) as unknown as number;
  }

  private cancelFrame(handle: number): void {
    const view = this.doc.defaultView;
    if (view && typeof view.cancelAnimationFrame === 'function') view.cancelAnimationFrame(handle);
    else clearTimeout(handle);
  }

  private actionsFor(el: Element, id: string, isAction: boolean): ConversationRegionActions {
    const scroll = (): void => {
      const reduce = this.doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const tall = (el.getBoundingClientRect?.().height ?? 0) > (this.doc.defaultView?.innerHeight ?? Infinity) * 0.8;
      el.scrollIntoView?.({ behavior: reduce ? 'auto' : 'smooth', block: tall ? 'start' : 'center' });
    };
    const label = (): string => this.registry.get(id)?.label ?? id;
    // In view: most of the element, or a tall element that fills half of the viewport; `null` without
    // IntersectionObserver, when the registry does not know.
    const inView = (): boolean | null => {
      const region = this.registry.get(id);
      if (!region || region.visible === undefined) return null;
      return region.visible >= 0.6 || (region.coverage ?? 0) >= 0.5;
    };
    // The tool answers only once the element is in view, as Omnio's result must say what the user sees.
    const bringIntoView = async (): Promise<void> => {
      if (!el.isConnected) throw new InteractionToolError(`"${label()}" is no longer in the app.`);
      const now = inView();
      if (now === true) return;
      scroll();
      if (now === null) return;
      const until = Date.now() + SHOW_TIMEOUT_MS;
      while (inView() !== true) {
        if (Date.now() >= until || !el.isConnected) {
          throw new InteractionToolError(`"${label()}" could not be brought into view.`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      // Then let a smooth scroll come to rest, so that the result describes where the element ends up.
      let top = el.getBoundingClientRect().top;
      while (Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        const next = el.getBoundingClientRect().top;
        if (Math.abs(next - top) < 1) break;
        top = next;
      }
    };
    return {
      show: bringIntoView,
      point: async ({ duration_ms }) => {
        await bringIntoView();
        this.highlight(el, id, duration_ms);
      },
      focus: async () => {
        const target = (el.matches(FOCUSABLE) ? el : el.querySelector(FOCUSABLE)) as HTMLElement | null;
        if (!target || typeof target.focus !== 'function') return false;
        target.focus({ preventScroll: true });
        await bringIntoView();
        const active = this.doc.activeElement;
        return active === target || (!!active && target.contains(active));
      },
      activate: isAction
        ? async () => {
            if ((el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true') {
              throw new InteractionToolError(`"${label()}" is disabled now.`);
            }
            await bringIntoView();
            if (typeof (el as HTMLElement).click === 'function') (el as HTMLElement).click();
            else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          }
        : undefined,
    };
  }

  /** Shows the highlight of an element for a while, as the `highlight` option asks. */
  private highlight(el: Element, id: string, duration: number): void {
    const running = this.highlightTimers.get(el);
    if (running) {
      clearTimeout(running.timer);
      running.restore();
    }
    el.setAttribute('data-omnio-highlight', '');
    let undo: (() => void) | void = undefined;
    const mode = this.highlightMode;
    if (typeof mode === 'function') {
      try {
        undo = mode(el, { id, duration_ms: duration });
      } catch {
        // The page's highlight must not fail the tool: the attribute still shows it.
      }
    } else if (mode === 'outline' && (el as HTMLElement).style) {
      const style = (el as HTMLElement).style;
      const saved = (['outline', 'outline-offset'] as const).map(
        (name) => [name, style.getPropertyValue(name), style.getPropertyPriority(name)] as const
      );
      style.setProperty('outline', 'var(--omnio-highlight-outline, 3px solid #3b82f6)');
      style.setProperty('outline-offset', 'var(--omnio-highlight-offset, 4px)');
      undo = () => {
        for (const [name, value, priority] of saved) {
          if (value) style.setProperty(name, value, priority);
          else style.removeProperty(name);
        }
      };
    }
    const restore = (): void => {
      el.removeAttribute('data-omnio-highlight');
      if (typeof undo === 'function') {
        try {
          undo();
        } catch {
          // ignore
        }
      }
    };
    const timer = setTimeout(() => {
      this.highlightTimers.delete(el);
      restore();
    }, duration);
    this.highlightTimers.set(el, { timer, restore });
  }
}

function hostOf(el: Element): Element | null {
  const root = el.getRootNode?.() as ShadowRoot | Document | undefined;
  return root && 'host' in root ? root.host : null;
}

function attributeId(el: Element): string | undefined {
  const id = el.getAttribute('id');
  return id && id.length <= 64 && /^[A-Za-z0-9_.:-]+$/.test(id) ? id : undefined;
}

/** A short id from a label: "Pro plan card" → "pro-plan-card". */
function slug(label: string): string {
  return label
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

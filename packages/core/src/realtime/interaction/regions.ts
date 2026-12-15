import type { ConversationAppStateContent, ConversationLogEntry } from '../../types/interaction-helpers.js';

import { InteractionToolError } from './tools.js';
import { askToConfirm, ON_SCREEN, type OmnioConfirm } from './ui-action.js';

/**
 * What an application tells the registry about a region: an item of the user's view that Omnio can name, such as
 * "Pricing" or "Pro plan card". A region can be a part of a web page, a screen of a mobile app, an object in VR or a
 * part of a machine. See {@link ConversationRegions}.
 */
export type ConversationRegionInput = {
  /** The name of the region, as the user would say it, such as "Pro plan card". */
  label: string;
  /** A hint for Omnio about the region, such as "€29 a month, 5 seats". */
  description?: string | undefined;
  /** The id of the region that holds this one, such as the id of "Pricing" for "Pro plan card". */
  parent?: string | null | undefined;
  /**
   * The share of the region that the user can see, from 0 to 1, such as `IntersectionObserver` reports it. Leave it out
   * for a region whose visibility the application does not know: the registry then treats the region as visible.
   */
  visible?: number | undefined;
  /** The share of the user's view that the region fills, from 0 to 1. The registry ranks the regions by it. */
  coverage?: number | undefined;
  /** What `omnio_show` and `omnio_act` do with the region. */
  actions?: ConversationRegionActions | undefined;
  /**
   * `'action'` for a control that Omnio may press with the `omnio_act` tool, such as "Add to cart". Only actions
   * can be activated, so the marks of the app are the allowlist. The app state lists the actions in view apart from
   * the other regions.
   */
  kind?: 'region' | 'action' | undefined;
  /**
   * For an action: the user must say yes first. Without the app's `confirm_action` hook, Omnio asks by voice and passes
   * `confirmed: true`; with the hook, the hook asks the user.
   */
  confirm?: boolean | undefined;
  /**
   * The app state that holds more about the region, such as `form.signup` for a field of a form, and the key there,
   * such as `email`. Omnio reads the value and the error of a field there.
   */
  state?: string | undefined;
  key?: string | undefined;
};

/**
 * The actions that Omnio can take on a region with the region tools. Each adapter brings its own, as fits its
 * platform: the web adapter scrolls to the element, outlines it, focuses it and clicks it; a VR app may turn the
 * camera and draw a pointer; a robot may turn and point. A missing action makes its tool fail with a message for
 * Omnio.
 */
export type ConversationRegionActions = {
  /**
   * Brings the region into the user's view, such as by a scroll, a pan or a change of screen. A platform where the
   * user turns to look, such as VR or a robot, can return whether the region is in view and which way it is, such as
   * `{ in_view: false, direction: 'behind you, on the left' }`: Omnio then tells the user where to look.
   */
  show?: (() => void | ConversationShowReport | Promise<void | ConversationShowReport>) | undefined;
  /** Points the region out to the user for a while, such as with an outline, a glow or a gesture. Shows it first. */
  point?: ((options: { duration_ms: number }) => void | Promise<void>) | undefined;
  /** Makes the region ready for the user's input. Returns `false` when it holds nothing that can take it. */
  focus?: (() => boolean | void | Promise<boolean | void>) | undefined;
  /**
   * Triggers an action, such as a press, a tap or a select. Throws with a message for Omnio when the action cannot
   * run, such as when it is disabled.
   */
  activate?: (() => void | Promise<void>) | undefined;
};

/** Where a region is, as a `show` action of a spatial platform reports it. */
export type ConversationShowReport = { in_view?: boolean | undefined; direction?: string | undefined };

/**
 * A place of the app that `omnio_show` opens, such as a page, a screen, a room or a mode. See
 * {@link ConversationRegions.setNavigation}.
 */
export type ConversationRoute = {
  /** The id that Omnio passes to the tool, such as `pricing`. */
  id: string;
  /** The name of the place, as the user would say it, such as "Pricing". */
  label: string;
  description?: string | undefined;
  /** What the app's `navigate` function receives. @defaultValue the `id` */
  path?: string | undefined;
  /**
   * Whether Omnio may open the place now: `true`, or the reason that it cannot, such as "Choose the flights first".
   * The app state `navigation` shows the reason, and the tool refuses with it. Tabs and steps of a wizard are places
   * too.
   */
  can_open?: (() => boolean | string) | undefined;
};

/** The navigation of the app, for `omnio_show` and `omnio_look`. See {@link ConversationRegions.setNavigation}. */
export type ConversationNavigation = {
  /** The places that Omnio may open. Omnio sees them in the app state `navigation`, under `places`. */
  routes: readonly ConversationRoute[];
  /**
   * Opens a place through the app's router, such as `(path) => router.push(path)`. Return `false`, or throw, to
   * refuse; a thrown `InteractionToolError` tells Omnio why.
   */
  navigate: (path: string, route: ConversationRoute | null) => void | boolean | Promise<void | boolean>;
  /**
   * Whether Omnio may open a path that is not one of the routes, such as `/orders/1042`. The app's `navigate`
   * function then decides.
   *
   * @defaultValue false
   */
  allow_any_path?: boolean | undefined;
};

/** A region as the app state shows it. */
export type ConversationViewItem = {
  id: string;
  label: string;
  /** The labels of the regions that hold this one, outermost first, joined with " › ". */
  in?: string;
  description?: string;
  /** The app state with more about the region, and the key there, such as `form.signup` and `email`. */
  state?: string;
  key?: string;
  /**
   * An action that the user must confirm: `true` when Omnio asks by voice and passes `confirmed: true`, or the text
   * of `ON_SCREEN` when the app's `confirm_action` hook asks the user, and Omnio runs it at once.
   */
  confirm?: true | string;
};

/** How the registry chose the region that "this" means. */
export type ConversationViewPointer = ConversationViewItem & {
  /**
   * - `pointer`: the user pointed at the region for a moment, such as with the mouse, the gaze or a finger.
   * - `press`: the user pressed the region, such as with a click, a tap or a select.
   * - `focus`: the region holds the input focus.
   * - `view`: no signal of the user; the region fills most of the view.
   */
  by: 'pointer' | 'press' | 'focus' | 'view';
};

/** The app state `view`: what the user sees and points at. See {@link ConversationRegions}. */
export type ConversationViewState = {
  /** The place of the app that the user is at, such as a page, a screen or a room, as set with `setPlace()`. */
  place?: { id?: string; label: string; description?: string };
  /**
   * The region that "this" or "that" most likely means. While the user speaks, the registry keeps the region that it
   * chose when the user started, so a scroll, or a move of the pointer to the talk button, does not change it.
   */
  this?: ConversationViewPointer;
  /** The regions in view, in the order of the app, at most `max_visible`. */
  visible?: ConversationViewItem[];
  /** The actions in view that `omnio_act` can press, in the order of the app, at most `max_actions`. */
  actions?: ConversationViewItem[];
  /** The region that holds the input focus. */
  focus?: ConversationViewItem;
  /** The region that the user pointed at last. */
  pointer?: ConversationViewItem;
  /** The region that the user pressed last. */
  pressed?: ConversationViewItem;
};

/** The options of {@link ConversationRegions}. */
export type ConversationRegionsOptions = {
  /**
   * The app-state name.
   *
   * @defaultValue `'view'`
   */
  name?: string | undefined;
  /**
   * The most visible regions that the app state lists.
   *
   * @defaultValue 8
   */
  max_visible?: number | undefined;
  /**
   * The most actions in view that the app state lists.
   *
   * @defaultValue 12
   */
  max_actions?: number | undefined;
  /**
   * How long the pointer must rest on a region before the region counts as pointed at, in milliseconds.
   *
   * @defaultValue 700
   */
  dwell_ms?: number | undefined;
  /**
   * How long a press, a rest of the pointer or the focus counts for "this", in milliseconds.
   *
   * @defaultValue 30000
   */
  attention_ms?: number | undefined;
  /**
   * How far back from the moment that the server first hears the user the registry looks for "this", in
   * milliseconds. The server hears the first word a little after the user starts, and the pointer may have moved by
   * then.
   *
   * @defaultValue 600
   */
  lookback_ms?: number | undefined;
  /**
   * The longest time that the registry keeps "this" fixed for one utterance, in milliseconds.
   *
   * @defaultValue 20000
   */
  freeze_ms?: number | undefined;
  /**
   * The wait after a change before the registry ranks the regions again, in milliseconds. The app state waits
   * its own debounce on top.
   *
   * @defaultValue 100
   */
  update_ms?: number | undefined;
  /**
   * Makes an item reachable before Omnio shows or focuses it, such as by a turn of the page of a list, the open of a
   * folded section or a switch of tab. The registry calls it with the id that Omnio asked for, and the ids of the
   * items that hold it, outermost first, when the item is not registered, or not in view. Return `false` when the app
   * cannot reveal it. The registry then waits, up to 1.5 s, for the item to be registered.
   */
  reveal?: ((id: string, parents: string[]) => void | boolean | Promise<void | boolean>) | undefined;
  /** The clock, for tests. */
  now?: (() => number) | undefined;
};

/** @internal What the registry needs from the conversation. */
export type ConversationRegionsHost = {
  setAppState: (name: string, content: ConversationAppStateContent) => void;
  /** Sends the pending app state now, at the start of an utterance. */
  flush?: (() => void) | undefined;
  /** Called once by `stop()`, so that the adapters stop too. */
  stopped?: (() => void) | undefined;
  /** The app's confirmation of a control with `confirm`, after Omnio passes `confirmed: true`. */
  confirm?: OmnioConfirm | undefined;
};

type Signal = 'pointer' | 'press' | 'focus';
type Mark = { id: string | null; at: number };
type Region = ConversationRegionInput & { id: string; seq: number };

const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const MAX_LABEL_CHARS = 80;
const MAX_DESCRIPTION_CHARS = 200;
const MAX_BYTES = 4000;
const HISTORY = 8;
/** A region with less than this share in view does not count as visible. */
const MIN_VISIBLE = 0.05;

/**
 * The region registry: the items of the user's view that Omnio can name, and what the user does with them.
 *
 * The registry knows no DOM and no platform. Adapters report regions and simple facts about them: how much of each
 * the user sees, which one holds the focus, which one the user pressed, and which one the user points at. The web adapter of
 * `@soniox/client` finds the elements with `data-omnio="<label>"`, the React adapter registers `<OmnioRegion>`, and an
 * application can call {@link ConversationRegions.set} itself for a canvas, a map, a native view or a 3D scene.
 *
 * The registry ranks the regions and writes one app state, `view` (see {@link ConversationViewState}), only when
 * the result changes. When the user starts to speak, it fixes the region that "this" means, from the most recent
 * rest of the pointer, press or focus, or else the region that fills most of the view.
 *
 * Omnio sees the regions with `omnio_look`, shows, points out and focuses them with `omnio_show`, and presses the
 * actions with `omnio_act` (see `omnioUiTools`).
 */
export class ConversationRegions {
  /** The app-state name. */
  readonly name: string;

  private readonly host: ConversationRegionsHost;
  private readonly maxVisible: number;
  private readonly maxActions: number;
  private readonly reveal: ConversationRegionsOptions['reveal'];
  private navigation: ConversationNavigation | null = null;
  private lastNavigation = 'null';
  private readonly dwellMs: number;
  private readonly attentionMs: number;
  private readonly lookbackMs: number;
  private readonly freezeMs: number;
  private readonly updateMs: number;
  private readonly now: () => number;
  private readonly regions = new Map<string, Region>();
  private readonly history: Record<Signal, Mark[]> = { pointer: [], press: [], focus: [] };
  private seq = 0;
  private place: ConversationViewState['place'] | undefined;
  private hovered: string | null = null;
  private dwellTimer: ReturnType<typeof setTimeout> | null = null;
  private updateTimer: ReturnType<typeof setTimeout> | null = null;
  private frozen: { pointer: ConversationViewPointer | null; timer: ReturnType<typeof setTimeout> } | null = null;
  private compare: ((a: string, b: string) => number) | null = null;
  private state: ConversationViewState | null = null;
  private last = 'null';
  private active = true;
  private readonly listeners = new Set<() => void>();

  /** @internal Use `BrowserConversation.regions`, or the conversation of the platform. */
  constructor(options: ConversationRegionsOptions, host: ConversationRegionsHost) {
    const name = options.name ?? 'view';
    if (!NAME_PATTERN.test(name)) {
      throw new TypeError(`Invalid app-state name "${name}": use 1 to 64 letters, digits, "_", "." or "-"`);
    }
    for (const key of [
      'max_visible',
      'max_actions',
      'dwell_ms',
      'attention_ms',
      'lookback_ms',
      'freeze_ms',
      'update_ms',
    ] as const) {
      const value = options[key];
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < 0)) {
        throw new TypeError(`\`${key}\` must be a non-negative number`);
      }
    }
    this.name = name;
    this.host = host;
    this.maxVisible = options.max_visible ?? 8;
    this.maxActions = options.max_actions ?? 12;
    this.reveal = options.reveal;
    this.dwellMs = options.dwell_ms ?? 700;
    this.attentionMs = options.attention_ms ?? 30_000;
    this.lookbackMs = options.lookback_ms ?? 600;
    this.freezeMs = options.freeze_ms ?? 20_000;
    this.updateMs = options.update_ms ?? 100;
    this.now = options.now ?? (() => Date.now());
  }

  /** The app state that the registry wrote last, or `null` while it holds no region. */
  get current(): ConversationViewState | null {
    return this.state;
  }

  /** The number of regions. */
  get size(): number {
    return this.regions.size;
  }

  /**
   * Adds a region, or changes it. The fields that the call leaves out keep their values, except `label`.
   *
   * @param id - The id that Omnio uses for the region in the tools: short, stable and unique, such as `pricing`.
   */
  set(id: string, region: ConversationRegionInput): void {
    if (typeof id !== 'string' || !id) throw new TypeError('A region needs an id');
    if (!region || typeof region.label !== 'string') throw new TypeError(`The region "${id}" needs a label`);
    const old = this.regions.get(id);
    const next: Region = { ...old, ...withoutUndefined(region), id, seq: old?.seq ?? ++this.seq };
    this.regions.set(id, next);
    this.schedule();
  }

  /** Changes the visibility of a region: the share of it in view, and the share of the view it fills. */
  report(id: string, visible: number, coverage?: number): void {
    const region = this.regions.get(id);
    if (!region) return;
    if (region.visible === visible && region.coverage === coverage) return;
    region.visible = visible;
    region.coverage = coverage;
    this.schedule();
  }

  /** Removes a region. */
  delete(id: string): void {
    if (!this.regions.delete(id)) return;
    if (this.hovered === id) this.hover(null);
    this.schedule();
  }

  /** The region of an id. */
  get(id: string): Readonly<ConversationRegionInput & { id: string }> | undefined {
    return this.regions.get(id);
  }

  /** The ids of the regions. */
  ids(): string[] {
    return Array.from(this.regions.keys());
  }

  /**
   * Sets the place of the app that the user is at, such as the page, screen or room "Checkout", or `null` when the
   * application has none.
   */
  setPlace(place: string | { id?: string; label: string; description?: string } | null): void {
    const next = place === null ? undefined : typeof place === 'string' ? { label: place } : place;
    this.place = next
      ? withoutUndefined<NonNullable<ConversationViewState['place']>>({
          id: next.id,
          label: cut(next.label, MAX_LABEL_CHARS),
          description: next.description ? cut(next.description, MAX_DESCRIPTION_CHARS) : undefined,
        })
      : undefined;
    this.schedule();
  }

  /** Reports the region that holds the keyboard focus, or `null`. */
  focus(id: string | null): void {
    this.mark('focus', id);
  }

  /** Reports a press of a region, such as a click, a tap or a select. */
  press(id: string): void {
    this.mark('press', id, true);
  }

  /**
   * Reports the region that the user points at, such as with the mouse or the gaze, or `null`. The region counts as
   * pointed at once the pointer rests on it for `dwell_ms`. A pointer that passes over a region does not count.
   */
  hover(id: string | null): void {
    if (id === this.hovered) return;
    this.hovered = id;
    if (this.dwellTimer !== null) clearTimeout(this.dwellTimer);
    this.dwellTimer = null;
    if (id === null) return;
    this.dwellTimer = setTimeout(() => {
      this.dwellTimer = null;
      if (this.hovered === id) this.mark('pointer', id);
    }, this.dwellMs);
  }

  /**
   * Fixes the region that "this" means, as the user starts to speak or to type. The conversation calls this method
   * when the server first hears the user; a push-to-talk button can call it when the user presses it.
   *
   * The registry keeps that region in `this` until {@link ConversationRegions.release}, the next call, or
   * `freeze_ms`, and sends the app state at once.
   *
   * @param lookback_ms - How far back the user started, in milliseconds. Defaults to the `lookback_ms` option.
   */
  freeze(lookback_ms: number = this.lookbackMs): void {
    if (!this.active) return;
    if (this.frozen) clearTimeout(this.frozen.timer);
    const pointer = this.resolve(this.now() - lookback_ms);
    this.frozen = { pointer, timer: setTimeout(() => this.release(), this.freezeMs) };
    this.update();
    this.host.flush?.();
  }

  /** Lets "this" follow the user again, after Omnio has answered. */
  release(): void {
    if (!this.frozen) return;
    clearTimeout(this.frozen.timer);
    this.frozen = null;
    this.schedule();
  }

  /**
   * Registers a listener for changes of {@link ConversationRegions.current}.
   *
   * @returns A function that removes the listener.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Ranks the regions and writes the app state now, without the wait of `update_ms`. */
  update(): void {
    if (!this.active) return;
    if (this.updateTimer !== null) clearTimeout(this.updateTimer);
    this.updateTimer = null;
    const state = fitView(this.compose());
    const json = JSON.stringify(state);
    if (json === this.last) return;
    this.last = json;
    this.state = state;
    this.host.setAppState(this.name, state);
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch {
        // A listener of the application must not stop the registry.
      }
    }
  }

  /**
   * Runs a region tool: finds the region by its id, or by its label, and runs its action.
   *
   * @internal The conversation answers the region tools with this method.
   */
  async act(
    tool: 'show' | 'focus' | 'activate',
    args: { target?: unknown; targets?: unknown; point?: unknown; duration_ms?: unknown; confirmed?: unknown }
  ): Promise<{
    target: ConversationViewItem;
    targets?: ConversationViewItem[];
    not_shown?: Record<string, string>;
    done: string;
    in_view?: boolean;
    direction?: string;
  }> {
    if (tool === 'activate') return this.activate(args);
    const wanted: unknown[] =
      Array.isArray(args?.targets) && args.targets.length > 0 ? (args.targets as unknown[]) : [args?.target];
    if (tool === 'focus' || wanted.length === 1) return this.actOne(tool, wanted[0], args);
    // Several items: point out those in view, and leave the others, as going to one would take the user away from what
    // they see. With none in view, show the first that can be reached, and point them all out. One that can't be
    // shown doesn't stop the others; the result says why it wasn't shown.
    const several = wanted.slice(0, 8);
    const inView = this.inViewOf(several);
    const regions = inView.regions;
    const notShown = regions.length > 0 ? inView.notShown : {};
    let failure: unknown = null;
    if (regions.length === 0) {
      for (const target of several) {
        try {
          regions.push(await this.reach(target));
        } catch (error) {
          failure ??= error;
          notShown[keyOf(target)] = messageOf(error);
        }
      }
    }
    const first = regions[0];
    if (!first) throw failure;
    const report = await this.actOne('show', first.id, { point: false });
    // The same default as for one item: point out only on request.
    const pointing = args.point === true || args.point === 'true';
    if (pointing) {
      const duration = durationOf(args.duration_ms);
      const results = await Promise.allSettled(regions.map(async (r) => r.actions?.point?.({ duration_ms: duration })));
      results.forEach((result, i) => {
        const region = regions[i] as Region;
        if (result.status === 'rejected' && region !== first) {
          notShown[region.id] = messageOf(result.reason);
        }
      });
    }
    return {
      target: this.entry(first),
      targets: regions.filter((r) => !(r.id in notShown)).map((r) => this.entry(r)),
      ...(Object.keys(notShown).length > 0 && { not_shown: notShown }),
      done: pointing ? 'shown and pointed out' : 'shown',
      ...(report.in_view !== undefined && { in_view: report.in_view }),
    };
  }

  /** Those of several targets that are in view now, and why the others are not shown. */
  private inViewOf(targets: readonly unknown[]): { regions: Region[]; notShown: Record<string, string> } {
    const regions: Region[] = [];
    const notShown: Record<string, string> = {};
    for (const target of targets) {
      try {
        const region = this.find(target);
        if (isShown(region)) regions.push(region);
        else notShown[region.id] = NOT_ON_SCREEN;
      } catch (error) {
        // An item that is not registered may be one that `reveal` can bring, such as on another page of a list.
        notShown[keyOf(target)] = this.reveal ? NOT_ON_SCREEN : messageOf(error);
      }
    }
    return { regions, notShown };
  }

  private async actOne(
    tool: 'show' | 'focus',
    target: unknown,
    args: { point?: unknown; duration_ms?: unknown }
  ): Promise<{ target: ConversationViewItem; done: string; in_view?: boolean; direction?: string }> {
    const region = await this.reach(target);
    const actions = region.actions ?? {};
    let done: string;
    let report: ConversationShowReport | void = undefined;
    if (tool === 'focus') {
      if (!actions.focus) throw new InteractionToolError(`"${region.label}" cannot take input.`);
      const ok = await actions.focus();
      if (ok === false) throw new InteractionToolError(`"${region.label}" has nothing that takes input.`);
      done = 'ready for input';
    } else if (args.point === true || args.point === 'true') {
      if (!actions.point) throw new InteractionToolError(`"${region.label}" cannot be pointed out.`);
      await actions.point({ duration_ms: durationOf(args.duration_ms) });
      done = 'shown and pointed out';
    } else {
      if (!actions.show) throw new InteractionToolError(`"${region.label}" cannot be shown.`);
      report = await actions.show();
      done = 'shown';
    }
    return {
      target: this.entry(region),
      done,
      ...(report && report.in_view !== undefined && { in_view: report.in_view }),
      ...(report && report.direction && { direction: report.direction }),
    };
  }

  /**
   * Finds an item for a tool, and lets the app reveal it first when it is not registered or not in view, such as on
   * another page of a list or in a folded section.
   */
  private async reach(target: unknown): Promise<Region> {
    let region: Region | null = null;
    let failure: unknown = null;
    try {
      region = this.find(target);
    } catch (error) {
      failure = error;
    }
    const reveal = this.reveal;
    if (!reveal || (region && isShown(region))) {
      if (region) return region;
      throw failure;
    }
    const id = region?.id ?? (typeof target === 'string' ? target.trim() : '');
    if (!id) throw failure;
    const ok = await reveal(id, region ? this.parentsOf(region) : []);
    if (ok === false) {
      if (region) return region;
      throw failure;
    }
    if (region) return this.regions.get(region.id) ?? region;
    // Wait for the app to render and register it.
    const until = Date.now() + 1500;
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      try {
        return this.find(target);
      } catch (error) {
        if (Date.now() >= until) throw error;
      }
    }
  }

  private parentsOf(region: Region): string[] {
    const out: string[] = [];
    let parent = region.parent;
    while (parent && out.length < 16) {
      out.unshift(parent);
      parent = this.regions.get(parent)?.parent ?? null;
    }
    return out;
  }

  /** A press of `omnio_act`: triggers an action of the app, and only an action. */
  private async activate(args: {
    target?: unknown;
    confirmed?: unknown;
  }): Promise<{ target: ConversationViewItem; done: string }> {
    const action = this.find(args?.target, 'action');
    const run = action.actions?.activate;
    if (!run) throw new InteractionToolError(`"${action.label}" cannot be activated.`);
    if (action.confirm) {
      // With the app's hook, the hook asks the user: Omnio does not ask by voice first.
      if (args.confirmed !== true && !this.host.confirm) {
        throw new InteractionToolError(
          `"${action.label}" needs the user's confirmation. Ask the user, then call again with confirmed: true.`
        );
      }
      await askToConfirm(this.host.confirm, {
        kind: 'control',
        name: action.id,
        label: action.label,
        description: action.description,
      });
    }
    await run();
    // Whatever the action changed, "this" follows the user again.
    this.release();
    return { target: this.entry(action), done: 'activated' };
  }

  /** The places of the navigation, for `omnio_look`. */
  places(): readonly ConversationRoute[] {
    return this.navigation?.routes ?? [];
  }

  /** Whether an id names a place of the navigation (or its label does). */
  isPlace(id: string): boolean {
    const key = id.trim().toLowerCase();
    return this.places().some((r) => r.id === id || r.label.toLowerCase() === key);
  }

  /**
   * What `omnio_look` shows of an item: its label, description, whether it is in view, what it holds (the items whose
   * parent it is, 40 a page) and what Omnio can do with it.
   */
  lookAt(target: string, page = 1): Record<string, unknown> {
    const region = this.find(target);
    const children = Array.from(this.regions.values()).filter((r) => r.parent === region.id);
    const start = (Math.max(1, page) - 1) * 40;
    const shown = children.slice(start, start + 40);
    const can: string[] = [];
    if (region.actions?.show) can.push('show');
    if (region.actions?.point) can.push('point');
    if (region.actions?.focus) can.push('focus');
    if (region.kind === 'action' && region.actions?.activate) can.push('act');
    return withoutUndefined<Record<string, unknown>>({
      ...this.entry(region),
      in_view: (region.visible ?? 1) >= MIN_VISIBLE,
      can: can.length > 0 ? can : undefined,
      holds:
        shown.length > 0
          ? Object.fromEntries(
              shown.map((r) => [
                r.id,
                r.kind === 'action' ? `${cut(r.label, MAX_LABEL_CHARS)} (action)` : cut(r.label, MAX_LABEL_CHARS),
              ])
            )
          : undefined,
      more:
        start + 40 < children.length
          ? `${children.length - start - 40} more: look again with page ${page + 1}`
          : undefined,
    });
  }

  /** The items at the top, for the overview of `omnio_look`: those without a parent, 40 at most. */
  topItems(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const r of this.regions.values()) {
      if (r.parent || Object.keys(out).length >= 40) continue;
      out[r.id] = cut(r.label, MAX_LABEL_CHARS);
    }
    return out;
  }

  /**
   * Lets Omnio open the places of the app, such as pages, screens or rooms, with `omnio_show`, through the
   * app's own router, or `null` to stop. The app state `navigation` lists the routes as `places`. Only the routes can
   * be opened, unless `allow_any_path` is set.
   *
   * @example
   * ```typescript
   * voice.regions.setNavigation({
   *   routes: [
   *     { id: 'pricing', label: 'Pricing', path: '/pricing' },
   *     { id: 'orders', label: 'My orders', path: '/account/orders' },
   *   ],
   *   navigate: (path) => router.push(path),
   * });
   * ```
   */
  setNavigation(navigation: ConversationNavigation | null): void {
    if (navigation !== null) {
      const routes: readonly ConversationRoute[] = navigation?.routes;
      if (!navigation || typeof navigation.navigate !== 'function' || !Array.isArray(navigation.routes)) {
        throw new TypeError('setNavigation needs `routes` and a `navigate` function');
      }
      for (const route of routes) {
        if (!route || typeof route.id !== 'string' || typeof route.label !== 'string') {
          throw new TypeError('Each route needs an `id` and a `label`');
        }
      }
    }
    if (!this.active) return;
    this.navigation = navigation;
    const content = navigation ? fitNavigation(navigation) : null;
    const json = JSON.stringify(content);
    if (json === this.lastNavigation) return;
    this.lastNavigation = json;
    this.host.setAppState('navigation', content);
  }

  /** Whether the app set a navigation. */
  get canNavigate(): boolean {
    return this.navigation !== null;
  }

  /** Whether the registry holds an action. */
  get hasActions(): boolean {
    for (const region of this.regions.values()) if (region.kind === 'action') return true;
    return false;
  }

  /**
   * Opens a place for `omnio_show`: opens a route by its id, label or path.
   *
   * @internal The conversation answers the tool with this method.
   */
  async navigate(args: { to?: unknown }): Promise<{ to: string; done: string }> {
    const nav = this.navigation;
    if (!nav) throw new InteractionToolError('This app has no navigation.');
    const to = typeof args?.to === 'string' ? args.to.trim() : '';
    if (!to) throw new InteractionToolError('`to` is required.');
    const key = to.toLowerCase();
    const route =
      nav.routes.find((r) => r.id === to) ??
      nav.routes.find((r) => r.label.toLowerCase() === key || (r.path ?? '').toLowerCase() === key) ??
      null;
    if (!route && !nav.allow_any_path) {
      throw new InteractionToolError(
        `No place "${to}". Places: ${nav.routes
          .slice(0, 20)
          .map((r) => r.id)
          .join(', ')}.`
      );
    }
    const open = route?.can_open?.();
    if (open !== undefined && open !== true) {
      throw new InteractionToolError(
        typeof open === 'string' && open ? open : `"${route?.label}" cannot be opened now.`
      );
    }
    const path = route ? (route.path ?? route.id) : to;
    const ok = await nav.navigate(path, route);
    if (ok === false) throw new InteractionToolError(`The app did not open "${to}".`);
    this.release();
    return { to: route?.id ?? path, done: 'opened' };
  }

  /**
   * Stops the registry: drops the regions and clears the app state. The browser conversation then starts a new
   * registry at the next use of `regions`.
   */
  stop(): void {
    if (!this.active) return;
    if (this.dwellTimer !== null) clearTimeout(this.dwellTimer);
    if (this.updateTimer !== null) clearTimeout(this.updateTimer);
    if (this.frozen) clearTimeout(this.frozen.timer);
    this.dwellTimer = this.updateTimer = this.frozen = null;
    this.regions.clear();
    this.place = undefined;
    this.state = null;
    this.last = 'null';
    this.host.setAppState(this.name, null);
    if (this.navigation) this.host.setAppState('navigation', null);
    this.navigation = null;
    this.active = false;
    this.listeners.clear();
    this.host.stopped?.();
  }

  /** @internal The order of the regions in the app, for the web adapter: by default, the order of `set()`. */
  setOrder(compare: ((a: string, b: string) => number) | null): void {
    this.compare = compare;
  }

  private find(wanted: unknown, kind?: 'action'): Region {
    const what = kind ?? 'item';
    if (typeof wanted !== 'string' || !wanted.trim()) throw new InteractionToolError('`target` is required.');
    const exact = this.regions.get(wanted);
    if (exact && (!kind || exact.kind === kind)) return exact;
    if (exact && kind) throw new InteractionToolError(`"${exact.label}" is not an action that can be activated.`);
    const key = wanted.trim().toLowerCase();
    const all = Array.from(this.regions.values()).filter((r) => !kind || r.kind === kind);
    const byLabel = all.filter((r) => r.label.trim().toLowerCase() === key);
    const matches = byLabel.length > 0 ? byLabel : all.filter((r) => r.label.toLowerCase().includes(key));
    if (matches.length === 1) return matches[0] as Region;
    if (matches.length > 1) {
      // Prefer the one in view.
      const shown = matches.filter((r) => isShown(r));
      if (shown.length === 1) return shown[0] as Region;
      throw new InteractionToolError(
        `Several items match "${wanted}": ${matches
          .slice(0, 8)
          .map((r) => r.id)
          .join(', ')}. Use an id.`
      );
    }
    throw new InteractionToolError(
      `No ${what} "${wanted}" is in the app. Use an id from the app state "${this.name}".`
    );
  }

  private mark(signal: Signal, id: string | null, always = false): void {
    if (!this.active) return;
    const list = this.history[signal];
    const top = list[list.length - 1];
    if (!always && (top?.id ?? null) === id) return;
    list.push({ id, at: this.now() });
    if (list.length > HISTORY) list.shift();
    this.schedule();
  }

  /** The region that a signal pointed at, at the time `at`, if it is recent and the region is still there. */
  private signalAt(signal: Signal, at: number): { region: Region; at: number } | null {
    const list = this.history[signal];
    for (let i = list.length - 1; i >= 0; i--) {
      const mark = list[i] as Mark;
      if (mark.at > at) continue;
      if (mark.id === null || at - mark.at > this.attentionMs) return null;
      const region = this.regions.get(mark.id);
      return region ? { region, at: mark.at } : null;
    }
    return null;
  }

  /** The region that "this" means at the time `at`: the latest signal of the user, else the top of the view. */
  private resolve(at: number): ConversationViewPointer | null {
    let best: { region: Region; at: number; by: Signal } | null = null;
    for (const by of ['pointer', 'press', 'focus'] as const) {
      const found = this.signalAt(by, at);
      // A region that the user scrolled away from is no longer "this".
      if (!found || !isShown(found.region)) continue;
      if (!best || found.at > best.at) best = { ...found, by };
    }
    if (best) return { ...this.entry(best.region), by: best.by };
    const top = this.ranked()[0];
    return top ? { ...this.entry(top), by: 'view' } : null;
  }

  /** The visible regions, the most prominent first. */
  private ranked(kind: 'region' | 'action' = 'region'): Region[] {
    const shown = Array.from(this.regions.values()).filter((r) => isShown(r) && (r.kind ?? 'region') === kind);
    return shown.sort((a, b) => score(b) - score(a) || depth(this.regions, b) - depth(this.regions, a));
  }

  private entry(region: Region): ConversationViewItem {
    const path: string[] = [];
    const seen = new Set<string>([region.id]);
    for (let p = region.parent; p && !seen.has(p) && path.length < 4;) {
      seen.add(p);
      const parent = this.regions.get(p);
      if (!parent) break;
      path.unshift(cut(parent.label, MAX_LABEL_CHARS));
      p = parent.parent;
    }
    return withoutUndefined<ConversationViewItem>({
      id: region.id,
      label: cut(region.label, MAX_LABEL_CHARS),
      in: path.length > 0 ? path.join(' › ') : undefined,
      description: region.description ? cut(region.description, MAX_DESCRIPTION_CHARS) : undefined,
      state: region.state,
      key: region.key,
      confirm: region.kind === 'action' && region.confirm ? (this.host.confirm ? ON_SCREEN : true) : undefined,
    });
  }

  private compose(): ConversationViewState | null {
    if (this.regions.size === 0 && !this.place) return null;
    const now = this.now();
    const compare = this.compare;
    const inPageOrder = (a: Region, b: Region) => (compare ? compare(a.id, b.id) : 0) || a.seq - b.seq;
    const visible = this.ranked().slice(0, this.maxVisible).sort(inPageOrder);
    const actions = this.ranked('action').slice(0, this.maxActions).sort(inPageOrder);
    const signal = (s: Signal) => {
      const found = this.signalAt(s, now);
      return found ? this.entry(found.region) : undefined;
    };
    const pointer = this.frozen ? this.frozen.pointer : this.resolve(now);
    const state = withoutUndefined<ConversationViewState>({
      place: this.place,
      this: pointer ?? undefined,
      visible: visible.length > 0 ? visible.map((r) => this.entry(r)) : undefined,
      actions: actions.length > 0 ? actions.map((r) => this.entry(r)) : undefined,
      focus: signal('focus'),
      pointer: signal('pointer'),
      pressed: signal('press'),
    });
    // Regions that are all out of view, with no place and no signal, say nothing.
    return Object.keys(state).length > 0 ? state : null;
  }

  private schedule(): void {
    if (!this.active || this.updateTimer !== null) return;
    this.updateTimer = setTimeout(() => this.update(), this.updateMs);
  }
}

/** Why `omnio_show` left out one of several items. */
const NOT_ON_SCREEN = 'not on screen now, such as on another step or page; show it on its own to go there';

function keyOf(target: unknown): string {
  return typeof target === 'string' ? target : (JSON.stringify(target) ?? String(target));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isShown(region: Region): boolean {
  return region.visible === undefined || region.visible >= MIN_VISIBLE || (region.coverage ?? 0) >= MIN_VISIBLE;
}

/** How prominent a region is: the share of the view that it fills, or else the share of it that is visible. */
function score(region: Region): number {
  return region.coverage ?? region.visible ?? 1;
}

function depth(regions: Map<string, Region>, region: Region): number {
  let d = 0;
  for (let p = region.parent; p && d < 16; d++) p = regions.get(p)?.parent;
  return d;
}

function cut(text: string, max: number): string {
  const tidy = text.replace(/\s+/g, ' ').trim();
  return tidy.length <= max ? tidy : `${tidy.slice(0, max - 1)}…`;
}

/** Drops the keys whose value is `undefined`, so that the app state stays small. */
function withoutUndefined<R extends object>(value: { [K in keyof R]: R[K] | undefined }): R {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as R;
}

/** The length of the JSON of a value in UTF-8. */
function jsonBytes(value: unknown): number {
  const json = JSON.stringify(value);
  let bytes = 0;
  for (let i = 0; i < json.length; i++) {
    const code = json.charCodeAt(i);
    // A surrogate pair counts 2 + 2 bytes: 4, as in UTF-8.
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code <= 0xdfff ? 2 : 3;
  }
  return bytes;
}

/** Makes the app state fit its limit of 4000 bytes: first without descriptions, then with fewer visible regions. */
export function fitView(state: ConversationViewState | null): ConversationViewState | null {
  if (!state || jsonBytes(state) <= MAX_BYTES) return state;
  const strip = (r: ConversationViewItem | undefined) => {
    if (!r) return r;
    const { description: _d, ...rest } = r;
    return rest;
  };
  let next: ConversationViewState = withoutUndefined<ConversationViewState>({
    ...state,
    visible: state.visible?.map((r) => strip(r) as ConversationViewItem),
    actions: state.actions?.map((r) => strip(r) as ConversationViewItem),
    focus: strip(state.focus),
    pointer: strip(state.pointer),
    pressed: strip(state.pressed),
  });
  // Drop from the longer list first, so that both keep their most prominent entries.
  while (jsonBytes(next) > MAX_BYTES && ((next.visible?.length ?? 0) > 0 || (next.actions?.length ?? 0) > 0)) {
    if ((next.visible?.length ?? 0) >= (next.actions?.length ?? 0)) {
      next = { ...next, visible: (next.visible ?? []).slice(0, -1) };
    } else {
      next = { ...next, actions: (next.actions ?? []).slice(0, -1) };
    }
  }
  if (next.visible?.length === 0) delete next.visible;
  if (next.actions?.length === 0) delete next.actions;
  return next;
}

type NavigationRoute = { id: string; label: string; description?: string; closed?: string };

function closedReason(route: ConversationRoute): string | undefined {
  if (!route.can_open) return undefined;
  let open: boolean | string;
  try {
    open = route.can_open();
  } catch {
    open = false;
  }
  if (open === true) return undefined;
  return typeof open === 'string' && open ? cut(open, MAX_DESCRIPTION_CHARS) : 'not now';
}

function durationOf(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 15_000) : 3000;
}

/** The app state `navigation`: the routes as places, made to fit 4000 bytes. */
function fitNavigation(nav: ConversationNavigation): { places: NavigationRoute[] } {
  let routes = nav.routes.map((r) =>
    withoutUndefined<NavigationRoute>({
      id: r.id,
      label: cut(r.label, MAX_LABEL_CHARS),
      description: r.description ? cut(r.description, MAX_DESCRIPTION_CHARS) : undefined,
      closed: closedReason(r),
    })
  );
  if (jsonBytes({ routes }) > MAX_BYTES) {
    routes = routes.map(({ id, label, closed }) => withoutUndefined<NavigationRoute>({ id, label, closed }));
  }
  while (jsonBytes({ routes }) > MAX_BYTES && routes.length > 0) routes = routes.slice(0, -1);
  return { places: routes };
}

/**
 * Fixes "this" in the registry when the user starts an utterance, and lets it go after Omnio's answer. The start is
 * the first word that the server hears (`user_hearing`), or a typed text that the client sends (`user_text`).
 *
 * @internal The browser conversation calls it; a conversation of another platform can too.
 * @returns A function that stops following.
 */
export function followUtterances(
  regions: ConversationRegions,
  conversation: {
    on(event: 'message', handler: (entry: ConversationLogEntry) => void): unknown;
    off(event: 'message', handler: (entry: ConversationLogEntry) => void): unknown;
  }
): () => void {
  let hearing = false;
  let answered = true;
  const onMessage = (entry: ConversationLogEntry): void => {
    const message = entry.message as { type: string; final?: string; nonfinal?: string };
    if (entry.dir === 'out') {
      if (message.type === 'user_text') {
        regions.freeze(0);
        answered = false;
      }
      return;
    }
    switch (message.type) {
      case 'user_hearing': {
        const heard = Boolean(`${message.final ?? ''}${message.nonfinal ?? ''}`.trim());
        if (heard && !hearing) {
          regions.freeze();
          answered = false;
        }
        hearing = heard;
        return;
      }
      case 'user_input':
        hearing = false;
        return;
      case 'agent_output_end':
      case 'agent_output_cancel':
        if (!answered && !hearing) {
          answered = true;
          regions.release();
        }
        return;
      case 'interaction_ended':
        hearing = false;
        answered = true;
        regions.release();
        return;
      default:
    }
  };
  conversation.on('message', onMessage);
  return () => {
    conversation.off('message', onMessage);
  };
}

import {
  InteractionToolError,
  matchCase,
  noOptionMessage,
  spell,
  type ConversationAppStateContent,
} from '@soniox/core';

import type { ConversationRegionHandle, ConversationRegionOptions } from '../regions.js';

import {
  DEFAULT_TIMINGS,
  DomFillError,
  errorOfDom,
  fillDom,
  matchOption,
  norm,
  omnioLabel,
  readDom,
  readPopupOptions,
  scanDom,
  toBoolean,
  toOption,
  widgetText,
  type DomField,
  type DomFieldOption,
  type DomFillTimings,
} from './dom.js';

/** One option of a form field. */
export type ConversationFormOption = { value: string; label: string };

/** A value that Omnio can put into a field. A multi-select takes a list. */
export type ConversationFormValue = string | number | boolean | string[];

/**
 * One field of a connected form, as Omnio sees it in the app state.
 *
 * `type` is the `type` of a native input (`text`, `email`, `number`, `date`, …), or `textarea`, `select`,
 * `multiselect`, `radio`, `checkbox`, `richtext`, or the `type` of a declared field.
 */
export type ConversationFormField = {
  name: string;
  label: string;
  type: string;
  required?: boolean;
  description?: string;
  /** The options, when they are known. Custom selects show their options only while open: give them with the `options` override. */
  options?: ConversationFormOption[];
  /** The value of the field. A secret field never has one: see `secret`. */
  value: unknown;
  /** The validation message that the page shows for the field. */
  error?: string;
  /**
   * A password, payment card field or one-time code. Omnio sees that it is there, where it is and whether it is
   * filled (`filled`), never its value, and cannot fill it: the user types it.
   */
  secret?: boolean;
  /** Whether a secret field is filled. */
  filled?: boolean;
  /**
   * The user typed or picked the value. Omnio keeps it unless the user asks to change it: a fill of the field then
   * needs `replace_user_values`.
   */
  typed_by_user?: boolean;
};

/**
 * Changes how the helper sees or fills one field that it found in the DOM. The key of the override is the name of
 * the field: its `data-omnio-id`, `name` or `id` attribute, or its label.
 */
export type ConversationFormFieldOverride = {
  /** Leaves the field out: Omnio does not see it and cannot fill it. */
  skip?: boolean | undefined;
  label?: string | undefined;
  description?: string | undefined;
  /** The options of the field, as values or `{ value, label }`. */
  options?: readonly (string | ConversationFormOption)[] | undefined;
  /** Reads the value of the field, in place of the DOM. */
  get?: (() => unknown) | undefined;
  /**
   * Fills the field, in place of the DOM, for a widget that the helper cannot operate, or to go through the form
   * library, such as `setValue` of React Hook Form. The helper reads the value back afterwards.
   */
  set?: ((value: ConversationFormValue) => void | Promise<void>) | undefined;
  /** Reads the validation message of the field, in place of the `errors` option and the DOM. */
  error?: (() => string | null | undefined) | undefined;
};

/** A field that is not in the DOM, or that the application wants to fill in code. */
export type ConversationFormDeclaredField = {
  name: string;
  label?: string | undefined;
  /** @defaultValue `'text'` */
  type?: string | undefined;
  description?: string | undefined;
  required?: boolean | undefined;
  options?: readonly (string | ConversationFormOption)[] | undefined;
  get: () => unknown;
  set: (value: ConversationFormValue) => void | Promise<void>;
  /** Reads the validation message of the field, in place of the `errors` option. */
  error?: (() => string | null | undefined) | undefined;
};

/** The options of {@link BrowserConversation.connectForm}. */
export type ConversationFormOptions = {
  /**
   * The name of the form. The app state holds the form under `form.<name>`, and Omnio passes the name to the
   * `omnio_fill` tool when several forms are connected.
   *
   * @defaultValue the `data-omnio-form`, `data-omnio-id`, `name` or `id` attribute of the root element, or `'form'`
   */
  name?: string | undefined;
  /**
   * What the form is for, for Omnio.
   *
   * @defaultValue the `data-omnio-description` attribute of the root element
   */
  description?: string | undefined;
  /** Overrides of the fields that the helper finds in the DOM, by field name. */
  fields?: Record<string, ConversationFormFieldOverride> | undefined;
  /** Fields that the helper does not find in the DOM. */
  extra?: readonly ConversationFormDeclaredField[] | undefined;
  /**
   * Reads the validation errors of the form library, by field name, such as `() => formState.errors` of React Hook
   * Form, `() => formik.errors` of Formik or `() => errors.value` of VeeValidate. A message is a string, an object
   * with `message` (React Hook Form), or an array of them; nested objects and arrays name their fields with dots,
   * such as `address.city` or `items.0.name`. An error whose name matches no field goes to the form's `errors`, such
   * as an error of the server on submit.
   *
   * Without this option, or for a field that it does not name, the helper reads the message from the DOM: the text
   * that `aria-errormessage` or `aria-describedby` points to on a control with `aria-invalid="true"`, or the
   * browser's own validation message.
   */
  errors?: (() => unknown) | undefined;
  /**
   * The wait after a change in the form before the helper updates the app state, in milliseconds.
   *
   * @defaultValue 150
   */
  debounce_ms?: number | undefined;
  /** The waits of the fill of custom widgets. See {@link ConversationFormTimings}. */
  timings?: Partial<ConversationFormTimings> | undefined;
};

/**
 * The waits of a fill, in milliseconds.
 *
 * - `open_ms`: the longest wait for a list of options to open. Default 700.
 * - `load_ms`: the longest wait for options that load from a server after typing. Default 3000.
 * - `settle_ms`: the wait for a pop-up to settle before a click on an option. Default 150.
 * - `validate_ms`: the longest wait for the validation of the field after a fill, so that the result of the fill
 *   carries its message. The fill answers as soon as a message shows. Default 300.
 */
export type ConversationFormTimings = DomFillTimings & { validate_ms: number };

const DEFAULT_VALIDATE_MS = 300;

/** The outcome of a fill of one field: `omnio_fill` reports it under `saved` and `rejected`. */
export type ConversationFormFillResult = {
  field: string;
  /** The value that the field holds after the fill, read back from the page. */
  value: unknown;
  /** The validation message that the page shows for the field after the fill. */
  error?: string;
};

type Entry =
  | { kind: 'dom'; name: string; dom: DomField; override: ConversationFormFieldOverride | undefined }
  | { kind: 'declared'; name: string; declared: ConversationFormDeclaredField };

/** @internal What a form needs from the conversation. */
type FormHost = {
  setAppState: (name: string, content: ConversationAppStateContent) => void;
  detach: (form: ConversationForm) => void;
  /** Throws when the name is taken. */
  reserve: (name: string) => void;
  /** Adds an element as a region of the screen, when the page has regions. */
  addRegion?: ((element: Element, options: ConversationRegionOptions) => ConversationRegionHandle) | undefined;
};

/** The name of a form for the regions: `data-omnio`, its accessible name, its legend or heading, or its name. */
function formLabel(root: HTMLElement, name: string): string {
  const labelledBy = root.getAttribute('aria-labelledby');
  const byIds = labelledBy
    ? norm(
        labelledBy
          .split(/\s+/)
          .map((id) => root.ownerDocument.getElementById(id)?.textContent ?? '')
          .join(' ')
      )
    : '';
  return (
    omnioLabel(root) ||
    byIds ||
    norm(root.getAttribute('aria-label')) ||
    norm(root.querySelector('legend, h1, h2, h3, h4, h5, h6')?.textContent) ||
    `${name} form`
  );
}

/**
 * A form that Omnio can see and fill, connected with {@link BrowserConversation.connectForm}.
 *
 * The form keeps the app state `form.<name>` up to date with the fields of the form: their names, labels, types,
 * options, values and validation messages. It updates the app state after each `input`, `change` and `focusout`
 * event in the form, and after each change of its DOM, so fields that appear or go away are seen. Omnio fills a field
 * with the `omnio_fill` tool, which the conversation answers for every connected form.
 *
 * The form reads native controls and the usual ARIA widgets from the DOM. It sets values through the native value
 * setter and the events that the frameworks listen to, so React, Vue, Angular, Svelte and the form libraries on top
 * of them (React Hook Form, Formik, TanStack Form, Final Form, VeeValidate, Angular forms) see each fill as a user's
 * input, with their own validation, dirty and touched state. It operates custom selects, comboboxes, date pickers and
 * rich text editors through clicks and keystrokes. For a widget that it cannot operate, the application gives a
 * `set` override.
 *
 * The form never reads or fills passwords, payment card fields (`autocomplete="cc-…"`) and one-time codes: Omnio
 * sees that they are there and whether they are filled, so it can point at one and ask the user to type it. It
 * skips any control inside an element with `data-omnio="off"` completely.
 *
 * Attributes of the page change what the form sees, with no code:
 *
 * - `data-omnio-form="<name>"` on the root: the conversation connects the form by itself (see the `watch_forms`
 *   option of the conversation).
 * - `data-omnio-description` on the root or on a field: a hint for Omnio, such as "Work email only".
 * - `data-omnio-id` and `data-omnio="<label>"` on a field: its name and its label. `data-omnio` on the root names
 *   the form for Omnio, as on any region.
 * - `data-omnio-options` on a field: its options, as JSON or a comma-separated list, for a custom select that
 *   renders its options only while open.
 * - `data-omnio-error` on a field: the ids of the elements that show its validation message, for a page that does
 *   not mark the field with `aria-invalid` and `aria-describedby`. The form reads the text of those that are shown.
 *
 * On a radio group, the attributes go on the radio buttons or on the group (`fieldset` or `role="radiogroup"`).
 *
 * The form and each field that the page shows are also regions of the screen (see `BrowserConversation.regions`),
 * with the ids `<name>` and `<name>.<field>`, so that "this" can be a field, and Omnio can point out and focus a
 * field. Their values and messages stay in the app state of the form, which a field region names with `state` and
 * `key`.
 */
export class ConversationForm {
  /** The name of the form. The app state holds the form under `form.<name>`. */
  readonly name: string;
  /** The root element of the form. */
  readonly root: HTMLElement;

  private readonly options: ConversationFormOptions;
  private readonly host: FormHost;
  /** The regions of the form and of its fields, by element. */
  private regions = new Map<Element, { handle: ConversationRegionHandle; key: string }>();
  private readonly timings: ConversationFormTimings;
  private errorMap: Map<string, string> = new Map();
  private entries: Entry[] = [];
  private last = '';
  private timer: ReturnType<typeof setTimeout> | null = null;
  private observer: MutationObserver | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private connected = true;
  private lateTimers: ReturnType<typeof setTimeout>[] = [];
  /** The fields that the user typed in or picked, by entry name. */
  private readonly typed = new Set<string>();
  /** The values from before each `omnio_fill` of Omnio, newest last, for `undo`. */
  private readonly undoStack: { field: string; value: unknown; typed: boolean }[][] = [];
  /** More than 0 while Omnio fills: the events of those fills are not the user's. */
  private filling = 0;
  private readonly onEvent = (event: Event): void => {
    if (event.type === 'reset') this.typed.clear();
    else if (event.isTrusted && this.filling === 0 && (event.type === 'input' || event.type === 'change')) {
      this.markTyped(event.target);
    }
    this.schedule();
    // A submit validates, often with async rules or a server call, and its errors need not change the DOM: look again.
    if (event.type === 'submit') {
      for (const ms of [500, 1500]) this.lateTimers.push(setTimeout(() => this.refresh(), ms));
    }
  };

  /** @internal Use {@link BrowserConversation.connectForm}. */
  constructor(root: HTMLElement, options: ConversationFormOptions, host: FormHost) {
    this.root = root;
    this.options = options;
    this.host = host;
    this.timings = {
      ...DEFAULT_TIMINGS,
      validate_ms: DEFAULT_VALIDATE_MS,
      ...stripUndefined(options.timings ?? {}),
    };
    const name =
      options.name ??
      (root.dataset['omnioForm'] || root.dataset['omnioId'] || root.getAttribute('name') || root.id || 'form');
    if (!/^[A-Za-z0-9_.-]{1,59}$/.test(name)) {
      throw new TypeError(`Invalid form name "${name}": use 1 to 59 letters, digits, "_", "." or "-"`);
    }
    this.name = name;
    host.reserve(this.name);
    for (const type of EVENTS) root.addEventListener(type, this.onEvent, true);
    const Observer = root.ownerDocument.defaultView?.MutationObserver ?? globalThis.MutationObserver;
    if (typeof Observer === 'function') {
      this.observer = new Observer(() => this.schedule());
      this.observer.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['aria-invalid', 'aria-checked', 'aria-required', 'disabled', 'hidden', 'value', 'data-state'],
      });
    }
    this.refresh();
  }

  /** The app-state name of the form: `form.<name>`. */
  get appStateName(): string {
    return `form.${this.name}`;
  }

  /** Whether the form is still connected. */
  get isConnected(): boolean {
    return this.connected;
  }

  /** The fields of the form, as Omnio sees them. */
  get fields(): ConversationFormField[] {
    this.errorMap = this.readErrors();
    return this.entries.map((entry) => this.describe(entry));
  }

  /** The validation messages of the form that belong to no field, such as an error of the server on submit. */
  get errors(): string[] {
    const errors = this.readErrors();
    const names = new Set<string>();
    for (const entry of this.entries) {
      names.add(entry.name);
      if (entry.kind === 'dom') names.add(entry.dom.name);
    }
    return [...errors].filter(([name]) => !names.has(name)).map(([, message]) => message);
  }

  /**
   * Scans the form again and updates the app state now. The form does this by itself after changes of the DOM and
   * after a submit. Call it when the errors of the `errors` option change without a change of the page, such as
   * after `setError` of React Hook Form. `useConversationForm` calls it after each render.
   */
  refresh(): void {
    if (!this.connected) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.entries = this.collect();
    const content = fitAppState(
      this.options.description ?? (norm(this.root.dataset['omnioDescription']) || undefined),
      this.fields,
      this.errors
    );
    this.syncRegions();
    const json = JSON.stringify(content);
    if (json === this.last) return;
    this.last = json;
    this.host.setAppState(this.appStateName, content);
  }

  /**
   * Keeps the form and each field that the page shows as regions of the screen (see `BrowserConversation.regions`),
   * so that "this" can be a field, and Omnio can point out and focus fields. The values stay in the app state of the
   * form; a field region names it with `state` and `key`.
   */
  private syncRegions(): void {
    const add = this.host.addRegion;
    if (!add) return;
    const wanted = new Map<Element, ConversationRegionOptions>();
    const description = this.options.description ?? (norm(this.root.dataset['omnioDescription']) || undefined);
    wanted.set(this.root, {
      id: this.name,
      label: formLabel(this.root, this.name),
      description,
      state: this.appStateName,
    });
    for (const entry of this.entries) {
      if (entry.kind !== 'dom') continue;
      const field = this.describe(entry);
      const el =
        entry.dom.kind === 'radio'
          ? (entry.dom.el.closest('fieldset,[role=radiogroup]') ?? entry.dom.el)
          : entry.dom.el;
      if (el === this.root || wanted.has(el)) continue;
      wanted.set(el, {
        id: `${this.name}.${entry.name}`,
        label: field.label || entry.name,
        description: field.description,
        state: this.appStateName,
        key: entry.name,
      });
    }
    for (const [el, region] of Array.from(this.regions)) {
      if (!wanted.has(el)) {
        region.handle.remove();
        this.regions.delete(el);
      }
    }
    for (const [el, options] of wanted) {
      const key = JSON.stringify(options);
      const region = this.regions.get(el);
      if (region?.key === key) continue;
      try {
        if (region && region.handle.id === options.id) {
          region.handle.update(options);
          region.key = key;
        } else {
          region?.handle.remove();
          this.regions.set(el, { handle: add(el, options), key });
        }
      } catch {
        // A region must not break the form.
      }
    }
  }

  /**
   * Fills one field, as the `omnio_fill` tool does, and returns the value that the field holds afterwards.
   * Fills run one at a time.
   *
   * @param field - The name or the label of the field. Case does not count.
   * @throws {InteractionToolError} When the form has no such field, the field has no such option, or the field does
   * not hold the value after the fill. The message tells Omnio what went wrong.
   */
  fill(
    field: string,
    value: ConversationFormValue,
    options: { replace_user_value?: boolean } = {}
  ): Promise<ConversationFormFillResult> {
    const run = this.queue.then(() => this.fillNow(field, value, options.replace_user_value === true));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * The options of a field, also of a custom select that shows them only while open: it opens briefly, for
   * `omnio_look` at the field. Fields with no options give [].
   */
  optionsOf(field: string): Promise<string[]> {
    const run = this.queue.then(async () => {
      const entry = this.find(field);
      if (!entry) throw new InteractionToolError(`The form "${this.name}" has no field "${field}".`);
      const described = this.describe(entry);
      if (described.secret) return [];
      const known = described.options;
      if (known?.length) return known.map((o) => o.label);
      return entry.kind === 'dom' ? readPopupOptions(entry.dom, this.timings) : [];
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Stops watching the form and clears its app state. */
  disconnect(): void {
    if (!this.connected) return;
    this.connected = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.observer?.disconnect();
    for (const timer of this.lateTimers) clearTimeout(timer);
    this.lateTimers = [];
    for (const type of EVENTS) this.root.removeEventListener(type, this.onEvent, true);
    for (const region of this.regions.values()) region.handle.remove();
    this.regions.clear();
    this.host.setAppState(this.appStateName, null);
    this.host.detach(this);
  }

  private schedule(): void {
    if (!this.connected) return;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.refresh(), this.options.debounce_ms ?? 150);
  }

  private collect(): Entry[] {
    const overrides = this.options.fields ?? {};
    const entries: Entry[] = [];
    const used = new Set<string>();
    const unique = (name: string): string => {
      let candidate = name || 'field';
      for (let i = 2; used.has(candidate); i++) candidate = `${name}_${i}`;
      used.add(candidate);
      return candidate;
    };
    for (const dom of scanDom(this.root)) {
      const override = overrides[dom.name] ?? overrides[dom.label];
      if (override?.skip) continue;
      entries.push({ kind: 'dom', name: unique(dom.name), dom, override });
    }
    for (const declared of this.options.extra ?? []) {
      entries.push({ kind: 'declared', name: unique(declared.name), declared });
    }
    return entries;
  }

  private describe(entry: Entry): ConversationFormField {
    if (entry.kind === 'declared') {
      const d = entry.declared;
      return compact<ConversationFormField>({
        name: entry.name,
        label: d.label ?? d.name,
        type: d.type ?? 'text',
        required: d.required || undefined,
        description: d.description,
        options: d.options ? toOptions(d.options) : undefined,
        value: safeGet(d.get),
        error: d.error ? safeError(d.error) : this.errorMap.get(entry.name),
      });
    }
    const { dom, override } = entry;
    if (dom.secret) {
      const shown = readDom(dom);
      return compact<ConversationFormField>({
        name: entry.name,
        label: override?.label ?? dom.label,
        type: dom.type,
        required: dom.required || undefined,
        description: override?.description ?? dom.description,
        value: undefined,
        secret: true,
        filled: shown !== null && shown !== '' && shown !== false,
        error: override?.error
          ? safeError(override.error)
          : (this.errorMap.get(entry.name) ?? this.errorMap.get(dom.name) ?? errorOfDom(dom)),
      });
    }
    const options = override?.options ? toOptions(override.options) : dom.options;
    return compact<ConversationFormField>({
      name: entry.name,
      label: override?.label ?? dom.label,
      type: dom.type,
      required: dom.required || undefined,
      description: override?.description ?? dom.description,
      options: options?.length ? options : undefined,
      value: override?.get ? safeGet(override.get) : readDom(dom),
      error: override?.error
        ? safeError(override.error)
        : (this.errorMap.get(entry.name) ?? this.errorMap.get(dom.name) ?? errorOfDom(dom)),
      typed_by_user: this.typed.has(entry.name) || undefined,
    });
  }

  /** The messages of the `errors` option, by dotted field name. */
  private readErrors(): Map<string, string> {
    const out = new Map<string, string>();
    if (!this.options.errors) return out;
    let errors: unknown;
    try {
      errors = this.options.errors();
    } catch {
      return out;
    }
    flattenErrors(errors, '', out, 0);
    return out;
  }

  private find(field: string): Entry | undefined {
    const wanted = norm(field).toLowerCase();
    const entries = this.collect();
    this.entries = entries;
    return (
      entries.find((e) => e.name.toLowerCase() === wanted) ??
      entries.find((e) => this.describe(e).label.toLowerCase() === wanted)
    );
  }

  /**
   * Fills several fields for `omnio_fill`, as one step that {@link ConversationForm.undo} takes back. A field that the
   * user typed in keeps its value, unless `replace` names it.
   *
   * @internal
   */
  async fillValues(
    values: Record<string, unknown>,
    replace: readonly string[] = []
  ): Promise<{ saved: Record<string, unknown>; rejected?: Record<string, string> }> {
    const saved: Record<string, unknown> = {};
    const rejected: Record<string, string> = {};
    const step: { field: string; value: unknown; typed: boolean }[] = [];
    const replacing = new Set(replace.map((r) => r.trim().toLowerCase()));
    for (const [field, value] of Object.entries(values)) {
      const entry = this.find(field);
      try {
        if (value === undefined || value === null) throw new InteractionToolError('No value given.');
        const before = entry ? this.describe(entry).value : undefined;
        const typed = entry ? this.typed.has(entry.name) : false;
        const replaceIt =
          replacing.has(field.trim().toLowerCase()) || (entry ? replacing.has(entry.name.toLowerCase()) : false);
        const result = await this.fill(field, value as ConversationFormValue, { replace_user_value: replaceIt });
        if (!step.some((s) => s.field === result.field)) step.push({ field: result.field, value: before, typed });
        // By the field's own name, also when Omnio named it by its label.
        saved[result.field] = result.value;
        // Set, but the page says it isn't right, such as its own validation message.
        if (result.error) rejected[result.field] = result.error;
      } catch (error) {
        rejected[entry?.name ?? field] = error instanceof Error ? error.message : String(error);
      }
    }
    if (step.length > 0) {
      this.undoStack.push(step);
      if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    }
    return { saved, ...(Object.keys(rejected).length > 0 && { rejected }) };
  }

  /**
   * Puts back the values from before Omnio's last `omnio_fill` (or letter fix), for `omnio_fill` with `undo`.
   *
   * @internal
   */
  async undo(): Promise<{ restored: string[]; not_restored?: Record<string, string> }> {
    const step = this.undoStack.pop();
    if (!step) throw new InteractionToolError('Nothing to undo.');
    const restored: string[] = [];
    const failed: Record<string, string> = {};
    for (const { field, value, typed } of [...step].reverse()) {
      try {
        await this.fill(field, emptyAs(value), { replace_user_value: true });
        // The user's value is back, and is the user's again: Omnio keeps it, as before the fill.
        if (typed) this.typed.add(field);
        restored.push(field);
      } catch (error) {
        failed[field] = error instanceof Error ? error.message : String(error);
      }
    }
    // Omnio sees the typed marks again now, not at the next change of the page.
    this.schedule();
    return { restored, ...(Object.keys(failed).length > 0 && { not_restored: failed }) };
  }

  /**
   * Fixes letters of a text field, such as "v" to "w" in "Novak", for `omnio_fill` with `fix`: reads the field, replaces
   * the letters, and fills it again. The user asked for the fix, so it replaces a value that the user typed too, and
   * the value stays the user's.
   *
   * @internal
   */
  async fixLetters(args: unknown): Promise<{ field: string; value: unknown; spelled: string }> {
    const input = (args ?? {}) as { field?: unknown; find?: unknown; replace_with?: unknown };
    const field = typeof input.field === 'string' ? input.field : '';
    const find = typeof input.find === 'string' ? input.find : '';
    const replaceWith = typeof input.replace_with === 'string' ? input.replace_with : '';
    if (!field || !find) throw new InteractionToolError('`field` and `find` are required.');
    const entry = this.find(field);
    if (!entry) throw new InteractionToolError(`The form "${this.name}" has no field "${field}".`);
    const now = this.describe(entry);
    if (now.secret) {
      throw new InteractionToolError(
        `"${now.label}" is secret: ask the user to type it. You see only whether it is filled.`
      );
    }
    const current = typeof now.value === 'string' ? now.value : '';
    if (!current) throw new InteractionToolError(`"${now.label}" holds no text.`);
    let at = current.indexOf(find);
    if (at < 0) at = current.toLowerCase().indexOf(find.toLowerCase());
    if (at < 0) {
      throw new InteractionToolError(`"${find}" is not in "${now.label}", which is "${current}" (${spell(current)}).`);
    }
    const found = current.slice(at, at + find.length);
    const value = current.slice(0, at) + matchCase(found, replaceWith) + current.slice(at + find.length);
    const typed = this.typed.has(entry.name);
    const result = await this.fill(entry.name, value, { replace_user_value: true });
    if (typed) {
      this.typed.add(result.field);
      this.schedule();
    }
    this.undoStack.push([{ field: result.field, value: current, typed }]);
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
    const after = typeof result.value === 'string' ? result.value : value;
    return { field: result.field, value: result.value, spelled: spell(after) };
  }

  /** Marks the field of an element as typed by the user. */
  private markTyped(target: EventTarget | null): void {
    if (!(target instanceof Element)) return;
    const entry = this.entries.find(
      (e) =>
        e.kind === 'dom' &&
        (e.dom.el === target ||
          e.dom.el.contains(target) ||
          e.dom.group?.includes(target as HTMLInputElement) ||
          e.dom.segments?.includes(target as HTMLElement))
    );
    if (entry && !(entry.kind === 'dom' && entry.dom.secret)) this.typed.add(entry.name);
  }

  private async fillNow(
    field: string,
    value: ConversationFormValue,
    replaceUserValue = false
  ): Promise<ConversationFormFillResult> {
    if (!this.connected) throw new InteractionToolError(`The form "${this.name}" is no longer on the page.`);
    const entry = this.find(field);
    if (!entry) {
      throw new InteractionToolError(
        `The form "${this.name}" has no field "${field}". Fields: ${this.entries.map((e) => e.name).join(', ')}.`
      );
    }
    this.errorMap = this.readErrors();
    const before = this.describe(entry);
    if (before.secret) {
      throw new InteractionToolError(
        `"${before.label}" is secret: ask the user to type it. You see only whether it is filled.`
      );
    }
    const wanted = this.resolve(entry, before, value);
    if (this.typed.has(entry.name) && !replaceUserValue && !isBlank(before.value) && !sameValue(before.value, wanted)) {
      throw new InteractionToolError(
        `the user typed ${JSON.stringify(before.value)}; keep it, or pass replace_user_values if the user asked to change it`
      );
    }
    this.filling++;
    try {
      if (entry.kind === 'declared') await entry.declared.set(wanted);
      else if (entry.override?.set) await entry.override.set(wanted);
      else await fillDom(entry.dom, wanted, this.timings);
    } catch (error) {
      if (error instanceof DomFillError) throw new InteractionToolError(error.message);
      throw error;
    } finally {
      // The page may answer a fill with an input event of its own a moment later.
      setTimeout(() => this.filling--, 0);
    }
    this.typed.delete(entry.name);
    // Let the framework render and validate, then read the field back. Validation on change or on blur can lag the
    // value, more so when it runs on a server, so wait up to validate_ms for a new message. A message that the field
    // showed before the fill may be stale, so it does not end the wait.
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const started = Date.now();
    await sleep(Math.min(50, this.timings.validate_ms));
    this.errorMap = this.readErrors();
    let after = this.describe(entry);
    while (
      (after.error === undefined || after.error === before.error) &&
      Date.now() - started < this.timings.validate_ms
    ) {
      await sleep(Math.min(50, this.timings.validate_ms - (Date.now() - started)));
      this.errorMap = this.readErrors();
      after = this.describe(entry);
    }
    this.refresh();
    if (!holds(entry, after.value, wanted, before)) {
      throw new InteractionToolError(
        `"${before.label}" did not take the value ${JSON.stringify(value)}: it shows ${JSON.stringify(after.value)}.`
      );
    }
    return compact<ConversationFormFillResult>({ field: entry.name, value: after.value, error: after.error });
  }

  /** Maps a value to the option that the field knows, so that a label fills a field whose options have other values. */
  private resolve(entry: Entry, field: ConversationFormField, value: ConversationFormValue): ConversationFormValue {
    if (field.type === 'checkbox') return toBoolean(value);
    const options = field.options;
    if (!options?.length) return value;
    const pick = (one: string): ConversationFormOption => {
      const match = matchOption(
        options.map((o) => ({ ...o, el: o })),
        one
      );
      if (!match) {
        throw new InteractionToolError(
          noOptionMessage(
            field.label,
            one,
            options.map((o) => o.label)
          )
        );
      }
      return match.el;
    };
    // Native selects and radios are filled by value; custom widgets by the label that they show.
    const native = entry.kind === 'dom' && (entry.dom.kind === 'select' || entry.dom.kind === 'radio');
    const map = (one: string): string => (native ? pick(one).value : pick(one).label);
    if (Array.isArray(value)) return value.map(map);
    if (field.type === 'multiselect' && typeof value === 'string') return value.split(',').map((v) => map(v.trim()));
    return map(String(value));
  }
}

/** Whether a field holds a value after a fill. Lenient for widgets that show a label or a formatted date. */
/** Whether a text field shows the ISO date `iso` in a format of its own, such as 12/24/2026 or 24.12.2026. */
function sameDate(shown: string, iso: string | undefined): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  if (!m || !shown) return false;
  const [, y, mo, d] = m.map(Number) as [number, number, number, number];
  const nums = (shown.match(/\d+/g) ?? []).map(Number);
  if (nums.length === 3 && nums.includes(y)) {
    const rest = nums.filter((n) => n !== y);
    if ((rest[0] === mo && rest[1] === d) || (rest[0] === d && rest[1] === mo)) return true;
  }
  const parsed = new Date(shown);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.getFullYear() === y &&
    parsed.getMonth() + 1 === mo &&
    parsed.getDate() === d
  );
}

function holds(entry: Entry, actual: unknown, wanted: ConversationFormValue, before: ConversationFormField): boolean {
  if (entry.kind === 'declared' || entry.override?.get) return true; // the application reads its own state
  const dom = entry.dom;
  if (typeof wanted === 'boolean') return actual === wanted;
  const text = (v: unknown): string => norm(toText(v)).toLowerCase();
  const got = text(actual);
  const wants = Array.isArray(wanted) ? wanted.map((w) => norm(String(w)).toLowerCase()) : [text(wanted)];
  switch (dom.kind) {
    case 'text':
      // a number input normalizes "34.0" to "34"; a date input holds its ISO value
      return got === wants[0] || (dom.type === 'number' && Number(got) === Number(wants[0])) || sameDate(got, wants[0]);
    case 'select':
    case 'radio':
      return Array.isArray(actual)
        ? wants.every((w) => actual.map((a) => String(a).toLowerCase()).includes(w))
        : got === wants[0];
    case 'richtext':
      return got === wants[0];
    case 'combobox-button':
    case 'combobox-input': {
      const shown = `${got} ${text(widgetText(dom.el))}`;
      return wants.every((w) => shown.includes(w)) || (got !== text(before.value) && got !== '');
    }
    case 'segmented-date':
    case 'calendar-button':
      return got !== text(before.value);
    default:
      return true;
  }
}

const EVENTS = ['input', 'change', 'focusout', 'submit', 'reset'];
const RHF_ERROR_KEYS = new Set(['type', 'message', 'ref', 'types']);

/**
 * Collects the messages of an errors object of a form library into `out`, by dotted field name. A message is a
 * string, an object with a string `message`, or an array of messages; other objects and arrays hold the errors of
 * their fields.
 */
export function flattenErrors(errors: unknown, prefix: string, out: Map<string, string>, depth = 0): void {
  if (errors === null || errors === undefined || errors === false || depth > 8) return;
  const key = prefix || 'form';
  if (typeof errors === 'string') {
    if (errors) out.set(key, errors);
    return;
  }
  if (typeof errors !== 'object') return;
  if (Array.isArray(errors)) {
    // An array of messages for one field (VeeValidate, Angular), or the errors of the items of a list.
    if (errors.every((e) => typeof e === 'string')) {
      const message = errors.filter(Boolean).join(' ');
      if (message) out.set(key, message);
      return;
    }
    errors.forEach((item, i) => flattenErrors(item, prefix ? `${prefix}.${i}` : String(i), out, depth + 1));
    return;
  }
  const record = errors as Record<string, unknown>;
  if (typeof record['type'] === 'string' && Object.keys(record).every((k) => RHF_ERROR_KEYS.has(k))) {
    // React Hook Form: { type, message, ref, types }. Not Formik's errors of fields named `type` and `message`.
    const message = typeof record['message'] === 'string' && record['message'] ? record['message'] : record['type'];
    if (typeof message === 'string' && message) out.set(key, message);
    return;
  }
  const proto: unknown = Object.getPrototypeOf(record);
  if (proto !== Object.prototype && proto !== null) return;
  for (const [name, value] of Object.entries(record)) {
    flattenErrors(value, prefix ? `${prefix}.${name}` : name, out, depth + 1);
  }
}

function safeError(read: () => string | null | undefined): string | undefined {
  try {
    const message = read();
    return typeof message === 'string' && message ? message : undefined;
  } catch {
    return undefined;
  }
}

/** The most steps of Omnio's fills that `undo` takes back. */
const MAX_UNDO = 20;

/** Whether a value counts as empty: nothing, an empty text or list, or an unticked box. */
function isBlank(value: unknown): boolean {
  return (
    value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && !value.length)
  );
}

function sameValue(a: unknown, b: unknown): boolean {
  const text = (v: unknown) => (Array.isArray(v) ? v.map(String).sort().join('\n') : String(v)).trim().toLowerCase();
  return text(a) === text(b);
}

/** The value that empties a field again, for an undo: a field that was empty gets "" (or no tick). */
function emptyAs(value: unknown): ConversationFormValue {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? v : JSON.stringify(v)));
  return JSON.stringify(value);
}

/** The most bytes of UTF-8 that one app-state name holds. */
export const MAX_APP_STATE_BYTES = 4000;
/** The length of a text in bytes of UTF-8, as the app state counts it. */
export function byteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * The app state of a form, made to fit the size limit of an app-state name: first long option lists are cut to 20
 * options with `more_options`, then option lists are dropped, then long values are shortened. Omnio can still fill a
 * field by an option that it does not see: the fill matches the option on the page. A form that still does not fit,
 * such as one with a hundred fields, gets a status in place of its fields: how many are filled, the required ones still
 * empty, the problems and as many values as fit. `omnio_look` then shows the fields, a page at a time.
 */
export function fitAppState(
  description: string | undefined,
  fields: ConversationFormField[],
  errors: readonly string[] = []
): Record<string, unknown> {
  const make = (list: unknown[]): Record<string, unknown> => ({
    ...(description ? { description } : {}),
    fields: list,
    ...(errors.length ? { errors } : {}),
  });
  let content = make(fields);
  if (fitsState(content)) return content;
  const cut = (limit: number) =>
    fields.map((f) =>
      f.options && f.options.length > limit
        ? { ...f, options: f.options.slice(0, limit), more_options: f.options.length - limit }
        : f
    );
  for (const limit of [20, 5, 0]) {
    content = make(cut(limit).map((f) => (limit === 0 && 'options' in f ? { ...f, options: undefined } : f)));
    if (fitsState(content)) return content;
  }
  const short = (v: unknown): unknown => (typeof v === 'string' && v.length > 80 ? `${v.slice(0, 80)}…` : v);
  content = make(
    cut(0).map(({ options: _options, description: _description, ...f }) => ({ ...f, value: short(f.value) }))
  );
  return fitsState(content) ? content : formStatus(description, fields, errors);
}

/** The most required fields that a status lists as still empty. */
const MAX_NEEDED = 12;

/** The status of a form too big to list: see {@link fitAppState}. */
function formStatus(
  description: string | undefined,
  fields: ConversationFormField[],
  errors: readonly string[]
): Record<string, unknown> {
  const isFilled = (f: ConversationFormField) =>
    f.secret ? f.filled === true : f.value !== undefined && f.value !== null && f.value !== '' && f.value !== false;
  const needed = fields.filter((f) => f.required && !isFilled(f)).map((f) => f.name);
  const problems = Object.fromEntries(
    fields.filter((f) => f.error).map((f) => [f.name, String(f.error).slice(0, 160)])
  );
  const status: Record<string, unknown> = {
    ...(description ? { description: description.slice(0, 300) } : {}),
    fields: `${fields.length}, too many to list here: omnio_look shows them, a page at a time`,
    filled: `${fields.filter(isFilled).length}/${fields.length}`,
    ...(needed.length > 0 && { needed: needed.slice(0, MAX_NEEDED) }),
    ...(needed.length > MAX_NEEDED && { more_needed: needed.length - MAX_NEEDED }),
    ...(fields.some((f) => f.typed_by_user) && {
      typed_by_user: fields
        .filter((f) => f.typed_by_user)
        .map((f) => f.name)
        .slice(0, 30),
    }),
    ...(Object.keys(problems).length > 0 && { problems }),
    ...(errors.length > 0 && { errors: errors.map((e) => e.slice(0, 160)) }),
  };
  // As many values as fit, so that Omnio does not have to look before it talks about what the user filled.
  const values: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.secret || !isFilled(f)) continue;
    values[f.name] = typeof f.value === 'string' && f.value.length > 80 ? `${f.value.slice(0, 80)}…` : f.value;
    if (!fitsState({ ...status, values })) {
      delete values[f.name];
      break;
    }
  }
  if (Object.keys(values).length > 0) status.values = values;
  if (fitsState(status)) return status;
  // Problems and errors of a page can be long too: keep the counts.
  delete status.values;
  if (status.problems) status.problems = `${Object.keys(problems).length}: omnio_look shows them`;
  if (status.errors) status.errors = errors.length;
  return status;
}

function fitsState(content: unknown): boolean {
  return byteLength(JSON.stringify(content)) <= MAX_APP_STATE_BYTES;
}

function toText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(toText).join(', ');
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  return JSON.stringify(value) ?? '';
}

function toOptions(options: readonly (string | ConversationFormOption)[]): DomFieldOption[] {
  return options.map(toOption).filter((o): o is DomFieldOption => o !== null);
}

function safeGet(get: () => unknown): unknown {
  try {
    return get();
  } catch {
    return null;
  }
}

/** Drops the keys whose value is `undefined`, so that the app state stays small. */
function compact<R>(value: { [K in keyof R]: R[K] | undefined }): R {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as R;
}

function stripUndefined<T extends object>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]: Exclude<T[K], undefined>;
  };
}

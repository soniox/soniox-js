import { noOptionMessage, onlyWordMatch } from '@soniox/core';

/**
 * Reads the fields of a form from the DOM, and fills them the way a user would.
 *
 * The functions here work with any framework and form library that renders real DOM controls: they set values
 * through the native value setter and dispatch the events that the frameworks listen to, and they operate custom
 * widgets (ARIA comboboxes, segmented date fields, calendar pop-ups, rich text editors) through clicks and
 * keystrokes.
 *
 * @internal
 */

/** The ways that the form helper reads and fills a control. */
export type DomFieldKind =
  | 'text'
  | 'select'
  | 'checkbox'
  | 'radio'
  | 'aria-checkbox'
  | 'combobox-button'
  | 'combobox-input'
  | 'segmented-date'
  | 'calendar-button'
  | 'richtext';

/** One option of a field. */
export type DomFieldOption = { value: string; label: string };

/** A control of the form, as the scan finds it. */
export type DomField = {
  kind: DomFieldKind;
  /** The element that the helper reads and operates. For a radio group, the first radio button. */
  el: HTMLElement;
  /** The radio buttons of a radio group. */
  group?: HTMLInputElement[] | undefined;
  /** The segments of a segmented date field. */
  segments?: HTMLElement[] | undefined;
  name: string;
  label: string;
  /** The type that Omnio sees: the `type` of an input, or `select`, `multiselect`, `radio`, `checkbox`, `combobox`, `date` or `richtext`. */
  type: string;
  required: boolean;
  multiple: boolean;
  /** The options, when the DOM shows them. Custom selects render their options only while open. */
  options?: DomFieldOption[] | undefined;
  /** The hint of `data-omnio-description`. */
  description?: string | undefined;
  /** The ids of the elements that show the validation message, from `data-omnio-error`. */
  errorIds?: string | undefined;
  /**
   * A password, payment card field or one-time code: Omnio sees that it is there and whether it is filled, never its
   * value, and cannot fill it.
   */
  secret?: boolean | undefined;
};

/** An error of a fill, with a message for Omnio. */
export class DomFillError extends Error {
  override name = 'DomFillError';
}

/** The `autocomplete` tokens that mark sensitive fields. */
const SENSITIVE_AUTOCOMPLETE = /\b(cc-[a-z-]+|one-time-code|current-password)\b/;
/**
 * `new-password` marks a secret only on a plain input that the user types in: antd and others set it on every select,
 * to block autofill.
 */
const NEW_PASSWORD = /\bnew-password\b/;
/** The words of a `name` or an `id` that mark a secret, such as `pin`, `user_password` or `cardNumber`. */
const SECRET_WORDS = new Set(['password', 'passwd', 'pwd', 'passcode', 'pin', 'cvv', 'cvc', 'csc', 'otp']);
const SECRET_JOINED = /(cardnumber|ccnumber|ccnum|securitycode|onetimecode|pincode)/;
const BUTTON_INPUTS = new Set(['submit', 'button', 'reset', 'image', 'file', 'hidden']);
const CONTROLS =
  'input,select,textarea,[role=combobox],[contenteditable=""],[contenteditable=true],' +
  '[role=checkbox]:not(input),[role=switch]:not(input),[role=group],button[aria-haspopup=dialog]';
const OPTION_LIKE = '[role=option],mat-option,[class*="option"],[class*="item"],li';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** Collapses the white space of a text. */
export const norm = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();

function textOfIds(ids: string, doc: Document): string {
  return norm(
    ids
      .split(/\s+/)
      .map((id) => doc.getElementById(id)?.textContent ?? '')
      .join(' ')
  );
}

/** The `data-omnio="<label>"` of an element, unless it is `off`. */
export function omnioLabel(el: Element): string | undefined {
  const value = norm(el.getAttribute('data-omnio'));
  return value && value !== 'off' ? value : undefined;
}

/** The accessible label of a control, by the usual rules, with `data-omnio="<label>"` first. */
export function labelOf(el: HTMLElement): string {
  const doc = el.ownerDocument;
  const hint = omnioLabel(el);
  if (hint) return hint;
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = textOfIds(labelledBy, doc);
    if (text) return text;
  }
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) return norm(ariaLabel);
  const labels = (el as HTMLInputElement).labels;
  if (labels && labels.length > 0 && labels[0]) return labelText(labels[0], el);
  if (el.id) {
    const label = doc.querySelector(`label[for="${cssEscape(el.id)}"]`);
    if (label) return labelText(label, el);
  }
  const wrap = el.closest('label');
  if (wrap) return labelText(wrap, el);
  return el.getAttribute('placeholder') ?? (el as HTMLInputElement).name ?? el.id ?? '';
}

/**
 * The text of a label, without what is not its name: the controls inside it (such as the options of a wrapped
 * select), hints, and the field's messages (aria-describedby, alerts).
 */
function labelText(label: Element, el: HTMLElement): string {
  const described = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  const skip = [
    'select',
    'textarea',
    'option',
    'button',
    '[role=listbox]',
    '[role=alert]',
    'small',
    ...described.map((id) => `#${cssEscape(id)}`),
  ].join(',');
  if (!label.querySelector(skip)) return norm(label.textContent);
  const copy = label.cloneNode(true) as Element;
  copy.querySelectorAll(skip).forEach((n) => n.remove());
  return norm(copy.textContent) || norm(label.textContent);
}

function cssEscape(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&');
}

/**
 * The inputs that were once of type `password`: a "show password" button turns them into text inputs, and they still
 * hold the password.
 */
const ONCE_PASSWORD = new WeakSet<Element>();

/**
 * Whether a control holds a secret: a password (by its type, its `autocomplete`, its `name` or its `id`, also after a
 * "show password" button made it a text input), a payment card field, a PIN or a one-time code.
 */
export function isSecretControl(el: Element): boolean {
  if (el instanceof HTMLInputElement && el.type === 'password') {
    ONCE_PASSWORD.add(el);
    return true;
  }
  if (ONCE_PASSWORD.has(el)) return true;
  const autocomplete = el.getAttribute('autocomplete') ?? '';
  if (SENSITIVE_AUTOCOMPLETE.test(autocomplete)) return true;
  // Only an input that the user types in: a select, a combobox or a checkbox holds no secret of its own.
  const typed =
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLInputElement &&
      ['text', 'password', 'tel', 'number', 'search', ''].includes(el.type) &&
      el.getAttribute('role') !== 'combobox');
  if (!typed) return false;
  if (NEW_PASSWORD.test(autocomplete)) return true;
  return [el.getAttribute('name'), el.id].some((name) => name && secretName(name));
}

/** Whether a `name` or an `id` names a secret: split into words, so that `passport` or `spin` do not count. */
function secretName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some((word) => SECRET_WORDS.has(word)) || SECRET_JOINED.test(words.join(''));
}

/** Whether an element is editable rich text. jsdom has no `isContentEditable`, so the attribute counts too. */
function isEditable(el: HTMLElement): boolean {
  if (el.isContentEditable) return true;
  const attr = el.getAttribute('contenteditable');
  return attr === '' || attr === 'true' || attr === 'plaintext-only';
}

/** Whether an element shows on the page. Without layout (as in jsdom), only the styles count. */
function isShown(el: HTMLElement): boolean {
  if (el.closest('[hidden]')) return false;
  const style = el.ownerDocument.defaultView?.getComputedStyle(el);
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) return false;
  return true;
}

/** Whether a control is an internal helper of a widget, not a field: hidden from assistive technology, or a 1-pixel input. */
function isHelperControl(el: HTMLElement): boolean {
  if (el.closest('[aria-hidden="true"]') && el.getAttribute('role') !== 'combobox') return true;
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) return false; // styled checkboxes use opacity 0
  if (el.getAttribute('role') === 'combobox') return false; // Mantine and antd shrink the input of a closed select
  if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (style && parseFloat(style.opacity) === 0) return true;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.width <= 1 && rect.height <= 1) return true;
  }
  return false;
}

function parseOptionHint(hint: string): DomFieldOption[] {
  try {
    const parsed: unknown = JSON.parse(hint);
    if (Array.isArray(parsed)) return parsed.map(toOption).filter((o): o is DomFieldOption => o !== null);
  } catch {
    // a comma-separated list
  }
  return hint
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => ({ value: s, label: s }));
}

/** Turns `'x'` or `{ value, label }` into an option. */
export function toOption(option: unknown): DomFieldOption | null {
  if (typeof option === 'string' || typeof option === 'number') return { value: String(option), label: String(option) };
  if (option && typeof option === 'object') {
    const { value, label } = option as { value?: unknown; label?: unknown };
    if (value === undefined && label === undefined) return null;
    const v = String(value ?? label);
    return { value: v, label: String(label ?? value) };
  }
  return null;
}

function radioGroupLabel(el: HTMLInputElement): string {
  const group = el.closest('fieldset,[role=radiogroup]');
  if (!group) return el.name;
  const hint = omnioLabel(group);
  if (hint) return hint;
  const legend = group.querySelector('legend');
  if (legend) return norm(legend.textContent);
  const labelledBy = group.getAttribute('aria-labelledby');
  if (labelledBy) return textOfIds(labelledBy, el.ownerDocument);
  return norm(group.getAttribute('aria-label')) || el.name;
}

function ownedListbox(el: HTMLElement): HTMLElement | null {
  const id = el.getAttribute('aria-controls') ?? el.getAttribute('aria-owns');
  return id ? el.ownerDocument.getElementById(id) : null;
}

/**
 * Finds the fields of a form.
 *
 * @param root - The form, or any element that holds the fields.
 * @returns The fields in document order. The scan leaves out buttons, hidden controls, the internal controls of
 * widgets and the controls with `data-omnio="off"`. Passwords, payment cards and one-time codes are in, marked
 * `secret`: Omnio sees that they are there and whether they are filled, never their values.
 */
export function scanDom(root: HTMLElement): DomField[] {
  const fields: DomField[] = [];
  const seenRadio = new Set<string>();
  const covered: HTMLElement[] = [];
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(CONTROLS))) {
    if (covered.some((c) => c !== el && c.contains(el))) continue;
    if (el.closest('[data-omnio="off"]')) continue;
    const role = el.getAttribute('role');
    const tag = el.tagName.toLowerCase();
    if (role === 'group') {
      // A segmented date field (MUI X): editable spin buttons in a group.
      const segments = Array.from(el.querySelectorAll<HTMLElement>('[role=spinbutton]'));
      if (segments.length === 0 || !segments.some(isEditable)) continue;
      covered.push(el);
      fields.push(base(el, 'segmented-date', 'date', { segments }));
      continue;
    }
    if (el.dataset['omnio'] === 'off' || !isShown(el) || isHelperControl(el)) continue;
    if (el instanceof HTMLInputElement && BUTTON_INPUTS.has(el.type)) continue;
    if ((el as HTMLInputElement).disabled) continue;

    if (tag === 'button' && el.getAttribute('aria-haspopup') === 'dialog') {
      // A calendar-only date picker (Mantine DatePickerInput), but not the icon button next to a typable date input.
      if (/open|choose|calendar|pick/i.test(el.getAttribute('aria-label') ?? '')) continue;
      fields.push(base(el, 'calendar-button', 'date'));
    } else if (isEditable(el) && tag !== 'input' && tag !== 'textarea') {
      covered.push(el);
      fields.push(base(el, 'richtext', 'richtext'));
    } else if (el instanceof HTMLSelectElement) {
      fields.push(
        base(el, 'select', el.multiple ? 'multiselect' : 'select', {
          multiple: el.multiple,
          options: Array.from(el.options)
            .filter((o) => !o.disabled || o.value !== '')
            .map((o) => ({ value: o.value, label: norm(o.textContent) })),
        })
      );
    } else if (el instanceof HTMLInputElement && el.type === 'radio') {
      const key = el.name || el.id;
      if (seenRadio.has(key)) continue;
      seenRadio.add(key);
      const group = el.name
        ? Array.from(root.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${cssEscape(el.name)}"]`))
        : [el];
      fields.push({
        ...base(el, 'radio', 'radio', { group, options: group.map((r) => ({ value: r.value, label: labelOf(r) })) }),
        label: radioGroupLabel(el),
        name: el.dataset['omnioId'] || group.find((r) => r.dataset['omnioId'])?.dataset['omnioId'] || el.name || el.id,
        required: group.some((r) => r.required),
      });
    } else if (el instanceof HTMLInputElement && el.type === 'checkbox') {
      fields.push(base(el, 'checkbox', 'checkbox'));
    } else if (role === 'checkbox' || role === 'switch') {
      fields.push(base(el, 'aria-checkbox', 'checkbox'));
    } else if (role === 'combobox') {
      const typable = el instanceof HTMLInputElement && !el.readOnly;
      const multiple =
        ownedListbox(el)?.getAttribute('aria-multiselectable') === 'true' ||
        el.getAttribute('aria-multiselectable') === 'true';
      fields.push(
        base(el, typable ? 'combobox-input' : 'combobox-button', multiple ? 'multiselect' : 'select', { multiple })
      );
    } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      const options =
        el instanceof HTMLInputElement && el.list
          ? Array.from(el.list.querySelectorAll('option')).map((o) => ({
              value: o.value,
              label: norm(o.label || o.value),
            }))
          : undefined;
      fields.push(base(el, 'text', el instanceof HTMLTextAreaElement ? 'textarea' : el.type || 'text', { options }));
    }
  }
  for (const field of fields) {
    if (isSecretControl(field.el)) field.secret = true;
    const hint = hintOf(field, 'omnioOptions');
    if (hint) field.options = parseOptionHint(hint);
    const description = norm(hintOf(field, 'omnioDescription'));
    if (description) field.description = description;
    const errorIds = norm(hintOf(field, 'omnioError'));
    if (errorIds) field.errorIds = errorIds;
  }
  return fields;
}

/** A `data-omnio-*` hint of a field: on its control, or for a radio group, on the group. */
function hintOf(field: DomField, key: string): string | undefined {
  const own = field.el.dataset[key];
  if (own !== undefined || field.kind !== 'radio') return own;
  const group = field.el.closest('fieldset,[role=radiogroup]');
  return group instanceof HTMLElement ? group.dataset[key] : undefined;
}

function base(el: HTMLElement, kind: DomFieldKind, type: string, extra: Partial<DomField> = {}): DomField {
  const label = labelOf(el);
  return {
    kind,
    el,
    type,
    label,
    name: el.dataset['omnioId'] || (el as HTMLInputElement).name || el.id || label,
    required:
      (el as HTMLInputElement).required === true ||
      el.getAttribute('aria-required') === 'true' ||
      el.hasAttribute('required'),
    multiple: false,
    ...extra,
  };
}

/** The current value of a field, as the page shows it. */
export function readDom(field: DomField): string | boolean | string[] | null {
  const el = field.el;
  switch (field.kind) {
    case 'radio':
      return field.group?.find((r) => r.checked)?.value ?? null;
    case 'checkbox':
      return (el as HTMLInputElement).checked;
    case 'aria-checkbox':
      return el.getAttribute('aria-checked') === 'true' || el.getAttribute('data-state') === 'checked';
    case 'select': {
      const select = el as HTMLSelectElement;
      return select.multiple ? Array.from(select.selectedOptions).map((o) => o.value) : select.value;
    }
    case 'richtext':
      return norm(el.innerText ?? el.textContent);
    case 'segmented-date':
      return (field.segments ?? []).map((s) => norm(s.textContent)).join(' / ');
    case 'calendar-button':
      return displayText(el);
    case 'combobox-button':
      // a read-only input (Mantine, antd) or a button-like element (MUI, Radix) that shows the selected label
      return el instanceof HTMLInputElement ? el.value || hiddenValue(el) || widgetText(el) : displayText(el);
    case 'combobox-input':
      return (el as HTMLInputElement).value || hiddenValue(el) || widgetText(el);
    case 'text':
      return (el as HTMLInputElement).value;
  }
}

/** The value of the hidden input that a custom select keeps for form submission (react-select), near its input. */
function hiddenValue(el: HTMLElement): string {
  let node: HTMLElement | null = el.parentElement;
  for (let i = 0; i < 4 && node && node.tagName !== 'FORM'; i++, node = node.parentElement) {
    const hidden = node.querySelector<HTMLInputElement>('input[type=hidden][name]');
    if (hidden) return hidden.value;
  }
  return '';
}

/** The text that a widget shows around its input: the chips of a multi-select, or the selected label. */
export function widgetText(el: HTMLElement): string {
  let node: HTMLElement | null = el.parentElement;
  for (let i = 0; i < 3 && node && node.parentElement && !node.parentElement.querySelector('label'); i++) {
    node = node.parentElement;
  }
  return node ? displayText(node) : '';
}

function displayText(el: HTMLElement): string {
  const clone = el.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('label, legend, [aria-hidden="true"], input').forEach((n) => n.remove());
  return norm(clone.textContent).replace(/\u200b/g, '');
}

/**
 * The validation message of a field: the shown text of the elements that `data-omnio-error` names, the text that
 * `aria-errormessage` or `aria-describedby` points to when the field has `aria-invalid="true"`, or the browser's
 * message of a native control that holds an invalid value.
 */
export function errorOfDom(field: DomField): string | undefined {
  const el = field.el;
  const doc = el.ownerDocument;
  if (field.errorIds) {
    // Libraries render the message element only while the field is invalid, or hide it while it is valid.
    const text = norm(
      field.errorIds
        .split(/\s+/)
        .map((id) => doc.getElementById(id))
        .filter((node): node is HTMLElement => node !== null && isShown(node))
        .map((node) => node.textContent ?? '')
        .join(' ')
    );
    if (text) return text;
  }
  if (el.getAttribute('aria-invalid') === 'true') {
    const ids = el.getAttribute('aria-errormessage') ?? el.getAttribute('aria-describedby');
    return (ids && textOfIds(ids, doc)) || 'invalid';
  }
  if (
    (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) &&
    el.willValidate &&
    !el.validity.valid &&
    !el.validity.valueMissing
  ) {
    return el.validationMessage || 'invalid';
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Events

function nativeSetValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  // The setter of the prototype, not of the element: React and others patch the element's own `value` property
  // to track changes, and ignore an input event whose value went through it.
  const win = el.ownerDocument.defaultView ?? window;
  const proto =
    el instanceof win.HTMLTextAreaElement
      ? win.HTMLTextAreaElement.prototype
      : el instanceof win.HTMLSelectElement
        ? win.HTMLSelectElement.prototype
        : win.HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) descriptor.set.call(el, value);
  else el.value = value;
}

function fire(el: EventTarget, event: Event): void {
  el.dispatchEvent(event);
}

function win(el: Element): Window & typeof globalThis {
  return el.ownerDocument.defaultView ?? window;
}

function inputEvent(el: Element, type: string, data: string | null, inputType: string): Event {
  const w = win(el);
  return typeof w.InputEvent === 'function'
    ? new w.InputEvent(type, { bubbles: true, cancelable: type === 'beforeinput', composed: true, data, inputType })
    : new w.Event(type, { bubbles: true, composed: true });
}

function plainEvent(el: Element, type: string): Event {
  return new (win(el).Event)(type, { bubbles: true, cancelable: true, composed: true });
}

/** A press of the primary mouse button, as pointer and mouse events. */
function press(el: HTMLElement): void {
  const w = win(el);
  const rect = el.getBoundingClientRect();
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    button: 0,
    buttons: 1,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
    pointerType: 'mouse',
    isPrimary: true,
    pointerId: 1,
  };
  const Pointer = typeof w.PointerEvent === 'function' ? w.PointerEvent : w.MouseEvent;
  fire(el, new Pointer('pointerdown', init));
  fire(el, new w.MouseEvent('mousedown', init));
  el.focus?.();
  fire(el, new Pointer('pointerup', { ...init, buttons: 0 }));
  fire(el, new w.MouseEvent('mouseup', { ...init, buttons: 0 }));
  fire(el, new w.MouseEvent('click', { ...init, buttons: 0 }));
}

const KEY_CODES: Record<string, number> = { Escape: 27, Enter: 13, ArrowDown: 40, ArrowUp: 38 };
/** A key press. The events carry `keyCode`, which the Angular CDK reads. */
function pressKey(el: EventTarget, key: string): void {
  const node = el as Element;
  const w = node.ownerDocument ? win(node) : window;
  for (const type of ['keydown', 'keyup']) {
    const event = new w.KeyboardEvent(type, { key, code: key, bubbles: true, cancelable: true, composed: true });
    const code = KEY_CODES[key] ?? 0;
    Object.defineProperty(event, 'keyCode', { get: () => code });
    Object.defineProperty(event, 'which', { get: () => code });
    fire(el, event);
  }
}

// ---------------------------------------------------------------------------
// Fill

/** The timings of the fill, in milliseconds. */
export type DomFillTimings = {
  /** The longest wait for a list of options to open or to filter. */
  open_ms: number;
  /** The longest wait for options that load from a server after typing. */
  load_ms: number;
  /** The wait for a pop-up to settle before a click on an option. Radix ignores a click right after it opens. */
  settle_ms: number;
};

export const DEFAULT_TIMINGS: DomFillTimings = { open_ms: 700, load_ms: 3000, settle_ms: 150 };

/**
 * Fills one field with a value, as a user would.
 *
 * @throws {DomFillError} When the field has no such option, or a widget does not respond.
 */
export async function fillDom(
  field: DomField,
  value: string | number | boolean | string[],
  timings: DomFillTimings = DEFAULT_TIMINGS
): Promise<void> {
  const el = field.el;
  switch (field.kind) {
    case 'text': {
      const input = el as HTMLInputElement | HTMLTextAreaElement;
      const text = Array.isArray(value) ? value.join(', ') : String(value);
      input.focus();
      nativeSetValue(input, text);
      fire(input, inputEvent(input, 'input', text, 'insertReplacementText'));
      fire(input, plainEvent(input, 'change'));
      input.blur();
      return;
    }
    case 'select': {
      const select = el as HTMLSelectElement;
      const wanted = Array.isArray(value) ? value : select.multiple ? String(value).split(',') : [String(value)];
      const options = Array.from(select.options);
      const picks = wanted.map((w) => {
        const match = matchOption(
          options.map((o) => ({ value: o.value, label: norm(o.textContent), el: o })),
          w
        );
        if (!match) throw noOption(field, w);
        return match.el;
      });
      select.focus();
      if (select.multiple) for (const option of options) option.selected = picks.includes(option);
      else if (picks[0]) nativeSetValue(select, picks[0].value);
      fire(select, plainEvent(select, 'input'));
      fire(select, plainEvent(select, 'change'));
      select.blur();
      return;
    }
    case 'checkbox': {
      const box = el as HTMLInputElement;
      if (box.checked !== toBoolean(value)) box.click();
      box.blur();
      return;
    }
    case 'aria-checkbox':
      if (readDom(field) !== toBoolean(value)) press(el);
      return;
    case 'radio': {
      const options = (field.group ?? []).map((r) => ({ value: r.value, label: labelOf(r), el: r }));
      const match = matchOption(options, String(value));
      if (!match) throw noOption(field, String(value));
      if (!match.el.checked) match.el.click();
      match.el.blur();
      return;
    }
    case 'richtext':
      await fillRichText(el, Array.isArray(value) ? value.join(', ') : String(value));
      return;
    case 'segmented-date':
      await fillSegments(field, String(value));
      return;
    case 'calendar-button':
      await fillCalendar(el, String(value));
      return;
    case 'combobox-button':
    case 'combobox-input': {
      const values = Array.isArray(value) ? value : field.multiple ? String(value).split(',') : [String(value)];
      for (const one of values) {
        const ok = await chooseOption(el, one.trim(), field.kind === 'combobox-input', timings);
        if (ok !== true) throw noOption(field, one.trim(), ok);
      }
      return;
    }
  }
}

function noOption(field: DomField, value: string, seen: string[] = []): DomFillError {
  const labels = field.options?.length ? field.options.map((o) => o.label) : seen;
  if (labels.length > 20) return new DomFillError(noOptionMessage(field.label, value, labels));
  const known = labels.length ? ` Options: ${labels.join(', ')}${seen.length >= 40 ? ', …' : ''}.` : '';
  return new DomFillError(`"${field.label}" has no option "${value}".${known}`);
}

/** Reads a boolean from a tool argument: `true`, or a word such as "yes", "on" or "checked". */
export function toBoolean(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  return /^(true|yes|y|on|1|checked|check|tick|ticked|selected)$/i.test(String(value).trim());
}

type Candidate<E> = { value: string | null; label: string; el: E };
/**
 * Finds an option by its value, then by its label, then as the one option whose words start with the words given, such
 * as "York" for "New York". Case does not count. Several options that fit, such as "Korea" for "North Korea" and
 * "South Korea", match none: a guess would fill the wrong one, and the error lists the options for Omnio to ask.
 */
export function matchOption<E>(options: Candidate<E>[], wanted: string): Candidate<E> | undefined {
  const w = norm(wanted).toLowerCase();
  if (!w) return options.find((o) => (o.value ?? '') === '');
  return (
    options.find((o) => (o.value ?? '').toLowerCase() === w) ??
    options.find((o) => norm(o.label).toLowerCase() === w) ??
    onlyWordMatch(
      options.filter((o) => norm(o.label) !== ''),
      w,
      (o) => norm(o.label)
    )
  );
}

async function fillRichText(el: HTMLElement, text: string): Promise<void> {
  const doc = el.ownerDocument;
  el.focus();
  const selection = doc.getSelection();
  if (selection) {
    const range = doc.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  await sleep(50); // Lexical syncs its selection on selectionchange
  // execCommand goes through beforeinput, which ProseMirror (Tiptap) and Lexical handle, so their state updates.
  const done = typeof doc.execCommand === 'function' && doc.execCommand('insertText', false, text);
  if (!done) {
    el.textContent = text;
    fire(el, inputEvent(el, 'input', text, 'insertText'));
  }
  await sleep(30);
  el.blur();
}

function parseIsoDate(value: string): { year: string; month: string; day: string } {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) throw new DomFillError(`A date must be written as YYYY-MM-DD, not "${value}".`);
  return { year: match[1] ?? '', month: match[2] ?? '', day: match[3] ?? '' };
}

async function fillSegments(field: DomField, value: string): Promise<void> {
  const parts = parseIsoDate(value);
  const doc = field.el.ownerDocument;
  for (const segment of field.segments ?? []) {
    const name = (segment.getAttribute('aria-label') ?? '').toLowerCase();
    const key = (['year', 'month', 'day'] as const).find((k) => name.includes(k));
    if (!key) continue;
    segment.focus();
    await sleep(60); // the field selects the segment after focus
    for (const ch of parts[key]) {
      if (!(typeof doc.execCommand === 'function' && doc.execCommand('insertText', false, ch))) {
        pressKey(segment, ch);
      }
      await sleep(20);
    }
  }
  (doc.activeElement as HTMLElement | null)?.blur?.();
}

async function fillCalendar(el: HTMLElement, value: string): Promise<void> {
  const { year, month, day } = parseIsoDate(value);
  const wanted = new Date(Number(year), Number(month) - 1, Number(day)).toDateString();
  const doc = el.ownerDocument;
  press(el);
  await sleep(300);
  for (let step = 0; step < 240; step++) {
    const popup = Array.from(doc.querySelectorAll<HTMLElement>('[role=dialog],[class*="opover"],[class*="dropdown"]'))
      .filter(isOpen)
      .pop();
    if (!popup) throw new DomFillError('The calendar did not open.');
    const days = Array.from(
      popup.querySelectorAll<HTMLElement>('button[aria-label],td[aria-label],[role=gridcell][aria-label]')
    )
      .map((b) => ({ b, t: Date.parse(b.getAttribute('aria-label') ?? '') }))
      .filter((d) => !Number.isNaN(d.t));
    const hit = days.find((d) => new Date(d.t).toDateString() === wanted);
    if (hit) {
      press(hit.b);
      await sleep(150);
      return;
    }
    const last = days[days.length - 1];
    if (!last) throw new DomFillError('The calendar has no labelled days.');
    const forward = new Date(wanted).getTime() > last.t;
    const nav = Array.from(popup.querySelectorAll<HTMLElement>('button')).find((b) => {
      const label = b.getAttribute('aria-label') ?? '';
      return forward
        ? b.dataset['direction'] === 'next' || /next/i.test(label)
        : b.dataset['direction'] === 'previous' || /prev/i.test(label);
    });
    if (!nav) throw new DomFillError('The calendar has no month navigation.');
    press(nav);
    await sleep(60);
  }
  throw new DomFillError(`The calendar did not reach ${value}.`);
}

/** Whether an element is laid out with a real box: options of 0 pixels are ARIA copies that antd keeps for screen readers. */
function hasBox(el: Element): boolean {
  const rect = el.getBoundingClientRect();
  return rect.width > 4 && rect.height > 4;
}

function isOpen(el: HTMLElement): boolean {
  return el.isConnected && hasBox(el);
}

const listboxes = (doc: Document): Set<Element> => new Set(doc.querySelectorAll('[role=listbox]'));

function findVisibleOption(el: HTMLElement, before: Set<Element>, wanted: string): HTMLElement | null {
  const doc = el.ownerDocument;
  const owned = ownedListbox(el);
  const boxes = [owned, ...Array.from(doc.querySelectorAll<HTMLElement>('[role=listbox]'))].filter(
    (b): b is HTMLElement => !!b && (b === owned || !before.has(b))
  );
  for (const box of boxes) {
    const options = Array.from(box.querySelectorAll<HTMLElement>('[role=option]')).map((o) => ({
      value: o.getAttribute('data-value'),
      label: norm(o.textContent),
      el: o,
    }));
    const match = matchOption(options, wanted);
    if (match && hasBox(match.el) && isShown(match.el)) return match.el;
  }
  // Libraries whose visible options carry no role (antd) or sit outside the listbox: match by text.
  const w = norm(wanted).toLowerCase();
  const found = Array.from(doc.querySelectorAll<HTMLElement>(OPTION_LIKE)).filter(
    (x) =>
      hasBox(x) &&
      norm(x.textContent).toLowerCase() === w &&
      !x.closest('label,legend,[role=combobox]') &&
      !x.querySelector('input,select,textarea,[role=combobox]') &&
      !x.closest('[class*="single-value"],[class*="singleValue"],[class*="selection-item"],[class*="multi-value"]') &&
      !el.contains(x)
  );
  return found.find((x) => x.matches('[role=option],mat-option')) ?? found[found.length - 1] ?? null;
}

/** The texts of the options shown in the pop-up of a combobox now, at most `max`: for Omnio when a value matched none. */
function visibleOptionTexts(el: HTMLElement, before: Set<Element>, prior?: Set<Element>, max = 40): string[] {
  const doc = el.ownerDocument;
  const owned = ownedListbox(el);
  const boxes = [owned, ...Array.from(doc.querySelectorAll<HTMLElement>('[role=listbox]'))].filter(
    (b): b is HTMLElement => !!b && (b === owned || !before.has(b))
  );
  const shown = (o: HTMLElement): boolean => hasBox(o) && isShown(o);
  let found = boxes.flatMap((box) => Array.from(box.querySelectorAll<HTMLElement>('[role=option]'))).filter(shown);
  if (found.length === 0) {
    // Options with no role, or only 0px ARIA stubs (antd): the option-like elements of a pop-up outside the form.
    // Without `prior` (the option-like elements before the pop-up opened), only those outside the form.
    const form = prior ? null : el.closest('form');
    found = Array.from(doc.querySelectorAll<HTMLElement>(OPTION_LIKE)).filter(
      (x) =>
        shown(x) &&
        !prior?.has(x) &&
        !x.closest('label,legend,[role=combobox]') &&
        !el.contains(x) &&
        !form?.contains(x) &&
        !x.querySelector(OPTION_LIKE)
    );
  }
  const texts = found.map((o) => norm(o.textContent)).filter(Boolean);
  return [...new Set(texts)].slice(0, max);
}

/**
 * The options of a custom select that renders them only while open: opens its pop-up, reads the options it shows (at
 * most 40, without scrolling a long list) and closes it.
 */
export async function readPopupOptions(field: DomField, timings: DomFillTimings = DEFAULT_TIMINGS): Promise<string[]> {
  if (field.kind !== 'combobox-button' && field.kind !== 'combobox-input') return [];
  const el = field.el;
  const before = listboxes(el.ownerDocument);
  const prior = new Set(Array.from(el.ownerDocument.querySelectorAll(OPTION_LIKE)));
  if (el.getAttribute('aria-expanded') !== 'true') press(el);
  let seen: string[] = [];
  for (let waited = 0; waited <= timings.open_ms && seen.length === 0; waited += 50) {
    await sleep(50);
    seen = visibleOptionTexts(el, before, prior);
  }
  await close(el);
  // Wait for the pop-up to go, so that the next field does not read or pick from it.
  for (let waited = 0; waited < 400 && visibleOptionTexts(el, before, prior).length > 0; waited += 40) await sleep(40);
  return seen;
}

async function waitForOption(
  el: HTMLElement,
  before: Set<Element>,
  wanted: string,
  timeout: number
): Promise<HTMLElement | null> {
  const start = Date.now();
  for (;;) {
    const found = findVisibleOption(el, before, wanted);
    if (found || Date.now() - start >= timeout) return found;
    await sleep(40);
  }
}

/** The scrolling container of an open list of options, for virtualized lists. */
function findScroller(el: HTMLElement): HTMLElement | null {
  const doc = el.ownerDocument;
  const candidates = Array.from(doc.querySelectorAll<HTMLElement>(OPTION_LIKE)).filter(
    (x) => hasBox(x) && !x.closest('label') && !el.contains(x)
  );
  for (const option of candidates) {
    for (let node = option.parentElement; node && node !== doc.body; node = node.parentElement) {
      const style = win(node).getComputedStyle(node);
      if (
        node.scrollHeight > node.clientHeight + 2 &&
        /(auto|scroll|hidden)/.test(style.overflowY) &&
        node.clientHeight > 40
      )
        return node;
    }
  }
  return null;
}

/**
 * Opens a combobox and picks an option: an option already in view first; then, for a typable combobox, the text
 * typed to filter the list or to load options from a server; then the option found by scrolling a virtualized list.
 */
async function chooseOption(
  el: HTMLElement,
  wanted: string,
  typable: boolean,
  timings: DomFillTimings
): Promise<true | string[]> {
  const doc = el.ownerDocument;
  const before = listboxes(doc);
  if (el.getAttribute('aria-expanded') !== 'true') press(el);
  else el.focus();
  let option = await waitForOption(el, before, wanted, timings.open_ms);
  if (!option && typable) {
    const input = el as HTMLInputElement;
    nativeSetValue(input, wanted);
    fire(input, inputEvent(input, 'input', wanted, 'insertText'));
    option = await waitForOption(el, before, wanted, timings.load_ms);
  }
  if (!option) {
    const scroller = findScroller(el);
    if (scroller) {
      scroller.scrollTop = 0;
      await sleep(40);
      for (let i = 0; i < 5000 && !option; i++) {
        const previous = scroller.scrollTop;
        scroller.scrollTop += Math.max(scroller.clientHeight - 20, 20);
        fire(scroller, plainEvent(scroller, 'scroll'));
        await sleep(16);
        option = findVisibleOption(el, before, wanted);
        if (scroller.scrollTop === previous) break;
      }
    }
  }
  if (!option) {
    const seen = visibleOptionTexts(el, before);
    if (typable && (await takesFreeEntry(el as HTMLInputElement, wanted))) {
      await close(el);
      return true;
    }
    if (typable) {
      // Typed text left behind can still be taken on blur, after the fill said no.
      const input = el as HTMLInputElement;
      nativeSetValue(input, '');
      fire(input, inputEvent(input, 'input', '', 'deleteContentBackward'));
    }
    await close(el);
    return seen;
  }
  await sleep(timings.settle_ms);
  option.scrollIntoView?.({ block: 'nearest' });
  press(option);
  await sleep(100);
  if (
    option.isConnected &&
    hasBox(option) &&
    el.getAttribute('aria-expanded') === 'true' &&
    findVisibleOption(el, before, wanted) === option &&
    option.getAttribute('aria-selected') !== 'true'
  ) {
    option.focus?.();
    pressKey(option, 'Enter');
  }
  await sleep(20);
  await close(el);
  return true;
}

/**
 * For a combobox that takes any text, such as a tags input: Enter commits the typed text, which then shows as a chip
 * (an element with just that text) next to the input.
 */
async function takesFreeEntry(input: HTMLInputElement, wanted: string): Promise<boolean> {
  if (norm(input.value).toLowerCase() !== norm(wanted).toLowerCase()) return false;
  const box = input.parentElement?.parentElement?.parentElement ?? input.parentElement;
  const chips = () =>
    Array.from(box?.querySelectorAll<HTMLElement>('*') ?? []).filter(
      (n) =>
        n !== input &&
        n.children.length === 0 &&
        !n.closest('[role="listbox"],[role="option"]') &&
        norm(n.textContent ?? '').toLowerCase() === norm(wanted).toLowerCase()
    ).length;
  const had = chips();
  input.focus();
  pressKey(input, 'Enter');
  await sleep(60);
  return chips() > had && input.value === '';
}

/** Closes the pop-up of a combobox: Escape, then a click on its backdrop. A pop-up left open blocks the page. */
async function close(el: HTMLElement): Promise<void> {
  const doc = el.ownerDocument;
  if (el.getAttribute('aria-expanded') === 'true') {
    pressKey(doc.activeElement ?? el, 'Escape');
    await sleep(30);
  }
  if (el.getAttribute('aria-expanded') === 'true') {
    pressKey(el, 'Escape');
    await sleep(30);
  }
  if (el.getAttribute('aria-expanded') === 'true') {
    const backdrop = Array.from(doc.querySelectorAll<HTMLElement>('[class*="backdrop"]')).filter(hasBox).pop();
    press(backdrop ?? doc.body);
    await sleep(30);
  }
  el.blur();
}

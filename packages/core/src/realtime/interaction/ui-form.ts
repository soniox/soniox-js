import type { ConversationAppStateContent } from '../../types/interaction-helpers.js';

import { closestOptions, editDistance, matchCase, onlyWordMatch, spell } from './closest.js';
import { InteractionToolError } from './tools.js';

/**
 * The kinds of field that a form schema knows. `omnio_look` shows each kind with its format, and the fill checks
 * and normalizes the value before the app sees it.
 *
 * - `text`, `longtext`: any text.
 * - `email`, `phone`: text, checked and cleaned (spaces dropped from an email, a phone keeps `+` and digits).
 * - `date`: `YYYY-MM-DD`. `time`: `HH:MM`, 24-hour.
 * - `number`: a number; `min` and `max` bound it.
 * - `select`: one of `options`. `multi`: a list of `options`.
 * - `boolean`: true or false, such as a checkbox. `yes_no`: the same, for a question the user answers yes or no.
 */
export type OmnioFieldType =
  'text' | 'longtext' | 'email' | 'phone' | 'date' | 'time' | 'number' | 'select' | 'multi' | 'boolean' | 'yes_no';

/** The values of a form: the value of each field by its name, and a list of items for each repeating group. */
export type OmnioFormValues = Record<string, unknown>;

/** An option of a `select` or `multi` field: its value, or the value and the label that the user sees. */
export type OmnioFieldOption = string | { value: string; label?: string | undefined };

/** One field of a form schema. See {@link defineForm}. */
export type OmnioFieldDef = {
  /** The name of the field, as the user sees it, such as "Date of the accident". */
  label: string;
  /** @defaultValue `'text'` */
  type?: OmnioFieldType | undefined;
  /** A hint for Omnio, such as "As on the policy card". */
  description?: string | undefined;
  /** Whether the form needs the field before it is done. A function decides from the values. */
  required?: boolean | ((values: OmnioFormValues) => boolean) | undefined;
  /** The options of a `select` or `multi` field. */
  options?: readonly OmnioFieldOption[] | undefined;
  /** A hint on the format, for Omnio, such as "AB-123456". The `validate` function of the form checks it. */
  format?: string | undefined;
  /** The bounds of a `number` field. */
  min?: number | undefined;
  max?: number | undefined;
  /**
   * Whether the field applies to the values now, such as "only when someone was hurt". A field that does not apply is
   * not needed, not counted, and Omnio cannot fill it.
   */
  when?: ((values: OmnioFormValues) => boolean) | undefined;
  /**
   * The name of a `boolean` or `yes_no` field that opens this one: the field applies only while that one is true.
   * Omnio may fill both in one call.
   */
  enabled_by?: string | undefined;
  /** Omnio may not change the field, such as a value from the user's account. A string tells Omnio why. */
  locked?: boolean | string | ((values: OmnioFormValues) => boolean | string) | undefined;
  /**
   * The field holds a secret, such as a password, a PIN or a card number: the user types it. Omnio sees only whether
   * it is filled, never the value (not in the app state, a look or a fill result), and cannot fill it.
   */
  secret?: boolean | undefined;
  /** The group of the field, such as a step or a section: an id from `groups`. */
  group?: string | undefined;
};

/** A repeating group of fields, such as the travelers of a booking. See {@link defineForm}. */
export type OmnioRepeatDef = {
  /** The name of one item, as the user says it, such as "Traveler". */
  label: string;
  /**
   * The most items. A function decides from the values, such as the number of travelers that the search set.
   *
   * @defaultValue 20
   */
  max?: number | ((values: OmnioFormValues) => number) | undefined;
  /** The fields of each item. */
  fields: Record<string, OmnioFieldDef>;
  /**
   * The fields that say who or what an item is, such as `['first_name', 'last_name']`. Omnio cannot write other values
   * over an item that already holds someone else, which stops "Anna" from landing on Ben's item.
   */
  same_person?: readonly string[] | undefined;
  /** The group of the repeating group, as for a field. */
  group?: string | undefined;
};

/** A group of fields, such as a step of a wizard or a section. The order of `groups` is the order on screen. */
export type OmnioGroupDef = { label: string; description?: string | undefined };

/**
 * The checks of a field: return the value to save, such as the value cleaned up, or throw an `Error` whose message
 * tells Omnio what is wrong, such as "A policy number looks like AB-123456".
 */
export type OmnioFieldCheck = (value: unknown, values: OmnioFormValues) => unknown;

/** The schema of a form. See {@link defineForm}. */
export type OmnioFormSchema = {
  /** The name of the form: the target of `omnio_look` and `omnio_fill`, and the app state `form.<name>`. */
  name: string;
  /** What the form is, for Omnio, such as "Car accident claim". */
  label?: string | undefined;
  description?: string | undefined;
  /** The fields, in the order on screen. */
  fields: Record<string, OmnioFieldDef>;
  /** The repeating groups, such as `travelers`. Their values are lists of items. */
  repeat?: Record<string, OmnioRepeatDef> | undefined;
  /** The groups of the fields, such as steps or sections, in the order on screen. */
  groups?: Record<string, OmnioGroupDef> | undefined;
  /**
   * The business checks of the fields, by field name: `{ policy_number: (v) => ... }`. For a field of a repeating
   * group, use `<group>.<field>`, such as `travelers.birth_date`.
   */
  validate?: Record<string, OmnioFieldCheck> | undefined;
  /**
   * Whether Omnio may fill the form now. Return `true`, or a reason that tells Omnio what must happen first, such as
   * "Confirm the identity first".
   */
  can_fill?: ((values: OmnioFormValues) => true | string) | undefined;
};

/** Who changed a form: Omnio with `omnio_fill`, or the user, such as by typing. */
export type OmnioChangeSource = 'omnio' | 'user';

/**
 * How a form reads and writes the app's own state, so that the store of the app stays the truth: a Redux or Zustand
 * store, React Hook Form, a database row or a plain object. See {@link OmnioForm}.
 */
export type OmnioFormBinding = {
  /** The values now. */
  get(): OmnioFormValues;
  /**
   * Writes a change, such as `{ city: 'Ljubljana' }` or `{ travelers: [...] }`: only the names that changed, with the
   * whole list for a repeating group. `by` tells who made it.
   */
  set(patch: OmnioFormValues, info: { by: OmnioChangeSource }): void | Promise<void>;
  /**
   * Calls the listener after each change of the values. Without it, the app calls `refresh()` after a change of its
   * own.
   */
  subscribe?: ((listener: () => void) => () => void) | undefined;
  /** The validation messages that the app shows now, by field name, such as `formState.errors` flattened. */
  errors?: (() => Record<string, string | null | undefined>) | undefined;
  /** The group that the user sees now, such as the step of a wizard: an id from `groups`. */
  open?: (() => string | null | undefined) | undefined;
  /** Whether the form was sent, such as after a submit. */
  done?: (() => boolean) | undefined;
  /**
   * Whether the form is in use now, such as only once the flights are picked. While it returns false, the form writes
   * no app state, so Omnio does not see a form that is not there yet. `can_fill` of the schema still decides fills.
   */
  active?: (() => boolean) | undefined;
  /**
   * The fields that the user typed, when the app tracks it itself, such as `['email', 'travelers.2.last_name']`.
   * Without it, the form counts every change that did not come from a fill of Omnio as typed by the user.
   */
  typed_by_user?: (() => readonly string[]) | undefined;
};

/** What `omnio_fill` answers: what the form saved, what it did not save and why, and what to ask next. */
export type OmnioFillResult = {
  /** The values that the form saved, by field name, after the checks cleaned them up. */
  saved: Record<string, unknown>;
  /** The values that the form did not save, with the reason for each. */
  rejected?: Record<string, string>;
  /** What Omnio should know, such as "The date was read as 2026-03-04". */
  notes?: string[];
  /** The next fields that the form needs, in the order on screen, each as its `omnio_look` line. */
  next?: Record<string, string>;
  /**
   * Fields saved without Omnio having seen their description or format, each as its `omnio_look` line with the value
   * saved, such as `Nationality · The country's English name · = "Slovenian"`: Omnio fills again if it doesn't fit.
   */
  check?: Record<string, string>;
};

/** What the app state `form.<name>` holds. Omnio reads the form from it. */
export type OmnioFormState = {
  label?: string;
  /** The group that the user sees now. */
  open?: string;
  /** The values of the open group (of the whole form while they are short), by name; a long text is cut. */
  values?: Record<string, unknown>;
  /** How many of the fields that apply hold a value, as "12/35". */
  filled?: string;
  /** The names of the required fields still empty, in the order on screen, at most 12. */
  needed?: string[];
  /** The validation messages, by field name. */
  problems?: Record<string, string>;
  /** The fields that the user typed: Omnio keeps their values unless the user asks to change them. */
  typed_by_user?: string[];
  /** The form was sent. */
  done?: true;
};

/** A fill or a change of a form, for `onFill`. */
export type OmnioFillEvent = { fields: string[]; by: OmnioChangeSource };

/** @internal What a form needs from the conversation. */
export type OmnioFormHost = {
  setAppState(name: string, content: ConversationAppStateContent): void;
};

const NAME_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_VALUE_CHARS = 80;
/** The fields of one page of `omnio_look`. */
const PAGE_FIELDS = 40;
const MAX_NEEDED = 12;
const MAX_UNDO = 20;
const DEFAULT_REPEAT_MAX = 20;

/**
 * Checks a form schema, and returns it typed. The schema is plain data with a few functions: it holds no state, so an
 * app can define it once, next to its component or store, and share it with tests.
 *
 * @example
 * ```typescript
 * const claim = defineForm({
 *   name: 'claim',
 *   label: 'Car accident claim',
 *   groups: { you: { label: 'About you' }, accident: { label: 'The accident' } },
 *   fields: {
 *     full_name: { label: 'Full name', required: true, group: 'you' },
 *     policy_number: { label: 'Policy number', format: 'AB-123456', required: true, group: 'you' },
 *     date: { label: 'Date of the accident', type: 'date', required: true, group: 'accident' },
 *     injured: { label: 'Was anyone hurt?', type: 'yes_no', group: 'accident' },
 *     injuries: { label: 'Injuries', type: 'longtext', enabled_by: 'injured', group: 'accident' },
 *   },
 *   validate: {
 *     policy_number: (v) => {
 *       if (!/^[A-Z]{2}-\d{6}$/.test(String(v))) throw new Error('A policy number looks like AB-123456');
 *       return v;
 *     },
 *   },
 * });
 * ```
 */
export function defineForm<const S extends OmnioFormSchema>(schema: S): S {
  if (!schema || typeof schema !== 'object') throw new TypeError('defineForm needs a schema');
  if (!NAME_PATTERN.test(schema.name ?? '')) {
    throw new TypeError(`Invalid form name "${schema.name}": use 1 to 40 letters, digits, "_" or "-"`);
  }
  const groups = schema.groups ?? {};
  const check = (name: string, def: OmnioFieldDef, where: string) => {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) {
      throw new TypeError(`Invalid field name "${name}" in ${where}: use letters, digits and "_"`);
    }
    if (!def || typeof def.label !== 'string' || !def.label) throw new TypeError(`The field "${name}" needs a label`);
    const type = def.type ?? 'text';
    if ((type === 'select' || type === 'multi') && !(def.options && def.options.length > 0)) {
      throw new TypeError(`The ${type} field "${name}" needs options`);
    }
    if (def.group !== undefined && !(def.group in groups)) {
      throw new TypeError(`The field "${name}" names the group "${def.group}", which is not in \`groups\``);
    }
  };
  for (const [name, def] of Object.entries(schema.fields ?? {})) {
    check(name, def, `the form "${schema.name}"`);
    if (def.enabled_by !== undefined) {
      const gate = schema.fields[def.enabled_by];
      if (!gate || (gate.type !== 'boolean' && gate.type !== 'yes_no')) {
        throw new TypeError(`The field "${name}" is enabled by "${def.enabled_by}", which must be a boolean field`);
      }
      // A chain of gates, such as "injured" → "hospital" → "hospital_name", must end.
      const seen = new Set([name]);
      for (let at: string | undefined = def.enabled_by; at !== undefined; at = schema.fields[at]?.enabled_by) {
        if (seen.has(at)) throw new TypeError(`The fields "${[...seen].join('", "')}" enable each other in a circle`);
        seen.add(at);
      }
    }
  }
  for (const [name, group] of Object.entries(schema.repeat ?? {})) {
    if (name in (schema.fields ?? {})) throw new TypeError(`"${name}" is both a field and a repeating group`);
    if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) throw new TypeError(`Invalid repeating group name "${name}"`);
    if (!group || typeof group.label !== 'string') throw new TypeError(`The repeating group "${name}" needs a label`);
    for (const [field, def] of Object.entries(group.fields ?? {})) check(field, def, `"${name}"`);
    for (const key of group.same_person ?? []) {
      if (!(key in group.fields)) throw new TypeError(`same_person names "${key}", which is not a field of "${name}"`);
    }
  }
  return schema;
}

function optionValue(option: OmnioFieldOption): string {
  return typeof option === 'string' ? option : option.value;
}

function optionLabel(option: OmnioFieldOption): string {
  return typeof option === 'string' ? option : (option.label ?? option.value);
}

function isEmpty(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === 'string' && !value.trim())
  );
}

/** Two values that differ at most by a spelling fix: a few letters, case or spaces. */
function looksAlike(a: unknown, b: unknown): boolean {
  if (same(a, b)) return true;
  const x = text(a).toLowerCase().replace(/\s+/g, '');
  const y = text(b).toLowerCase().replace(/\s+/g, '');
  if (!x || !y) return false;
  return editDistance(x, y) <= Math.max(1, Math.floor(Math.min(x.length, y.length) / 3));
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

const YES = new Set(['true', 'yes', 'y', 'da', '1', 'on']);
const NO = new Set(['false', 'no', 'n', 'ne', '0', 'off']);

/** Checks and normalizes a value for its field. Throws a message for Omnio. */
function coerce(def: OmnioFieldDef, raw: unknown, notes: string[], key: string): unknown {
  if (raw === null || raw === '' || raw === undefined) return null;
  const type = def.type ?? 'text';
  switch (type) {
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(text(raw).replace(/[\s,]/g, ''));
      if (!Number.isFinite(n)) throw new Error('needs a number');
      if (def.min !== undefined && n < def.min) throw new Error(`must be at least ${def.min}`);
      if (def.max !== undefined && n > def.max) throw new Error(`must be at most ${def.max}`);
      return n;
    }
    case 'boolean':
    case 'yes_no': {
      if (typeof raw === 'boolean') return raw;
      const s = text(raw).trim().toLowerCase();
      if (YES.has(s)) return true;
      if (NO.has(s)) return false;
      throw new Error('needs true or false');
    }
    case 'select':
      return matchOption(def, raw);
    case 'multi': {
      const list = Array.isArray(raw) ? raw : text(raw).split(/\s*,\s*/);
      return Array.from(new Set(list.map((v) => matchOption(def, v))));
    }
    case 'date': {
      const s = text(raw).trim();
      const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
      if (!m) throw new Error('needs a date as YYYY-MM-DD');
      const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const date = new Date(Date.UTC(y, mo - 1, d));
      if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) {
        throw new Error(`${s} is not a date`);
      }
      return `${y}-${pad(mo)}-${pad(d)}`;
    }
    case 'time': {
      const s = text(raw).trim();
      const m = /^(\d{1,2})[:.](\d{2})/.exec(s);
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error('needs a time as HH:MM');
      return `${pad(Number(m[1]))}:${m[2]}`;
    }
    case 'email': {
      const s = text(raw).replace(/\s+/g, '').toLowerCase();
      if (!/^[^@]+@[^@]+\.[^@]+$/.test(s)) throw new Error(`"${text(raw)}" is not an email address`);
      if (s !== text(raw)) notes.push(`${key} was saved as ${s}`);
      return s;
    }
    case 'phone': {
      const s = text(raw).trim();
      const cleaned = (s.startsWith('+') ? '+' : '') + s.replace(/\D/g, '');
      if (cleaned.replace('+', '').length < 5) throw new Error('needs a phone number');
      return cleaned;
    }
    default: {
      if (typeof raw === 'object') throw new Error('needs text');
      return text(raw).trim();
    }
  }
}

function matchOption(def: OmnioFieldDef, raw: unknown): string {
  const options = def.options ?? [];
  if (typeof raw === 'boolean') {
    // true/false for a yes/no choice: the option that means yes, or no.
    const words = raw ? YES : NO;
    const hit = options.filter(
      (o) => words.has(optionValue(o).toLowerCase()) || words.has(optionLabel(o).toLowerCase())
    );
    if (hit.length === 1) return optionValue(hit[0] as OmnioFieldOption);
  }
  const wanted = text(raw).trim().toLowerCase();
  const found =
    options.find((o) => optionValue(o) === text(raw)) ??
    options.find((o) => optionValue(o).toLowerCase() === wanted || optionLabel(o).toLowerCase() === wanted) ??
    onlyWordMatch(options, wanted, (o) => `${optionLabel(o)} ${optionValue(o)}`);
  if (!found) {
    const values = options.map(optionValue);
    if (values.length <= 20) throw new Error(`"${text(raw)}" is not an option; options: ${values.join(', ')}`);
    throw new Error(
      `"${text(raw)}" is not an option; closest of ${values.length}: ${closestOptions(values, text(raw)).join(', ')}`
    );
  }
  return optionValue(found);
}

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? '';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cut(value: unknown): unknown {
  if (typeof value === 'string' && value.length > MAX_VALUE_CHARS) return `${value.slice(0, MAX_VALUE_CHARS - 1)}…`;
  return value;
}

function bytes(value: unknown): number {
  const json = JSON.stringify(value) ?? '';
  let n = 0;
  for (let i = 0; i < json.length; i++) {
    const c = json.charCodeAt(i);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c >= 0xd800 && c < 0xdc00 ? (i++, 4) : 3;
  }
  return n;
}

type Item = Record<string, unknown>;

/** The most bytes of values that a status-only form state carries (those of the open group). */
const STATUS_VALUES_BYTES = 1500;

/** A small store for a form that the SDK holds itself. */
class OwnStore {
  values: OmnioFormValues;
  private readonly listeners = new Set<() => void>();
  constructor(initial: OmnioFormValues) {
    this.values = { ...initial };
  }
  binding(): OmnioFormBinding {
    return {
      get: () => this.values,
      set: (patch) => {
        this.values = { ...this.values, ...patch };
        for (const listener of Array.from(this.listeners)) listener();
      },
      subscribe: (listener) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
      },
    };
  }
}

/** The options of a form: the binding to the app's state, or the values to start from when the SDK holds them. */
export type OmnioFormOptions = {
  /** The app's state. Without it, the form holds its values itself, starting from `initial`. */
  bind?: OmnioFormBinding | undefined;
  initial?: OmnioFormValues | undefined;
};

/** What `omnio_look` shows of a form: its status, its groups, and its fields, each as one line. */
export type OmnioFormLook = {
  form: string;
  label?: string;
  open?: string;
  filled: string;
  /** The groups, such as steps: each with its label and how many required fields it still needs. */
  groups?: Record<string, string>;
  /** The fields shown, each as one line: label, type or options, required, value, problem. */
  fields: Record<string, string>;
  /** More fields than shown: look at a group, or the next page. */
  more?: string;
  can_fill?: string;
};

/**
 * A form that Omnio fills: the schema, the app's state that holds the values, and the rules of a fill.
 *
 * Omnio sees its status in the app state `form.<name>` (what is open, how much is filled, what is still needed in the
 * order on screen, the values of the open group, the validation messages and the fields that the user typed), looks
 * at its fields with `omnio_look`, and fills it with `omnio_fill`.
 * The values stay in the app's own store, which the form reads and writes through its binding, so the form works the
 * same for a React form, a store, a mobile app or a kiosk.
 *
 * The rules of a fill:
 * - A field must exist and apply now (`when`, `enabled_by`), must not be locked, and its value must pass the checks of
 *   its type and of `validate`. The result says why each rejected value was rejected.
 * - A value that the user typed stays, unless Omnio names it in `replace_user_values`.
 * - An item of a repeating group that holds someone else (`same_person`) is not overwritten.
 * - `can_fill` can hold all fills until something happens first.
 *
 * Create one with `BrowserConversation.form()`, or `useOmnioForm` in React.
 */
export class OmnioForm {
  readonly name: string;
  private currentSchema: OmnioFormSchema;
  private readonly binding: OmnioFormBinding;
  private readonly own: OwnStore | null;
  private readonly host: OmnioFormHost;
  private order: string[];
  private readonly typed = new Set<string>();
  private readonly kept = new Set<string>();
  /** Fields (`name`, or `group.field` of a repeat group) whose look line Omnio has been given. */
  private readonly hintsShown = new Set<string>();
  /** Omnio's fills, newest last: the values from before each, and which of the fields the user had typed. */
  private readonly undoStack: { values: OmnioFormValues; typed: string[] }[] = [];
  private readonly fillListeners = new Set<(event: OmnioFillEvent) => void>();
  private readonly listeners = new Set<() => void>();
  private snapshot: OmnioFormValues;
  private writing = 0;
  private lastFillAt = 0;
  private stateNames = new Set<string>();
  private lastState = new Map<string, string>();
  private unsubscribe: (() => void) | null = null;
  private active = true;
  private readonly now: () => number;

  /** @internal Use `BrowserConversation.form()` or `useOmnioForm`. */
  constructor(schema: OmnioFormSchema, options: OmnioFormOptions, host: OmnioFormHost, now?: () => number) {
    this.currentSchema = defineForm(schema);
    this.name = schema.name;
    this.host = host;
    this.now = now ?? (() => Date.now());
    this.own = options.bind ? null : new OwnStore(options.initial ?? {});
    this.binding = options.bind ?? (this.own as OwnStore).binding();
    this.order = this.screenOrder();
    this.snapshot = { ...this.binding.get() };
    if (this.binding.subscribe) this.unsubscribe = this.binding.subscribe(() => this.changed());
    this.publish();
  }

  /** The schema now. See {@link OmnioForm.setSchema}. */
  get schema(): OmnioFormSchema {
    return this.currentSchema;
  }

  /**
   * Changes the schema, such as for fields, options or steps that the app adds or takes away while the user fills the
   * form. The name stays the same, and so do the values and what the user typed. Omnio sees the new fields at its next
   * look; the app state follows at once.
   *
   * @throws {TypeError} For a schema that `defineForm` refuses, or one of another name.
   */
  setSchema(schema: OmnioFormSchema): void {
    if (schema === this.currentSchema) return;
    if (schema?.name !== this.name) {
      throw new TypeError(`The form "${this.name}" cannot take the schema of "${String(schema?.name)}"`);
    }
    this.currentSchema = defineForm(schema);
    this.order = this.screenOrder();
    this.publish();
  }

  /** The values now. */
  get values(): OmnioFormValues {
    return this.binding.get();
  }

  /** The app state that the form wrote last. */
  get state(): OmnioFormState | null {
    const json = this.lastState.get(`form.${this.name}`);
    return json ? (JSON.parse(json) as OmnioFormState) : null;
  }

  /**
   * Writes a change of the user, such as from an input of a form that the SDK holds. The fields count as typed by the
   * user, so Omnio keeps them. With a binding, the app writes its own store instead, and the form notices.
   */
  set(patch: OmnioFormValues): void {
    void this.write(patch, 'user');
  }

  /** The required fields that apply and are still empty, in the order on screen, optionally only those of a group. */
  missing(group?: string, optional = false): string[] {
    const values = this.values;
    const out: string[] = [];
    for (const key of this.orderNow) {
      const [name, index, field] = key.split('.');
      if (index === undefined) {
        const def = this.schema.fields[name as string] as OmnioFieldDef;
        if (group !== undefined && def.group !== group) continue;
        if (!this.applies(def, values) || optional === this.isRequired(def, values)) continue;
        if (isEmpty(values[name as string])) out.push(name as string);
      } else {
        const rep = this.schema.repeat?.[name as string] as OmnioRepeatDef;
        if (group !== undefined && rep.group !== group) continue;
        const items = (values[name as string] as Item[] | undefined) ?? [];
        const item = items[Number(index)] ?? {};
        const def = rep.fields[field as string] as OmnioFieldDef;
        if (!this.applies(def, { ...values, ...item }) || optional === this.isRequired(def, { ...values, ...item })) {
          continue;
        }
        if (isEmpty(item[field as string])) out.push(`${name}.${Number(index) + 1}.${field}`);
      }
    }
    return out;
  }

  /**
   * What `omnio_look` shows of the form: its status, its groups with what each still needs, and its fields as one line
   * each. Without a group, a small form shows every field; a big one shows the open group, or the first that needs
   * something. A long list is paged, 40 fields a page.
   */
  look(group?: string, page = 1): OmnioFormLook {
    const values = this.values;
    const out: OmnioFormLook = { form: this.name, fields: {}, filled: this.filledCount(values) };
    if (this.schema.label) out.label = this.schema.label;
    const openId = this.binding.open?.() ?? undefined;
    if (openId) out.open = openId;
    const gate = this.schema.can_fill?.(values);
    if (gate !== undefined && gate !== true) out.can_fill = gate;
    const groups = Object.entries(this.schema.groups ?? {});
    const keys = this.orderNow.filter((key) => this.appliesKey(key, values));
    const inGroup = (key: string, id: string) => this.groupOf(key) === id || key.split('.')[0] === id;
    const applies = (id: string) =>
      keys.some((key) => inGroup(key, id)) || Object.values(this.schema.repeat ?? {}).some((r) => r.group === id);
    if (groups.length > 0) {
      out.groups = {};
      for (const [id, g] of groups) {
        const needed = this.missing(id).length;
        out.groups[id] = !applies(id)
          ? `${g.label}: does not apply now`
          : needed > 0
            ? `${g.label}: ${needed} still needed`
            : g.label;
      }
    }
    let shown = keys;
    if (group) {
      if (!this.schema.groups?.[group] && !this.schema.repeat?.[group]) {
        throw new InteractionToolError(
          `"${group}" is not a group of "${this.name}". Groups: ${[...groups.map(([id]) => id), ...Object.keys(this.schema.repeat ?? {})].join(', ')}.`
        );
      }
      shown = keys.filter((key) => inGroup(key, group));
      if (shown.length === 0 && this.schema.groups?.[group] && !applies(group)) {
        out.more = `Nothing of "${this.schema.groups[group]?.label ?? group}" applies now: it depends on other answers.`;
      }
    } else if (keys.length > PAGE_FIELDS && groups.length > 0) {
      const pick =
        (openId && this.schema.groups?.[openId] ? openId : undefined) ??
        groups.find(([id]) => this.missing(id).length > 0)?.[0] ??
        groups[0]?.[0];
      shown = keys.filter((key) => this.groupOf(key) === pick);
      out.more = `Showing the group "${pick}". Look at "${this.name}.<group>" for another.`;
    }
    const start = (Math.max(1, page) - 1) * PAGE_FIELDS;
    const pageKeys = shown.slice(start, start + PAGE_FIELDS);
    for (const key of pageKeys) out.fields[this.publicKey(key)] = this.describe(key, values);
    if (start + PAGE_FIELDS < shown.length) {
      out.more = `${shown.length - start - PAGE_FIELDS} more fields: look again with page ${page + 1}.`;
    }
    return out;
  }

  /**
   * One field of the form as one line, with its value, for `omnio_look` and `omnio_show` at a field: such as
   * `Make · required · = "Honda"`. Null when the form has no such field now.
   */
  lookField(key: string): string | null {
    const internal = this.internalKey(key);
    if (!this.orderNow.includes(internal)) return null;
    return this.describe(internal, this.values);
  }

  /**
   * The fields of a fill whose description or format Omnio has not seen in a look, a fill result or `next`, each as
   * its look line: a fill without a look first can miss "the country's English name" and save "Slovenian".
   */
  private unseenHints(fields: Record<string, unknown>, rejected: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    const values = this.values;
    const hinted = (def: OmnioFieldDef | undefined) => Boolean(def && (def.description || def.format));
    for (const [name, raw] of Object.entries(fields)) {
      const group = this.schema.repeat?.[name];
      if (!group) {
        if (hinted(this.schema.fields[name]) && !this.hintsShown.has(name) && !(name in rejected)) {
          out[name] = this.describe(name, values);
        }
        continue;
      }
      if (!Array.isArray(raw)) continue;
      for (const entry of raw as Item[]) {
        const index = Number(entry?.index);
        if (!Number.isInteger(index) || index < 1) continue;
        for (const field of Object.keys(entry)) {
          const pub = `${name}.${index}.${field}`;
          if (field === 'index' || pub in rejected || !hinted(group.fields[field])) continue;
          if (this.hintsShown.has(`${name}.${field}`)) continue;
          out[pub] = this.describe(`${name}.${index - 1}.${field}`, values);
        }
      }
    }
    return out;
  }

  /** The next fields that the form needs, each as one line, for the result of a fill. */
  nextFields(count = 4): Record<string, string> {
    const values = this.values;
    const out: Record<string, string> = {};
    const keys = [...this.missing(), ...this.missing(undefined, true)];
    for (const key of keys.slice(0, count)) out[key] = this.describe(this.internalKey(key), values);
    return out;
  }

  /**
   * Calls the listener after each fill of Omnio and each change of the user, with the names of the fields, such as to
   * flash the fields that Omnio filled.
   */
  onFill(listener: (event: OmnioFillEvent) => void): () => void {
    this.fillListeners.add(listener);
    return () => this.fillListeners.delete(listener);
  }

  /** Calls the listener after each change of the values or the state, for UI bindings. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Waits until the user has had `ms` milliseconds to see Omnio's last fill, such as before a submit that Omnio asks
   * for right after a fill.
   */
  async seenFor(ms: number): Promise<void> {
    const wait = this.lastFillAt + ms - this.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }

  /** Reads the values and the messages of the app again, and updates the app state. Call it after a change that the binding does not report. */
  refresh(): void {
    this.changed();
  }

  /**
   * Runs a fill of Omnio, for `omnio_fill`. Returns the result for Omnio.
   *
   * @internal The conversation answers the tool with it; tests and other platforms may call it too.
   */
  async fill(args: unknown): Promise<OmnioFillResult> {
    const input = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
    const values = this.values;
    const gate = this.schema.can_fill?.(values);
    if (gate !== undefined && gate !== true) throw new InteractionToolError(gate);
    const fields: Record<string, unknown> =
      input.values && typeof input.values === 'object' && !Array.isArray(input.values)
        ? { ...(input.values as Record<string, unknown>) }
        : { ...input };
    delete fields.replace_user_values;
    // "travelers.2.last_name", as omnio_look names the fields of a repeat group, joins that group's items.
    for (const key of Object.keys(fields)) {
      const [group, index, field, ...more] = key.split('.');
      if (
        !group ||
        !this.schema.repeat?.[group] ||
        field === undefined ||
        more.length > 0 ||
        !/^\d+$/.test(index ?? '')
      ) {
        continue;
      }
      const items = Array.isArray(fields[group]) ? [...(fields[group] as Item[])] : [];
      const item = items.find((i) => Number(i.index) === Number(index));
      if (item) item[field] = fields[key];
      else items.push({ index: Number(index), [field]: fields[key] });
      fields[group] = items;
      delete fields[key];
    }
    const replace = new Set(
      Array.isArray(input.replace_user_values) ? input.replace_user_values.map((v) => String(v)) : []
    );
    const notes: string[] = [];
    const rejected: Record<string, string> = {};
    const saved: Record<string, unknown> = {};
    const patch: OmnioFormValues = {};
    // The gates first, the outer ones before the inner ones, so that "injured: true, hospital: true, hospital_name:
    // ..." in one call opens each field before it is checked.
    const merged: OmnioFormValues = { ...values };
    const names = Object.keys(fields).sort((a, b) => this.gateDepth(b) - this.gateDepth(a));
    for (const name of names) {
      const raw = fields[name];
      if (this.schema.repeat?.[name]) {
        this.fillRepeat(name, raw, merged, patch, saved, rejected, notes, replace);
        continue;
      }
      const def = this.schema.fields[name];
      if (!def) {
        rejected[name] = 'no such field';
        continue;
      }
      try {
        if (def.secret) throw new Error(secretRefusal(def.label ?? name));
        let value = coerce(def, raw, notes, name);
        const reason = this.blocked(def, merged, name);
        if (reason) throw new Error(reason);
        if (this.isTyped(name) && !isEmpty(merged[name]) && !replace.has(name) && !same(merged[name], value)) {
          throw new Error(
            `the user typed ${JSON.stringify(cut(merged[name]))}; keep it, or pass replace_user_values if the user asked to change it`
          );
        }
        const check = this.schema.validate?.[name];
        if (check && value !== null) value = check(value, { ...merged, [name]: value });
        merged[name] = value;
        patch[name] = value;
        saved[name] = value;
      } catch (error) {
        rejected[name] = messageOf(error);
      }
    }
    if (Object.keys(patch).length > 0) {
      const typed = Object.keys(saved).filter((key) => this.isTyped(key));
      this.pushUndo(values, Object.keys(patch), typed);
      for (const key of Object.keys(saved)) {
        this.typed.delete(key);
        this.kept.delete(key);
      }
      await this.write(patch, 'omnio');
    }
    const result: OmnioFillResult = { saved };
    if (Object.keys(rejected).length > 0) result.rejected = rejected;
    if (notes.length > 0) result.notes = notes;
    const check = this.unseenHints(fields, rejected);
    if (Object.keys(check).length > 0) result.check = check;
    const next = this.nextFields(4);
    if (Object.keys(next).length > 0) result.next = next;
    return result;
  }

  /** A fix of letters, for `omnio_fill` with `fix`. @internal */
  async fixLetters(args: unknown): Promise<{ field: string; value: string; spelled: string }> {
    const input = (args ?? {}) as { field?: unknown; find?: unknown; replace_with?: unknown };
    const field = typeof input.field === 'string' ? input.field : '';
    const find = typeof input.find === 'string' ? input.find : '';
    const replaceWith = typeof input.replace_with === 'string' ? input.replace_with : '';
    if (!field || !find) throw new InteractionToolError('`field` and `find` are required.');
    const target = this.defAt(field);
    if (target?.secret) throw new InteractionToolError(secretRefusal(target.label ?? field));
    const current = this.read(field);
    if (typeof current !== 'string' || !current) throw new InteractionToolError(`"${field}" holds no text.`);
    let at = current.indexOf(find);
    if (at < 0) at = current.toLowerCase().indexOf(find.toLowerCase());
    if (at < 0) {
      throw new InteractionToolError(`"${find}" is not in "${field}", which is "${current}" (${spell(current)}).`);
    }
    const found = current.slice(at, at + find.length);
    const value = current.slice(0, at) + matchCase(found, replaceWith) + current.slice(at + find.length);
    const [name, index, sub] = field.split('.');
    const fill =
      index === undefined
        ? { [name as string]: value, replace_user_values: [field] }
        : // A letter fix keeps the same person on the item, so the item's guard doesn't apply.
          {
            [name as string]: [{ index: Number(index), [sub as string]: value }],
            replace_user_values: [field, `${name}.${index}`],
          };
    const typed = this.isTyped(field);
    const result = await this.fill(fill);
    if (result.rejected) {
      throw new InteractionToolError(`Not saved: ${Object.values(result.rejected).join('; ')}`);
    }
    // A fix of the letters keeps what the user typed theirs.
    if (typed) this.keepTyped(field);
    const now = text(this.read(field) ?? value);
    return { field, value: now, spelled: spell(now) };
  }

  /** An undo, for `omnio_fill` with `undo`: puts back the values from before Omnio's last fill. @internal */
  async undo(): Promise<{ restored: string[] }> {
    const entry = this.undoStack.pop();
    if (!entry) throw new InteractionToolError('Nothing to undo.');
    await this.write(entry.values, 'omnio');
    // What the user had typed is theirs again.
    for (const key of entry.typed) if (!isEmpty(this.read(key))) this.keepTyped(key);
    this.publish();
    return { restored: Object.keys(entry.values) };
  }

  /** Stops the form: clears its app state and stops listening to the binding. */
  stop(): void {
    if (!this.active) return;
    this.active = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const name of this.stateNames) this.host.setAppState(name, null);
    this.stateNames.clear();
    this.lastState.clear();
    this.listeners.clear();
    this.fillListeners.clear();
  }

  // ── Internals ────────────────────────────────────────────────────────────

  private fillRepeat(
    name: string,
    raw: unknown,
    merged: OmnioFormValues,
    patch: OmnioFormValues,
    saved: Record<string, unknown>,
    rejected: Record<string, string>,
    notes: string[],
    replace: Set<string>
  ): void {
    const group = this.schema.repeat?.[name] as OmnioRepeatDef;
    const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : null;
    if (!list) {
      rejected[name] = 'needs a list of items with an index';
      return;
    }
    const max = (typeof group.max === 'function' ? group.max(merged) : group.max) ?? DEFAULT_REPEAT_MAX;
    const items: Item[] = ((merged[name] as Item[] | undefined) ?? []).map((item) => ({ ...item }));
    let changed = false;
    for (const entry of list as Record<string, unknown>[]) {
      const index = Number(entry?.index);
      if (!Number.isInteger(index) || index < 1) {
        rejected[`${name}.?`] = 'each item needs an index from 1';
        continue;
      }
      if (index > max) {
        rejected[`${name}.${index}`] =
          max === 0
            ? `there are no ${group.label} items now`
            : `there are ${max} ${group.label} items: use 1 to ${max}`;
        continue;
      }
      while (items.length < index) items.push({});
      const item = items[index - 1] as Item;
      const next: Item = { ...item };
      const local: Record<string, unknown> = {};
      for (const [field, rawValue] of Object.entries(entry)) {
        if (field === 'index') continue;
        const key = `${name}.${index}.${field}`;
        const def = group.fields[field];
        if (!def) {
          rejected[key] = 'no such field';
          continue;
        }
        try {
          if (def.secret) throw new Error(secretRefusal(def.label ?? field));
          let value = coerce(def, rawValue, notes, key);
          const scope = { ...merged, ...next };
          const reason = this.blocked(def, scope, field);
          if (reason) throw new Error(reason);
          if (this.isTyped(key) && !isEmpty(next[field]) && !replace.has(key) && !same(next[field], value)) {
            throw new Error(`the user typed ${JSON.stringify(cut(next[field]))}; keep it unless the user asked`);
          }
          const check = this.schema.validate?.[`${name}.${field}`];
          if (check && value !== null) value = check(value, { ...scope, [field]: value });
          local[field] = value;
        } catch (error) {
          rejected[key] = messageOf(error);
        }
      }
      // Who the item is: a different person may not land on an item that holds someone.
      const keys = group.same_person ?? [];
      const holds = keys.some((k) => !isEmpty(item[k]));
      // A spelling fix (Novak to Nowak) is the same person; a new name (Ana to Marko) is not.
      const differs = keys.some((k) => k in local && !isEmpty(item[k]) && !looksAlike(item[k], local[k]));
      if (holds && differs && !replace.has(`${name}.${index}`)) {
        const who = keys
          .map((k) => item[k])
          .filter((v) => !isEmpty(v))
          .join(' ');
        rejected[`${name}.${index}`] =
          `${group.label} ${index} is ${who}. Use the index of the right ${group.label}, or a free one; ` +
          `pass replace_user_values ["${name}.${index}"] to replace ${who}.`;
        continue;
      }
      for (const [field, value] of Object.entries(local)) {
        next[field] = value;
        saved[`${name}.${index}.${field}`] = value;
        this.typed.delete(`${name}.${index}.${field}`);
        this.kept.delete(`${name}.${index}.${field}`);
      }
      if (Object.keys(local).length > 0) {
        items[index - 1] = next;
        changed = true;
      }
    }
    if (changed) {
      merged[name] = items;
      patch[name] = items;
    }
  }

  private isTyped(key: string): boolean {
    const own = this.binding.typed_by_user;
    return own ? own().includes(key) || this.kept.has(key) : this.typed.has(key);
  }

  private keepTyped(key: string): void {
    this.typed.add(key);
    if (this.binding.typed_by_user) this.kept.add(key);
  }

  /**
   * How many fields hang on a field through a chain of `enabled_by`: 0 for a field that enables none. A fill sets the
   * deeper gates first.
   */
  private gateDepth(name: string): number {
    let depth = 0;
    for (const [key, def] of Object.entries(this.schema.fields)) {
      if (def.enabled_by === name) depth = Math.max(depth, 1 + this.gateDepth(key));
    }
    return depth;
  }

  /** Whether the gate of a field is open: its `enabled_by` is yes, and applies itself, along the whole chain. */
  private gateOpen(def: OmnioFieldDef, values: OmnioFormValues): boolean {
    for (let gate = def.enabled_by; gate !== undefined; gate = this.schema.fields[gate]?.enabled_by) {
      if (values[gate] !== true) return false;
    }
    return true;
  }

  private blocked(def: OmnioFieldDef, values: OmnioFormValues, name: string): string | null {
    if (!this.gateOpen(def, values)) {
      const closed: string[] = [];
      for (let gate = def.enabled_by; gate !== undefined; gate = this.schema.fields[gate]?.enabled_by) {
        if (values[gate] !== true) closed.unshift(`"${this.schema.fields[gate]?.label ?? gate}"`);
      }
      return `applies only when ${closed.join(' and ')} ${closed.length > 1 ? 'are' : 'is'} yes; set ${closed.length > 1 ? 'them' : 'it'} too if the user said so`;
    }
    if (def.when && !def.when(values)) return 'does not apply to what the user said so far';
    const locked = typeof def.locked === 'function' ? def.locked(values) : def.locked;
    if (locked) return typeof locked === 'string' ? locked : `"${def.label ?? name}" cannot be changed here`;
    return null;
  }

  private applies(def: OmnioFieldDef, values: OmnioFormValues): boolean {
    if (!this.gateOpen(def, values)) return false;
    if (def.when && !def.when(values)) return false;
    return true;
  }

  private isRequired(def: OmnioFieldDef, values: OmnioFormValues): boolean {
    return typeof def.required === 'function' ? def.required(values) : def.required === true;
  }

  /** The keys of the fields in the order on screen: by group, then as listed. Repeating groups by item. */
  private screenOrder(): string[] {
    const groups = Object.keys(this.schema.groups ?? {});
    const rank = (group: string | undefined) => (group === undefined ? groups.length : groups.indexOf(group));
    const entries: { key: string; rank: number; seq: number }[] = [];
    let seq = 0;
    for (const [name, def] of Object.entries(this.schema.fields)) {
      entries.push({ key: name, rank: rank(def.group), seq: seq++ });
    }
    for (const [name, rep] of Object.entries(this.schema.repeat ?? {})) {
      entries.push({ key: `@${name}`, rank: rank(rep.group), seq: seq++ });
    }
    entries.sort((a, b) => a.rank - b.rank || a.seq - b.seq);
    return entries.map((e) => e.key);
  }

  /** The order with the items of the repeating groups that exist now (at least one each). */
  private get orderNow(): string[] {
    const values = this.values;
    const out: string[] = [];
    for (const key of this.order) {
      if (!key.startsWith('@')) {
        out.push(key);
        continue;
      }
      const name = key.slice(1);
      const rep = this.schema.repeat?.[name] as OmnioRepeatDef;
      const count = Math.max(1, ((values[name] as Item[] | undefined) ?? []).length);
      for (let i = 0; i < count; i++) for (const field of Object.keys(rep.fields)) out.push(`${name}.${i}.${field}`);
    }
    return out;
  }

  /** One field as one line: "Date of birth · date · required · = 1985-04-03 · typed by the user". */
  private describe(key: string, values: OmnioFormValues): string {
    const [name, index, field] = key.split('.');
    let def: OmnioFieldDef | undefined;
    let value: unknown;
    let scope: OmnioFormValues = values;
    if (index === undefined) {
      def = this.schema.fields[name as string];
      value = values[name as string];
    } else {
      const rep = this.schema.repeat?.[name as string];
      def = rep?.fields[field as string];
      const item = ((values[name as string] as Item[] | undefined) ?? [])[Number(index)] ?? {};
      value = item[field as string];
      scope = { ...values, ...item };
    }
    if (!def) return key;
    this.hintsShown.add(index === undefined ? (name as string) : `${name}.${field}`);
    const parts: string[] = [def.label];
    const type = def.type ?? 'text';
    if (def.options && def.options.length > 0) {
      const options = def.options.map((o) => (typeof o === 'string' ? o : o.value));
      const list = options.length > 12 ? `${options.slice(0, 12).join('|')}|… (${options.length})` : options.join('|');
      parts.push(type === 'multi' ? `several of ${list}` : list);
    } else if (type === 'yes_no' || type === 'boolean') {
      parts.push('yes|no');
    } else if (type === 'date') {
      parts.push('YYYY-MM-DD');
    } else if (type === 'time') {
      parts.push('HH:MM');
    } else if (type !== 'text') {
      parts.push(type);
    }
    if (def.format) parts.push(def.format);
    if (this.isRequired(def, scope)) parts.push('required');
    const locked = typeof def.locked === 'function' ? def.locked(scope) : def.locked;
    if (locked) parts.push('locked');
    if (def.secret) parts.push(`secret: the user types it · ${isEmpty(value) ? 'empty' : 'filled'}`);
    else if (!isEmpty(value)) parts.push(`= ${JSON.stringify(cut(value))}`);
    const problem = this.binding.errors?.()?.[this.publicKey(key)];
    if (problem) parts.push(`problem: ${String(problem).slice(0, 120)}`);
    if (this.isTyped(this.publicKey(key))) parts.push('typed by the user');
    if (def.description) parts.push(def.description.slice(0, 120));
    return parts.join(' · ');
  }

  /** "travelers.0.first_name" (inside) as "travelers.1.first_name" (what Omnio sees). */
  private publicKey(key: string): string {
    const [name, index, field] = key.split('.');
    return index === undefined ? key : `${name}.${Number(index) + 1}.${field}`;
  }

  private internalKey(key: string): string {
    const [name, index, field] = key.split('.');
    return index === undefined ? key : `${name}.${Number(index) - 1}.${field}`;
  }

  private groupOf(key: string): string | undefined {
    const [name, index] = key.split('.');
    return index === undefined
      ? this.schema.fields[name as string]?.group
      : this.schema.repeat?.[name as string]?.group;
  }

  private appliesKey(key: string, values: OmnioFormValues): boolean {
    const [name, index, field] = key.split('.');
    if (index === undefined) {
      const def = this.schema.fields[name as string];
      return def ? this.applies(def, values) : false;
    }
    const def = this.schema.repeat?.[name as string]?.fields[field as string];
    const item = ((values[name as string] as Item[] | undefined) ?? [])[Number(index)] ?? {};
    return def ? this.applies(def, { ...values, ...item }) : false;
  }

  private filledCount(values: OmnioFormValues): string {
    let total = 0;
    let filled = 0;
    for (const key of this.orderNow) {
      if (!this.appliesKey(key, values)) continue;
      total++;
      const [name, index, field] = key.split('.');
      const value =
        index === undefined
          ? values[name as string]
          : (((values[name as string] as Item[] | undefined) ?? [])[Number(index)] ?? {})[field as string];
      if (!isEmpty(value)) filled++;
    }
    return `${filled}/${total}`;
  }

  /** The definition of a field that Omnio names, such as "email" or "travelers.1.first_name". */
  private defAt(key: string): OmnioFieldDef | undefined {
    const [name, index, field] = key.split('.');
    return index === undefined
      ? this.schema.fields[name as string]
      : this.schema.repeat?.[name as string]?.fields[field as string];
  }

  private read(key: string): unknown {
    const [name, index, field] = key.split('.');
    const value = this.values[name as string];
    if (index === undefined) return value;
    return ((value as Item[] | undefined)?.[Number(index) - 1] ?? {})[field as string];
  }

  private pushUndo(before: OmnioFormValues, names: string[], typed: string[]): void {
    const values: OmnioFormValues = {};
    for (const name of names) values[name] = before[name] ?? null;
    this.undoStack.push({ values, typed });
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
  }

  private async write(patch: OmnioFormValues, by: OmnioChangeSource): Promise<void> {
    if (by === 'user') {
      for (const [name, value] of Object.entries(patch)) this.markTyped(name, this.snapshot[name], value);
    }
    this.writing++;
    try {
      await this.binding.set(patch, { by });
    } finally {
      this.writing--;
    }
    if (by === 'omnio') this.lastFillAt = this.now();
    this.snapshot = { ...this.values };
    this.emitFill({ fields: Object.keys(patch), by });
    this.publish();
  }

  /** A change in the app's store: what changed outside a fill was the user. */
  private changed(): void {
    if (!this.active) return;
    if (this.writing > 0) return;
    const now = this.values;
    const changed: string[] = [];
    for (const name of new Set([...Object.keys(now), ...Object.keys(this.snapshot)])) {
      if (!same(now[name], this.snapshot[name])) {
        changed.push(name);
        this.markTyped(name, this.snapshot[name], now[name]);
      }
    }
    this.snapshot = { ...now };
    if (changed.length > 0) this.emitFill({ fields: changed, by: 'user' });
    this.publish();
  }

  private markTyped(name: string, before: unknown, after: unknown): void {
    const rep = this.schema.repeat?.[name];
    if (!rep) {
      if (name in this.schema.fields) {
        this.kept.delete(name);
        if (isEmpty(after)) this.typed.delete(name);
        else this.typed.add(name);
      }
      return;
    }
    const was = (before as Item[] | undefined) ?? [];
    const is = (after as Item[] | undefined) ?? [];
    for (let i = 0; i < is.length; i++) {
      for (const field of Object.keys(rep.fields)) {
        const a = was[i]?.[field];
        const b = is[i]?.[field];
        if (same(a, b)) continue;
        const key = `${name}.${i + 1}.${field}`;
        this.kept.delete(key);
        if (isEmpty(b)) this.typed.delete(key);
        else this.typed.add(key);
      }
    }
  }

  private emitFill(event: OmnioFillEvent): void {
    for (const listener of Array.from(this.fillListeners)) {
      try {
        listener(event);
      } catch {
        // A listener of the app must not stop the form.
      }
    }
  }

  /** Writes the app state `form.<name>`: status, short values, needed fields and problems. */
  private publish(): void {
    if (!this.active) return;
    const values = this.values;
    const base = `form.${this.name}`;
    if (this.binding.active && !this.binding.active()) {
      for (const name of this.stateNames) this.host.setAppState(name, null);
      this.stateNames.clear();
      this.lastState.clear();
      this.notify();
      return;
    }
    const state: OmnioFormState = {};
    if (this.schema.label) state.label = this.schema.label;
    const open = this.binding.open?.();
    if (open) state.open = this.schema.groups?.[open]?.label ?? open;
    const shown: Record<string, unknown> = {};
    let total = 0;
    let filled = 0;
    for (const key of this.order) {
      if (key.startsWith('@')) {
        const name = key.slice(1);
        const rep = this.schema.repeat?.[name] as OmnioRepeatDef;
        const items = ((values[name] as Item[] | undefined) ?? []).map((item) => {
          const out: Item = {};
          for (const field of Object.keys(rep.fields)) {
            const def = rep.fields[field] as OmnioFieldDef;
            if (!this.applies(def, { ...values, ...item })) continue;
            total++;
            if (!isEmpty(item[field])) {
              filled++;
              if (!def.secret) out[field] = cut(item[field]);
            }
          }
          return out;
        });
        if (items.some((item) => Object.keys(item).length > 0)) shown[name] = items;
        continue;
      }
      const def = this.schema.fields[key] as OmnioFieldDef;
      if (!this.applies(def, values)) continue;
      total++;
      if (!isEmpty(values[key])) {
        filled++;
        if (!def.secret) shown[key] = cut(values[key]);
      }
    }
    if (Object.keys(shown).length > 0) {
      // What Omnio talks about: the values of the open group, or of the whole form while they are short, so that it
      // never has to guess one (such as the car on file) or look for it first.
      const inOpen = open && this.schema.groups?.[open];
      const near = inOpen
        ? Object.fromEntries(
            Object.entries(shown).filter(
              ([key]) => (this.schema.fields[key]?.group ?? this.schema.repeat?.[key]?.group) === open
            )
          )
        : shown;
      if (Object.keys(near).length > 0 && bytes(near) <= STATUS_VALUES_BYTES) state.values = near;
    }
    state.filled = `${filled}/${total}`;
    const needed = this.missing().slice(0, MAX_NEEDED);
    if (needed.length > 0) state.needed = needed;
    const errors = this.binding.errors?.() ?? {};
    const problems: Record<string, string> = {};
    for (const [key, message] of Object.entries(errors)) if (message) problems[key] = String(message).slice(0, 160);
    if (Object.keys(problems).length > 0) state.problems = problems;
    const typed = this.binding.typed_by_user
      ? Array.from(new Set([...this.binding.typed_by_user(), ...this.kept]))
      : Array.from(this.typed);
    if (typed.length > 0) state.typed_by_user = typed.slice(0, 30);
    if (this.binding.done?.()) state.done = true;

    const next = new Map<string, ConversationAppStateContent>();
    next.set(base, state);
    for (const name of this.stateNames) if (!next.has(name)) this.host.setAppState(name, null);
    this.stateNames = new Set(next.keys());
    for (const [name, content] of next) {
      const json = JSON.stringify(content);
      if (this.lastState.get(name) === json) continue;
      this.lastState.set(name, json);
      this.host.setAppState(name, content);
    }
    for (const name of Array.from(this.lastState.keys())) if (!next.has(name)) this.lastState.delete(name);
    this.notify();
  }

  private notify(): void {
    for (const listener of Array.from(this.listeners)) {
      try {
        listener();
      } catch {
        // As above.
      }
    }
  }
}

/** Spells a value letter by letter, for Omnio to read back: "Novak" → "N-o-v-a-k". */
/** What Omnio hears when it tries to fill or fix a secret field. */
function secretRefusal(label: string): string {
  return `"${label}" is secret: ask the user to type it. You see only whether it is filled.`;
}

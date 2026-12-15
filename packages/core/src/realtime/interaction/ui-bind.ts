import type { OmnioChangeSource, OmnioFormBinding, OmnioFormSchema, OmnioFormValues } from './ui-form.js';

/**
 * Where one field of a form lives in the app's state: a path such as `'contact.email'`, or a path with conversions,
 * or a value the app works out, such as `{ get: (s) => s.trip.international }`, which Omnio can read but not fill.
 */
export type OmnioFieldPlace<S> =
  | string
  | {
      /** The path in the state, such as `'contact.email'` or `'names'`. */
      at: string;
      /** The app's value as the form's, such as a `Date` as `YYYY-MM-DD`. */
      read?: ((value: unknown) => unknown) | undefined;
      /** The form's value as the app's, such as `YYYY-MM-DD` as a `Date`. */
      write?: ((value: unknown) => unknown) | undefined;
    }
  | { get: (state: S) => unknown };

/** Where a repeating group lives: the path of its list, and where each field of an item lives in the item. */
export type OmnioGroupPlace = {
  /** The path of the list in the state, such as `'names'`. */
  at: string;
  /** The fields of an item, by the form's name: a key or path in the item, as for a field of the form. */
  fields?: Record<string, OmnioFieldPlace<Record<string, unknown>>> | undefined;
  /** Item keys that the form reads besides its fields, such as `type`, for the checks of the schema. */
  extra?: readonly string[] | undefined;
};

/** The state of the app, as {@link bindState} reads and writes it. */
export type OmnioStateStore<S> = {
  /** The state now. Return the same object until it changes, as Redux, Zustand and React state do. */
  get(): S;
  /** Saves the next state. `by` says whether Omnio filled it or the user typed it. */
  set(next: S, info: { by: OmnioChangeSource }): void | Promise<void>;
  /** Calls the listener after each change of the state, such as `store.subscribe` of Redux or Zustand. */
  subscribe?: ((listener: () => void) => () => void) | undefined;
};

/** How {@link bindState} maps a form onto the state of the app. */
export type OmnioStateMap<S> = {
  /**
   * Where the fields live, by the form's name. A field that is not listed lives at its own name, so a form whose
   * names are the state's needs no map.
   */
  fields?: Record<string, OmnioFieldPlace<S>> | undefined;
  /** Where the repeating groups live, by the form's name. A group that is not listed lives at its own name. */
  groups?: Record<string, OmnioGroupPlace> | undefined;
  /**
   * What the app keeps for an empty field: `''` for most inputs, `null` or `undefined`. The form reads it as empty
   * and writes it for a cleared field.
   *
   * @defaultValue `null`
   */
  empty?: '' | null | undefined;
  /**
   * Changes that go with a fill of Omnio, such as opening the step that it filled or saving who filled it: return the
   * state to save. It runs on the state after the fill, before `set`.
   */
  filled?: ((next: S, previous: S) => S) | undefined;
  /**
   * The validation messages of the app, by the form's name (`email`, `travelers.2.last_name`) or by the path in the
   * state (`contact.email`, `names.1.lastName`): the binding names them for the form.
   */
  errors?: ((state: S) => Record<string, string | null | undefined>) | undefined;
  /** Whether the state is changed in place, as with MobX or Vue: the binding then writes into it, and calls `set`. */
  mutable?: boolean | undefined;
} & Pick<OmnioFormBinding, 'open' | 'done' | 'active' | 'typed_by_user'>;

type Place = {
  at: string[] | null;
  read?: (v: unknown) => unknown;
  write?: (v: unknown) => unknown;
  get?: (s: never) => unknown;
};

/**
 * Binds a form to the app's own state, however it is shaped: fields at other names or nested paths, items of a list
 * under other keys, `''` for an empty input, values that need a conversion, and a state that is replaced (Redux,
 * Zustand, React) or changed in place (MobX, Vue). The binding reads the form's values from the state, writes a fill
 * back as a new state that keeps everything else, and names the app's validation messages for the form.
 *
 * ```ts
 * const binding = bindState(travelerSchema, { get: () => store.getState(), set: (s) => store.setState(s) }, {
 *   fields: { email: 'contact.email', phone: 'contact.phone' },
 *   groups: { travelers: { at: 'passengers', fields: { first_name: 'firstName', last_name: 'lastName' } } },
 *   empty: '',
 *   filled: (s) => ({ ...s, step: 'travelers' }),
 * });
 * const form = voice.form(travelerSchema, { bind: binding });
 * ```
 */
export function bindState<S>(
  schema: OmnioFormSchema,
  store: OmnioStateStore<S>,
  map: OmnioStateMap<S> = {}
): OmnioFormBinding {
  const empty = map.empty === undefined ? null : map.empty;
  const fieldPlaces = new Map<string, Place>();
  for (const name of Object.keys(schema.fields)) fieldPlaces.set(name, placeOf(map.fields?.[name] ?? name));
  for (const [name, place] of Object.entries(map.fields ?? {})) {
    if (!fieldPlaces.has(name)) fieldPlaces.set(name, placeOf(place));
  }
  const groupPlaces = new Map<string, { at: string[]; fields: Map<string, Place>; extra: readonly string[] }>();
  for (const [name, def] of Object.entries(schema.repeat ?? {})) {
    const place = map.groups?.[name];
    const fields = new Map<string, Place>();
    for (const field of Object.keys(def.fields)) fields.set(field, placeOf(place?.fields?.[field] ?? field));
    groupPlaces.set(name, { at: split(place?.at ?? name), fields, extra: place?.extra ?? [] });
  }

  const fromApp = (place: Place, value: unknown) => {
    const v = value === undefined || value === empty || value === '' ? null : value;
    return v !== null && place.read ? place.read(v) : v;
  };
  const toApp = (place: Place, value: unknown) =>
    value === null || value === undefined || value === '' ? empty : place.write ? place.write(value) : value;

  let cache: { state: S; values: OmnioFormValues } | null = null;
  const get = (): OmnioFormValues => {
    const state = store.get();
    if (cache && cache.state === state && !map.mutable) return cache.values;
    const values: OmnioFormValues = {};
    for (const [name, place] of fieldPlaces) {
      values[name] = place.get ? (place.get as (s: S) => unknown)(state) : fromApp(place, read(state, place.at ?? []));
    }
    for (const [name, group] of groupPlaces) {
      const list = read(state, group.at);
      values[name] = Array.isArray(list)
        ? list.map((item) => {
            const out: Record<string, unknown> = {};
            for (const key of group.extra) out[key] = read(item, [key]);
            for (const [field, place] of group.fields) {
              out[field] = place.get
                ? (place.get as (s: unknown) => unknown)(item)
                : fromApp(place, read(item, place.at ?? []));
            }
            return out;
          })
        : [];
    }
    cache = { state, values };
    return values;
  };

  const set = (patch: OmnioFormValues, info: { by: OmnioChangeSource }) => {
    const previous = store.get();
    let next = previous;
    const put = (path: string[], value: unknown) => {
      next = map.mutable ? writeInPlace(next, path, value) : writeAt(next, path, value);
    };
    for (const [name, value] of Object.entries(patch)) {
      const group = groupPlaces.get(name);
      if (group) {
        const before = read(next, group.at);
        const list: unknown[] = Array.isArray(before) ? (before as unknown[]) : [];
        const items = Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
        const after = items.map((item, i) => {
          let target: unknown = list[i] ?? {};
          for (const [field, place] of group.fields) {
            if (!item || !(field in item) || !place.at) continue;
            const v = toApp(place, item[field]);
            if (same(read(target, place.at), v)) continue;
            target = map.mutable ? writeInPlace(target, place.at, v) : writeAt(target, place.at, v);
          }
          return target;
        });
        const merged = list.length > after.length ? [...after, ...list.slice(after.length)] : after;
        if (!map.mutable || !Array.isArray(before)) put(group.at, merged);
        else merged.forEach((item, i) => ((before as unknown[])[i] = item));
        continue;
      }
      const place = fieldPlaces.get(name);
      if (!place || !place.at) continue;
      put(place.at, toApp(place, value));
    }
    if (info.by === 'omnio' && map.filled) next = map.filled(next, previous);
    cache = null;
    return store.set(next, info);
  };

  // The app's own names of the fields, to name its messages for the form.
  const names = (state: S): Map<string, string> => {
    const out = new Map<string, string>();
    for (const [name, place] of fieldPlaces) if (place.at) out.set(place.at.join('.'), name);
    for (const [name, group] of groupPlaces) {
      const list = read(state, group.at);
      const count = Array.isArray(list) ? list.length : 0;
      for (let i = 0; i < count; i++) {
        for (const [field, place] of group.fields) {
          if (place.at) out.set([...group.at, String(i), ...place.at].join('.'), `${name}.${i + 1}.${field}`);
        }
      }
    }
    return out;
  };

  const binding: OmnioFormBinding = { get, set };
  if (store.subscribe) binding.subscribe = store.subscribe;
  if (map.errors) {
    const errors = map.errors;
    binding.errors = () => {
      const state = store.get();
      const app = errors(state);
      const own = names(state);
      const out: Record<string, string> = {};
      for (const [key, message] of Object.entries(app)) {
        if (!message) continue;
        out[own.get(key) ?? key] = message;
      }
      return out;
    };
  }
  if (map.open) binding.open = map.open;
  if (map.done) binding.done = map.done;
  if (map.active) binding.active = map.active;
  if (map.typed_by_user) binding.typed_by_user = map.typed_by_user;
  return binding;
}

function placeOf<S>(place: OmnioFieldPlace<S>): Place {
  if (typeof place === 'string') return { at: split(place) };
  if ('get' in place) return { at: null, get: place.get };
  const out: Place = { at: split(place.at) };
  if (place.read) out.read = place.read;
  if (place.write) out.write = place.write;
  return out;
}

function split(path: string): string[] {
  return path.split('.').filter(Boolean);
}

function read(value: unknown, path: readonly string[]): unknown {
  let at: unknown = value;
  for (const key of path) {
    if (at === null || typeof at !== 'object') return undefined;
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}

/** A copy of `value` with `path` set, sharing everything else. */
function writeAt<T>(value: T, path: readonly string[], next: unknown): T {
  if (path.length === 0) return next as T;
  const [key, ...rest] = path as [string, ...string[]];
  const base = value !== null && typeof value === 'object' ? value : {};
  const child = writeAt((base as Record<string, unknown>)[key], rest, next);
  if (Array.isArray(base)) {
    const copy: unknown[] = [...(base as unknown[])];
    copy[Number(key)] = child;
    return copy as T;
  }
  return { ...base, [key]: child } as T;
}

/** Sets `path` in `value` itself, for a state that is changed in place. */
function writeInPlace<T>(value: T, path: readonly string[], next: unknown): T {
  if (path.length === 0) return next as T;
  let at = value as Record<string, unknown>;
  for (const key of path.slice(0, -1)) {
    if (at[key] === null || typeof at[key] !== 'object') at[key] = {};
    at = at[key] as Record<string, unknown>;
  }
  at[path[path.length - 1] as string] = next;
  return value;
}

function same(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

'use client';

/**
 * The hooks for forms and actions that Omnio and the user share: a form from a schema, and an action with one run for
 * a tap and a tool call.
 */

import type {
  OmnioAction,
  OmnioActionDef,
  OmnioFillEvent,
  OmnioForm,
  OmnioFormBinding,
  OmnioFormSchema,
  OmnioFormValues,
} from '@soniox/client';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { toBrowserConversation, useOptionalConversationContext } from './conversation-context.js';
import type { ConversationHandle } from './conversation-context.js';

function useConversationOf(target: ConversationHandle | null | undefined, hook: string) {
  const context = useOptionalConversationContext();
  const handle = target ?? context;
  if (!handle) {
    throw new Error(
      `${hook} needs a conversation: pass the return of useConversation (or a BrowserConversation), ` +
        'or render it inside an <ConversationProvider>.'
    );
  }
  return toBrowserConversation(handle);
}

/** The options of {@link useOmnioForm}. */
export type UseOmnioFormOptions = {
  /** The app's own store. Without it, the hook holds the values in React, starting from `initial`. */
  bind?: OmnioFormBinding | undefined;
  initial?: OmnioFormValues | undefined;
  /** Called after each fill of Omnio and each change of the user, such as to flash the fields that Omnio filled. */
  onFill?: ((event: OmnioFillEvent) => void) | undefined;
};

/** The props that {@link UseOmnioFormReturn.field} gives a native input. */
export type OmnioFieldProps = {
  name: string;
  value: string;
  onChange: (event: { target: { value: string } }) => void;
  'data-omnio': string;
  'data-omnio-id': string;
};

/** What {@link useOmnioForm} returns. */
export type UseOmnioFormReturn = {
  /** The values now. */
  values: OmnioFormValues;
  /** Writes values of the user, such as from an input. With `bind`, write the app's store instead. */
  set: (patch: OmnioFormValues) => void;
  /** Props for a native `<input>`, `<select>` or `<textarea>` of a text, select or number field. */
  field: (name: string) => OmnioFieldProps;
  /** The form, once it is connected: `missing()`, `seenFor()`, `state`. */
  form: OmnioForm | null;
};

/**
 * Adds a form from its schema to the conversation, for as long as the component is mounted: Omnio sees its status in
 * the app state `form.<name>`, looks at its fields with `omnio_look`, and fills it with `omnio_fill`. See
 * `BrowserConversation.form()`.
 *
 * Without `bind`, the hook holds the values in React and re-renders on each change, of Omnio and of the user. With
 * `bind`, the values stay in the app's store, such as Zustand, Redux or React Hook Form.
 *
 * The form can mount and unmount at any time, also during the call: the tools stay the same. The schema can change
 * from render to render, such as with fields, options or steps that depend on what the user chose: the form follows it,
 * and keeps its values. Keep its `name` the same.
 *
 * @example
 * ```tsx
 * const signup = defineForm({ name: 'signup', fields: { email: { label: 'Email', type: 'email', required: true } } });
 * function Signup() {
 *   const { field } = useOmnioForm(signup);
 *   return <input type="email" {...field('email')} />;
 * }
 * ```
 */
export function useOmnioForm(
  schema: OmnioFormSchema,
  options: UseOmnioFormOptions = {},
  target?: ConversationHandle | null
): UseOmnioFormReturn {
  const conversation = useConversationOf(target, 'useOmnioForm');
  const latest = useRef(options);
  latest.current = options;
  const schemaRef = useRef(schema);
  schemaRef.current = schema;

  // The store of a form that the hook holds itself: created once, with no side effect in render.
  const [own] = useState(() => {
    let values: OmnioFormValues = { ...(options.initial ?? {}) };
    const listeners = new Set<() => void>();
    const binding: OmnioFormBinding = {
      get: () => values,
      set: (patch) => {
        values = { ...values, ...patch };
        for (const listener of Array.from(listeners)) listener();
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    return binding;
  });

  // A binding that always reads the latest `bind` of the props.
  const [proxy] = useState<OmnioFormBinding>(() => ({
    get: () => (latest.current.bind ?? own).get(),
    set: (patch, info) => (latest.current.bind ?? own).set(patch, info),
    subscribe: (listener) => {
      const bind = latest.current.bind ?? own;
      return bind.subscribe ? bind.subscribe(listener) : () => undefined;
    },
    errors: () => latest.current.bind?.errors?.() ?? {},
    open: () => latest.current.bind?.open?.(),
    done: () => latest.current.bind?.done?.() ?? false,
    active: () => latest.current.bind?.active?.() ?? true,
    // Only a binding that tracks the typing itself: otherwise the form tracks it.
    ...(options.bind?.typed_by_user && { typed_by_user: () => latest.current.bind?.typed_by_user?.() ?? [] }),
  }));

  const [form, setForm] = useState<OmnioForm | null>(null);
  const name = schema.name;
  useEffect(() => {
    const created = conversation.form(schemaRef.current, { bind: proxy });
    const off = created.onFill((event) => latest.current.onFill?.(event));
    setForm(created);
    return () => {
      off();
      created.stop();
      setForm((current) => (current === created ? null : current));
    };
  }, [conversation, name, proxy]);

  // A new schema, such as one with fields that depend on an answer: the form follows it. Then a render can change
  // what the app's store shows without a change event, such as the errors of a form library.
  useEffect(() => {
    if (!form) return;
    if (schemaRef.current.name === form.name) form.setSchema(schemaRef.current);
    form.refresh();
  });

  const subscribe = useCallback((listener: () => void) => proxy.subscribe?.(listener) ?? (() => undefined), [proxy]);
  const read = useCallback(() => proxy.get(), [proxy]);
  const values = useSyncExternalStore(subscribe, read, read);

  const set = useCallback(
    (patch: OmnioFormValues) => {
      if (form) form.set(patch);
      else void proxy.set(patch, { by: 'user' });
    },
    [form, proxy]
  );

  const field = useCallback(
    (key: string): OmnioFieldProps => {
      const def = schemaRef.current.fields[key];
      const value = values[key];
      return {
        name: key,
        value: typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '',
        onChange: (event) => {
          const raw = event.target.value;
          const type = def?.type ?? 'text';
          set({ [key]: type === 'number' ? (raw === '' ? null : Number(raw)) : raw });
        },
        'data-omnio': def?.label ?? key,
        'data-omnio-id': `${schemaRef.current.name}.${key}`,
      };
    },
    [values, set]
  );

  return { values, set, field, form };
}

/**
 * Adds an action that the user and Omnio both run, for as long as the component is mounted. Returns the function for
 * the button: it runs the action, and tells Omnio with a user event. Omnio runs it with `omnio_act`, which calls the
 * same `run`, with `by: 'omnio'`. The action follows the latest render: `run`, `available`, and also its label,
 * description, arguments and `confirm`.
 *
 * @example
 * ```tsx
 * const add = useOmnioAction({
 *   name: 'add_to_cart',
 *   description: 'Add a dish to the order.',
 *   params: { dish: { type: 'string' } },
 *   required: ['dish'],
 *   run: ({ dish }) => cart.add(String(dish)),
 * });
 * return <button onClick={() => add({ dish: 'Pizza' })}>Add</button>;
 * ```
 */
export function useOmnioAction<A extends Record<string, unknown> = Record<string, unknown>, R = unknown>(
  def: OmnioActionDef<A, R>,
  target?: ConversationHandle | null
): (args?: A) => Promise<R> {
  const conversation = useConversationOf(target, 'useOmnioAction');
  const latest = useRef(def);
  latest.current = def;
  const action = useRef<OmnioAction<A, R> | null>(null);
  const name = def.name;

  useEffect(() => {
    const current = latest.current;
    const defined = conversation.action<A, R>({
      ...current,
      run: (args, info) => latest.current.run(args, info),
      available: () => latest.current.available?.() ?? true,
      tap_event:
        current.tap_event === false
          ? false
          : (args, result) => {
              const tap = latest.current.tap_event;
              if (tap === false) return false;
              if (tap) return tap(args, result);
              const label = latest.current.label ?? latest.current.name;
              return `The user did "${label}"${Object.keys(args).length > 0 ? ` ${JSON.stringify(args)}` : ''}.`;
            },
    });
    action.current = defined;
    return () => {
      defined.remove();
      if (action.current === defined) action.current = null;
    };
  }, [conversation, name]);

  // The description, the arguments or `confirm` may follow props and state: take them from each render. `available`
  // may read them too, so the update checks it again.
  useEffect(() => {
    const { run: _run, available: _available, tap_event: _tap, name: _name, ...rest } = latest.current;
    if (action.current) action.current.update(rest);
    else conversation.actions.refresh();
  });

  return useCallback((args?: A) => {
    if (action.current) return action.current.run(args);
    return Promise.resolve(latest.current.run((args ?? {}) as A, { by: 'user' }));
  }, []);
}

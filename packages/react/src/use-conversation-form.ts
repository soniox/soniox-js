'use client';

/**
 * The hook that lets Omnio see and fill a form of a component.
 */

import type { ConversationForm, ConversationFormOptions } from '@soniox/client';
import { useEffect, useRef, type RefObject } from 'react';

import { toBrowserConversation, useOptionalConversationContext } from './conversation-context.js';
import type { ConversationHandle } from './conversation-context.js';

/**
 * Connects a form to the conversation for as long as the component is
 * mounted, so that Omnio can see its fields and fill them with the
 * `omnio_fill` tool. See `BrowserConversation.connectForm`.
 *
 * The hook connects the element of `ref` after the first render in which the
 * ref holds an element, and disconnects it when the component unmounts, the
 * element changes, or the name of the form changes. The form reads `fields`,
 * `extra`, `errors` and `description` from the latest render, so overrides
 * may use the current props and state, and it updates the app state after
 * each render. The other options count from the connection.
 *
 * If the application does not pass `target`, the hook uses the conversation
 * of the nearest {@link ConversationProvider}.
 *
 * @param ref - The ref of the `<form>` element, or of any element that holds the fields.
 * @param options - The options of the form, as for `connectForm`.
 * @param target - The conversation: the return value of {@link useConversation}, or a `BrowserConversation`.
 * @returns A ref that holds the connected form while it is connected, for `refresh()` and `fill()`.
 *
 * @example
 * ```tsx
 * function Signup() {
 *   const ref = useRef<HTMLFormElement>(null);
 *   const { register, formState } = useForm();
 *   useConversationForm(ref, { name: 'signup', errors: () => formState.errors });
 *   return <form ref={ref}><input {...register('email')} type="email" /></form>;
 * }
 * ```
 */
export function useConversationForm(
  ref: RefObject<HTMLElement | null>,
  options: ConversationFormOptions = {},
  target?: ConversationHandle | null
): RefObject<ConversationForm | null> {
  const context = useOptionalConversationContext();
  const handle = target ?? context;
  if (!handle) {
    throw new Error(
      'useConversationForm needs a conversation: pass the return of useConversation (or a BrowserConversation), ' +
        'or render it inside an <ConversationProvider>.'
    );
  }
  const conversation = toBrowserConversation(handle);
  const latest = useRef(options);
  latest.current = options;
  const form = useRef<ConversationForm | null>(null);
  const element = ref.current;
  const name = options.name;

  useEffect(() => {
    const root = ref.current;
    if (!root) return undefined;
    const initial = latest.current;
    const connected = conversation.connectForm(root, {
      name,
      debounce_ms: initial.debounce_ms,
      timings: initial.timings,
      get description() {
        return latest.current.description;
      },
      get fields() {
        return latest.current.fields;
      },
      get extra() {
        return latest.current.extra;
      },
      get errors() {
        return latest.current.errors;
      },
    });
    form.current = connected;
    return () => {
      connected.disconnect();
      if (form.current === connected) form.current = null;
    };
    // `element` reconnects the form when the ref points to another element.
  }, [conversation, ref, element, name]);

  // A render can change what the form shows without a change of the page, such as errors from `setError`.
  useEffect(() => {
    form.current?.refresh();
  });

  return form;
}

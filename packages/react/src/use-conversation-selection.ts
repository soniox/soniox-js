'use client';

/**
 * The hook that lets Omnio see the text that the user selects.
 */

import type { ConversationSelection, ConversationSelectionInfo, ConversationSelectionOptions } from '@soniox/client';
import { useEffect, useRef, useState, type RefObject } from 'react';

import { toBrowserConversation, useOptionalConversationContext } from './conversation-context.js';
import type { ConversationHandle } from './conversation-context.js';

/** The options of {@link useConversationSelection}: those of `trackSelection`, with `root` as a ref. */
export type UseConversationSelectionOptions = Omit<ConversationSelectionOptions, 'root'> & {
  /** Reports only the selections inside the element of this ref. By default, the selections anywhere in the page. */
  root?: RefObject<Element | null> | undefined;
};

/**
 * Lets Omnio see the text that the user selects, for as long as the component
 * is mounted, so that the user can select something and say "explain this".
 * See `BrowserConversation.trackSelection`.
 *
 * The hook starts the tracker after the first render, and stops it when the
 * component unmounts, or when the app-state name or the element of `root`
 * changes. The tracker reads `filter` from the latest render. The other
 * options count from the start of the tracker.
 *
 * If the application does not pass `target`, the hook uses the conversation
 * of the nearest {@link ConversationProvider}.
 *
 * @param options - The options of the tracker, as for `trackSelection`.
 * @param target - The conversation: the return value of {@link useConversation}, or a `BrowserConversation`.
 * @returns The selection that Omnio sees, or `null`, for a hint such as "Ask about the selection".
 *
 * @example
 * ```tsx
 * function Article({ children }: { children: React.ReactNode }) {
 *   const ref = useRef<HTMLElement>(null);
 *   const selection = useConversationSelection({ root: ref });
 *   return (
 *     <article ref={ref}>
 *       {children}
 *       {selection && <p>Ask Omnio about “{selection.text.slice(0, 40)}”</p>}
 *     </article>
 *   );
 * }
 * ```
 */
export function useConversationSelection(
  options: UseConversationSelectionOptions = {},
  target?: ConversationHandle | null
): ConversationSelectionInfo | null {
  const context = useOptionalConversationContext();
  const handle = target ?? context;
  if (!handle) {
    throw new Error(
      'useConversationSelection needs a conversation: pass the return of useConversation (or a BrowserConversation), ' +
        'or render it inside an <ConversationProvider>.'
    );
  }
  const conversation = toBrowserConversation(handle);
  const latest = useRef(options);
  latest.current = options;
  const [selection, setSelection] = useState<ConversationSelectionInfo | null>(null);
  const rootRef = options.root;
  const element = rootRef?.current ?? null;
  const name = options.name;

  useEffect(() => {
    const root = rootRef ? rootRef.current : undefined;
    // A ref that holds no element yet: wait for the render that sets it.
    if (rootRef && !root) return undefined;
    const initial = latest.current;
    const tracker: ConversationSelection = conversation.trackSelection({
      name,
      root,
      hold_ms: initial.hold_ms,
      debounce_ms: initial.debounce_ms,
      max_chars: initial.max_chars,
      context_chars: initial.context_chars,
      filter: (info, node) => (latest.current.filter ? latest.current.filter(info, node) : info),
    });
    const unsubscribe = tracker.subscribe(() => setSelection(tracker.current));
    setSelection(tracker.current);
    return () => {
      unsubscribe();
      tracker.stop();
      setSelection(null);
    };
    // `element` restarts the tracker when the ref points to another element.
  }, [conversation, rootRef, element, name]);

  return selection;
}

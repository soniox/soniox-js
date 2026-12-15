'use client';

/**
 * The hooks that read and write the app state, the message log and the
 * snapshot of an Interactions conversation.
 */

import type {
  BrowserConversation,
  BrowserConversationSnapshot,
  ConversationAppStateContent,
  ConversationAppStateView,
  InteractionClientGrant,
  ConversationLogEntry,
} from '@soniox/client';
import { useEffect, useSyncExternalStore } from 'react';

import { toBrowserConversation, useOptionalConversationContext } from './conversation-context.js';
import type { ConversationHandle } from './conversation-context.js';

function resolveTarget(hook: string, target: ConversationHandle | null | undefined): ConversationHandle {
  if (!target) {
    throw new Error(
      `${hook} needs a conversation: pass the return of useConversation (or a BrowserConversation), ` +
        'or render it inside an <ConversationProvider>.'
    );
  }
  return target;
}

/**
 * Converts app-state content that is an object or an array to JSON text.
 *
 * The hook compares the text between renders, so a new object with the same
 * content does not count as a change. The function returns other content, and
 * content that `JSON.stringify` cannot serialize, unchanged. The app-state
 * manager reports content that it cannot serialize.
 */
function toText(content: ConversationAppStateContent): ConversationAppStateContent {
  if (content === undefined || content === null || typeof content === 'string') return content;
  try {
    return JSON.stringify(content);
  } catch {
    // Not serializable: the app-state manager reports it.
    return content;
  }
}

/**
 * Keeps one name of the app state of the conversation in step with a value of
 * the application, for as long as the component is mounted.
 *
 * The application can use this hook for the page the user is on, the current
 * selection, or the content of a form. If the application does not pass
 * `target`, the hook uses the conversation of the nearest
 * {@link ConversationProvider}, and the component must be rendered inside one.
 *
 * After each render in which `name` or the content has changed, the hook sets
 * the name to the content. The hook converts an object or an array to JSON and
 * compares the text, so a new object with the same content does not count as a
 * change. If the content is `null`, the conversation clears the name. If the
 * content is `undefined`, the conversation leaves the name as it is, for
 * example while the data has not loaded. When the component unmounts, or
 * `name` changes, the hook clears the earlier name.
 *
 * A change of the app state does not make Omnio respond. Omnio reads the
 * latest content the next time it responds. The conversation reports an
 * invalid name or invalid content as a `warning` event.
 *
 * @param name - The name in the app state.
 * @param content - The content of the name: text, an object or an array, `null` to clear the name, or `undefined` to leave the name as it is.
 * @throws Error If the application does not pass `target`, and no `ConversationProvider` is above the component.
 *
 * @example
 * ```tsx
 * useConversationAppState(voice, 'cart', { items: cart.items, total: cart.total });
 * ```
 */
export function useConversationAppState(name: string, content: ConversationAppStateContent): void;
export function useConversationAppState(
  target: ConversationHandle,
  name: string,
  content: ConversationAppStateContent
): void;
export function useConversationAppState(
  ...args: [string, ConversationAppStateContent] | [ConversationHandle, string, ConversationAppStateContent]
): void {
  const provided = useOptionalConversationContext();
  let target: ConversationHandle | null;
  let name: string;
  let content: ConversationAppStateContent;
  if (typeof args[0] === 'string') [name, content, target] = [args[0], args[1], provided];
  else [target, name, content] = args as [ConversationHandle, string, ConversationAppStateContent];
  const conversation = toBrowserConversation(resolveTarget('useConversationAppState', target));
  const text = toText(content);

  useEffect(() => {
    conversation.setAppState(name, text);
  }, [conversation, name, text]);

  useEffect(
    () => () => {
      conversation.setAppState(name, null);
    },
    [conversation, name]
  );
}

/**
 * Returns the app state of the conversation, with the status of each name
 * toward the connected interaction.
 *
 * The status of a name is `sent`, `unsent` or `rejected`, as
 * `ConversationAppStateView` describes. The hook renders the component
 * again on every change of the app state. The hook serves debug views.
 *
 * @param target - The conversation. If the application omits it, the hook uses the conversation of the nearest {@link ConversationProvider}.
 * @throws Error If the application does not pass `target`, and no `ConversationProvider` is above the component.
 */
export function useConversationAppStateView(target?: ConversationHandle): ConversationAppStateView {
  const provided = useOptionalConversationContext();
  const appState = toBrowserConversation(resolveTarget('useConversationAppStateView', target ?? provided)).appState;
  return useSyncExternalStore(appState.subscribe, appState.getSnapshot, appState.getSnapshot);
}

/**
 * Returns the message log of the conversation: the JSON messages in both
 * directions, oldest first.
 *
 * The log stays empty unless the application sets the `log` option of
 * {@link useConversation}. The `ConversationLogOptions` of that option limit
 * the number of entries, and leave out the
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_audio | agent_output_audio}
 * messages by default. The conversation clears the log at each `start()`. The hook
 * renders the component again on every change of the log. The hook serves debug
 * views.
 *
 * @param target - The conversation. If the application omits it, the hook uses the conversation of the nearest {@link ConversationProvider}.
 * @throws Error If the application does not pass `target`, and no `ConversationProvider` is above the component.
 */
export function useConversationLog(target?: ConversationHandle): readonly ConversationLogEntry[] {
  const provided = useOptionalConversationContext();
  const log = toBrowserConversation(resolveTarget('useConversationLog', target ?? provided)).log;
  return useSyncExternalStore(log.subscribe, log.getSnapshot, log.getSnapshot);
}

/**
 * Returns the full snapshot of the `BrowserConversation` of the
 * conversation, with snake_case fields.
 *
 * The snapshot holds every field of the conversation and of its browser
 * audio, such as `ready`, `playing` and `end`. The `snapshot` field of the
 * return value of {@link useConversation} holds the same object. The hook
 * renders the component again on every change of the snapshot. A debug view,
 * or a component that gets the conversation from a
 * {@link ConversationProvider}, can use this hook.
 *
 * @param target - The conversation. If the application omits it, the hook uses the conversation of the nearest {@link ConversationProvider}.
 * @throws Error If the application does not pass `target`, and no `ConversationProvider` is above the component.
 */
export function useConversationSnapshot<G extends InteractionClientGrant = InteractionClientGrant>(
  target?: ConversationHandle<G>
): BrowserConversationSnapshot<G> {
  const provided = useOptionalConversationContext();
  const conversation = toBrowserConversation(
    resolveTarget('useConversationSnapshot', target ?? provided)
  ) as BrowserConversation<G>;
  return useSyncExternalStore(conversation.subscribe, conversation.getSnapshot, conversation.getSnapshot);
}

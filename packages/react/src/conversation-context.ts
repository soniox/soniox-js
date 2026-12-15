/**
 * The provider that shares one Interactions conversation with a React
 * component tree, and the hooks that read the shared conversation.
 */

import type { BrowserConversation, InteractionClientGrant } from '@soniox/client';
import { createContext, createElement, useContext, type ReactNode } from 'react';

import type { UseConversationReturn } from './use-conversation.js';

/**
 * A conversation in one of the two forms that the React hooks accept: the
 * return value of {@link useConversation}, or a `BrowserConversation`.
 * The type parameter `G` is the type of the grant of the conversation.
 */
export type ConversationHandle<G extends InteractionClientGrant = InteractionClientGrant> =
  UseConversationReturn<G> | BrowserConversation<G>;

const ConversationContext = createContext<ConversationHandle | null>(null);

/** The props of {@link ConversationProvider}. */
export type ConversationProviderProps = {
  /** The conversation that the provider shares: the return value of {@link useConversation}, or a `BrowserConversation`. */
  value: ConversationHandle;
  children?: ReactNode;
};

/**
 * Shares a conversation with the components below the provider.
 *
 * The hooks {@link useConversationAppState}, {@link useConversationAppStateView},
 * {@link useConversationLog}, {@link useConversationSnapshot} and
 * {@link useConversationContext} use the conversation of the nearest provider
 * when the application does not pass a conversation to them.
 *
 * @example
 * ```tsx
 * const voice = useConversation({ getGrant });
 * return (
 *   <ConversationProvider value={voice}>
 *     <ProductPage />
 *   </ConversationProvider>
 * );
 * ```
 */
export function ConversationProvider({ value, children }: ConversationProviderProps): ReactNode {
  return createElement(ConversationContext.Provider, { value }, children);
}

/**
 * Returns the conversation of the nearest {@link ConversationProvider}.
 *
 * The component that calls this hook must be rendered inside a
 * `ConversationProvider`.
 *
 * @returns The `value` of the nearest `ConversationProvider`.
 * @throws Error If no `ConversationProvider` is above the component.
 */
export function useConversationContext(): ConversationHandle {
  const value = useContext(ConversationContext);
  if (value === null) {
    throw new Error(
      'useConversationContext must be used within an <ConversationProvider>. ' +
        'Wrap the tree in <ConversationProvider value={...}>, or pass the conversation to the hook.'
    );
  }
  return value;
}

/**
 * Returns the conversation of the nearest {@link ConversationProvider}, or
 * `null` if no provider is above the component.
 *
 * @internal
 */
export function useOptionalConversationContext(): ConversationHandle | null {
  return useContext(ConversationContext);
}

/**
 * Returns the `BrowserConversation` of a conversation in either form.
 *
 * For the return value of {@link useConversation}, the function returns its
 * `conversation` property. For a `BrowserConversation`, the function returns
 * the object itself. Code that accepts either form, such as a debug view that
 * subscribes to the events of the conversation, can use this function.
 */
export function toBrowserConversation<G extends InteractionClientGrant = InteractionClientGrant>(
  target: ConversationHandle<G>
): BrowserConversation<G> {
  return 'conversation' in target ? target.conversation : target;
}

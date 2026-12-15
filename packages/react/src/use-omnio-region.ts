'use client';

/**
 * The hooks and the component that mark the regions of the screen for Omnio: what the user sees and points at.
 */

import type {
  ConversationNavigation,
  ConversationRegionHandle,
  ConversationRegionOptions,
  ConversationViewState,
} from '@soniox/client';
import {
  createElement,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type ForwardedRef,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from 'react';

import { toBrowserConversation, useOptionalConversationContext } from './conversation-context.js';
import type { ConversationHandle } from './conversation-context.js';

/** The options of {@link useOmnioRegion}: those of `BrowserConversation.addRegion`. */
export type UseOmnioRegionOptions = ConversationRegionOptions;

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

/**
 * Marks the element of a ref as a region of the screen, for as long as the
 * component is mounted, so that Omnio knows when the user sees it, points at
 * it or presses it, and can show it or point it out. See
 * `BrowserConversation.regions`.
 *
 * The region gets its parent from the nearest region around its element, so
 * "Pro plan card" inside "Pricing" shows as such. The hook works the same
 * as `data-omnio="<label>"`, without the watch of the page.
 *
 * If the application does not pass `target`, the hook uses the conversation
 * of the nearest {@link ConversationProvider}.
 *
 * @param ref - The ref of the element of the region.
 * @param options - The label, and optionally the id, the description, the parent and the actions.
 * @param target - The conversation: the return value of {@link useConversation}, or a `BrowserConversation`.
 * @returns The id of the region while it is registered, or `null`.
 *
 * With `kind: 'action'`, the element is an action that Omnio can press with
 * the `omnio_act` tool, as `data-omnio-action` marks it; with
 * `confirm: true`, Omnio asks the user first.
 *
 * @example
 * ```tsx
 * function PlanCard({ plan }: { plan: Plan }) {
 *   const ref = useRef<HTMLDivElement>(null);
 *   useOmnioRegion(ref, { label: `${plan.name} plan card`, description: plan.price });
 *   return <div ref={ref}>…</div>;
 * }
 * ```
 */
export function useOmnioRegion(
  ref: RefObject<Element | null>,
  options: UseOmnioRegionOptions,
  target?: ConversationHandle | null
): string | null {
  const conversation = useConversationOf(target, 'useOmnioRegion');
  const handle = useRef<ConversationRegionHandle | null>(null);
  const [id, setId] = useState<string | null>(null);
  const element = ref.current;
  const { label, description, parent, actions, kind, confirm } = options;
  const wantedId = options.id;

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const region = conversation.addRegion(el, { label, id: wantedId, description, parent, actions, kind, confirm });
    handle.current = region;
    setId(region.id);
    return () => {
      region.remove();
      if (handle.current === region) handle.current = null;
      setId(null);
    };
    // The label and the rest change in the effect below, without a new region.
  }, [conversation, ref, element, wantedId]);

  useEffect(() => {
    handle.current?.update({ label, description, parent, actions, kind, confirm });
  }, [label, description, parent, actions, kind, confirm]);

  return id;
}

/** The props of {@link OmnioRegion}. */
export type OmnioRegionProps = HTMLAttributes<HTMLElement> &
  UseOmnioRegionOptions & {
    /** The tag of the element. @defaultValue `'div'` */
    as?: string | undefined;
    /** The conversation, if the component is not inside a {@link ConversationProvider}. */
    conversation?: ConversationHandle | null | undefined;
    children?: ReactNode;
  };

/**
 * An element that is a region of the screen for Omnio. See {@link useOmnioRegion}.
 *
 * @example
 * ```tsx
 * <OmnioRegion as="section" label="Pricing">
 *   <OmnioRegion label="Pro plan card" description="€29 a month">…</OmnioRegion>
 * </OmnioRegion>
 * ```
 */
export const OmnioRegion = forwardRef(function OmnioRegion(
  {
    as = 'div',
    label,
    id,
    description,
    parent,
    actions,
    kind,
    confirm,
    conversation,
    children,
    ...rest
  }: OmnioRegionProps,
  forwarded: ForwardedRef<HTMLElement | null>
): ReactNode {
  const ref = useRef<HTMLElement | null>(null);
  useImperativeHandle(forwarded, () => ref.current as HTMLElement, []);
  // React sets the ref before the effects run, so the hook sees the element on the first render.
  useOmnioRegion(ref, { label, id, description, parent, actions, kind, confirm }, conversation);
  return createElement(as, { ...rest, id, ref }, children);
});

/**
 * Sets the place of the app that the user is at, such as the page or route
 * "Checkout", for as long as the component is mounted. Omnio sees it in the
 * app state `view`, as `place`. See `ConversationRegions.setPlace`.
 *
 * @param place - The label of the place, or `null` for none.
 * @param target - The conversation: the return value of {@link useConversation}, or a `BrowserConversation`.
 */
export function useOmnioPlace(
  place: string | { id?: string; label: string; description?: string } | null,
  target?: ConversationHandle | null
): void {
  const conversation = useConversationOf(target, 'useOmnioPlace');
  const key = place === null ? null : typeof place === 'string' ? place : JSON.stringify(place);
  useEffect(() => {
    if (key === null) return undefined;
    const regions = conversation.regions;
    regions.setPlace(key.startsWith('{') ? (JSON.parse(key) as { label: string }) : key);
    return () => regions.setPlace(null);
  }, [conversation, key]);
}

/**
 * Returns the app state `view` as Omnio sees it: the regions on the
 * screen, and the region that "this" means. For a hint such as "Ask about
 * Pro plan card", or to debug the marks of a page.
 *
 * @param target - The conversation: the return value of {@link useConversation}, or a `BrowserConversation`.
 */
export function useConversationView(target?: ConversationHandle | null): ConversationViewState | null {
  const conversation = useConversationOf(target, 'useConversationView');
  const subscribe = useCallback((listener: () => void) => conversation.regions.subscribe(listener), [conversation]);
  const get = useCallback(() => conversation.regions.current, [conversation]);
  return useSyncExternalStore(subscribe, get, () => null);
}

/**
 * Lets Omnio open the pages of the app with `omnio_show`, through the
 * app's router, for as long as the component is mounted. Omnio sees the
 * routes in the app state `navigation`, and can open only those, unless
 * `allow_any_path` is set. See `ConversationRegions.setNavigation`.
 *
 * The hook calls the latest `navigate`, so an inline function is fine. The
 * routes count by their content.
 *
 * @param navigation - The routes, and the function that opens a path, such as `router.push`.
 * @param target - The conversation: the return value of {@link useConversation}, or a `BrowserConversation`.
 *
 * @example
 * ```tsx
 * const router = useRouter();
 * useOmnioNavigation({
 *   routes: [{ id: 'pricing', label: 'Pricing', path: '/pricing' }, { id: 'orders', label: 'My orders', path: '/orders' }],
 *   navigate: (path) => router.push(path),
 * });
 * ```
 */
export function useOmnioNavigation(
  navigation: ConversationNavigation | null,
  target?: ConversationHandle | null
): void {
  const conversation = useConversationOf(target, 'useOmnioNavigation');
  const latest = useRef(navigation);
  latest.current = navigation;
  const key = navigation ? JSON.stringify([navigation.routes, navigation.allow_any_path ?? false]) : null;
  useEffect(() => {
    const current = latest.current;
    if (key === null || !current) return undefined;
    const regions = conversation.regions;
    regions.setNavigation({
      routes: current.routes,
      allow_any_path: current.allow_any_path,
      navigate: (path, route) => (latest.current ?? current).navigate(path, route),
    });
    return () => regions.setNavigation(null);
  }, [conversation, key]);
}

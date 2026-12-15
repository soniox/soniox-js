import { BrowserConversation, type InteractionClientGrant } from '@soniox/client';
import { act, render } from '@testing-library/react';
import { createElement, useRef } from 'react';

import {
  ConversationProvider,
  OmnioRegion,
  useConversationView,
  useOmnioNavigation,
  useOmnioRegion,
  useOmnioPlace,
} from '../../src';

const GRANT: InteractionClientGrant = {
  interaction_id: 'int-1',
  ws_url: 'wss://interactions.test/ws/int-1',
  temp_api_key: 'temp-key',
  expires_at: '2026-12-03T12:00:00Z',
};

function Card({ label }: { label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useOmnioRegion(ref, { label, description: '€29' });
  return createElement('div', { ref, 'data-testid': 'card' }, id ?? 'none');
}

function Hint() {
  const screen = useConversationView();
  return createElement('output', { id: 'hint' }, screen?.this ? `Ask about ${screen.this.label}` : '');
}

function Page({ label, show }: { label: string; show: boolean }) {
  useOmnioPlace('Pricing page');
  return createElement(
    OmnioRegion,
    { as: 'section', label: 'Pricing', id: 'pricing' },
    show ? createElement(Card, { label }) : null,
    createElement(Hint)
  );
}

describe('OmnioRegion and useOmnioRegion', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('registers the regions with their parents, follows label changes and removes them on unmount', () => {
    const voice = new BrowserConversation({ get_grant: async () => GRANT, regions: { update_ms: 0 } });
    const tree = (label: string, show: boolean) =>
      createElement(ConversationProvider, { value: voice }, createElement(Page, { label, show }));
    const view = render(tree('Pro plan card', true));
    act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(view.getByTestId('card').textContent).toBe('pro-plan-card');
    expect(document.querySelector('section#pricing')).not.toBeNull();
    expect(voice.regions.get('pro-plan-card')).toMatchObject({ parent: 'pricing', description: '€29' });
    expect(JSON.parse(voice.appState.get('view') ?? 'null')).toMatchObject({
      place: { label: 'Pricing page' },
      visible: [{ id: 'pricing' }, { id: 'pro-plan-card', in: 'Pricing' }],
    });
    expect(document.getElementById('hint')!.textContent).toBe('Ask about Pro plan card');

    view.rerender(tree('Pro plan', true));
    act(() => {
      jest.advanceTimersByTime(10);
    });
    expect(voice.regions.get('pro-plan-card')?.label).toBe('Pro plan');

    view.rerender(tree('Pro plan', false));
    act(() => {
      jest.advanceTimersByTime(10);
    });
    expect(voice.regions.ids()).toEqual(['pricing']);

    view.unmount();
    act(() => {
      jest.advanceTimersByTime(10);
    });
    expect(voice.regions.size).toBe(0);
    expect(voice.appState.get('view') ?? null).toBeNull();
  });

  it('sets the navigation with the latest navigate function', async () => {
    const voice = new BrowserConversation({ get_grant: async () => GRANT });
    const calls: string[] = [];
    function App({ prefix }: { prefix: string }) {
      useOmnioNavigation(
        {
          routes: [{ id: 'orders', label: 'My orders', path: '/orders' }],
          navigate: (path) => void calls.push(prefix + path),
        },
        voice
      );
      return null;
    }
    const view = render(createElement(App, { prefix: 'a:' }));
    expect(JSON.parse(voice.appState.get('navigation') ?? 'null')).toEqual({
      places: [{ id: 'orders', label: 'My orders' }],
    });
    view.rerender(createElement(App, { prefix: 'b:' }));
    await voice.regions.navigate({ to: 'orders' });
    expect(calls).toEqual(['b:/orders']);
    view.unmount();
    expect(voice.appState.get('navigation') ?? null).toBeNull();
  });
});

import { BrowserConversation, type InteractionClientGrant } from '@soniox/client';
import { render } from '@testing-library/react';
import { createElement, useRef, act } from 'react';

import { ConversationProvider, useConversationSelection } from '../../src';

const GRANT: InteractionClientGrant = {
  interaction_id: 'int-1',
  ws_url: 'wss://interactions.test/ws/int-1',
  temp_api_key: 'temp-key',
  expires_at: '2026-12-03T12:00:00Z',
};

function Article() {
  const ref = useRef<HTMLElement>(null);
  const selection = useConversationSelection({
    root: ref,
    debounce_ms: 0,
    hold_ms: 0,
  });
  return createElement(
    'div',
    null,
    createElement('article', { ref }, createElement('p', { id: 'inside' }, 'LTV means lifetime value.')),
    createElement('p', { id: 'outside' }, 'Unrelated text.'),
    createElement('output', { id: 'hint' }, selection ? `Ask about ${selection.text}` : '')
  );
}

function select(id: string): void {
  const range = document.createRange();
  range.selectNodeContents(document.getElementById(id)!);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

describe('useConversationSelection', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('tracks the selection inside root while mounted, returns it, and stops on unmount', () => {
    const voice = new BrowserConversation({ get_grant: async () => GRANT });
    const view = render(createElement(ConversationProvider, { value: voice }, createElement(Article)));

    act(() => {
      select('inside');
      document.dispatchEvent(new Event('selectionchange'));
      jest.advanceTimersByTime(0);
    });
    expect(JSON.parse(voice.appState.get('selection') ?? 'null')).toEqual({
      text: 'LTV means lifetime value.',
    });
    expect(document.getElementById('hint')!.textContent).toBe('Ask about LTV means lifetime value.');

    act(() => {
      select('outside');
      document.dispatchEvent(new Event('selectionchange'));
      jest.advanceTimersByTime(0);
    });
    expect(voice.appState.get('selection')).toBeNull();
    expect(document.getElementById('hint')!.textContent).toBe('');

    act(() => {
      select('inside');
      document.dispatchEvent(new Event('selectionchange'));
      jest.advanceTimersByTime(0);
    });
    view.unmount();
    expect(voice.appState.get('selection')).toBeNull();
    // The name is free again.
    voice.trackSelection().stop();
    voice.dispose();
  });
});

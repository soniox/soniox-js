import { BrowserConversation, type InteractionClientGrant } from '@soniox/client';
import { render } from '@testing-library/react';
import { createElement, useRef, useState, act } from 'react';

import { ConversationProvider, useConversationForm } from '../../src';

const GRANT: InteractionClientGrant = {
  interaction_id: 'int-1',
  ws_url: 'wss://interactions.test/ws/int-1',
  temp_api_key: 'temp-key',
  expires_at: '2026-12-03T12:00:00Z',
};

function Signup({ hint, error }: { hint: string; error: string }) {
  const ref = useRef<HTMLFormElement>(null);
  useConversationForm(ref, {
    name: 'signup',
    fields: { email: { description: hint } },
    errors: () => ({ email: error }),
  });
  return createElement(
    'form',
    { ref },
    createElement('label', { htmlFor: 'email' }, 'Email'),
    createElement('input', { id: 'email', name: 'email', type: 'email' })
  );
}

describe('useConversationForm', () => {
  it('connects the form while mounted, follows the latest overrides and errors, and disconnects on unmount', async () => {
    const voice = new BrowserConversation({ get_grant: async () => GRANT });
    let setHint: (hint: string) => void = () => {};
    let setError: (error: string) => void = () => {};
    function App() {
      const [hint, set] = useState('Work email');
      const [error, setErr] = useState('');
      setHint = set;
      setError = setErr;
      return createElement(ConversationProvider, { value: voice }, createElement(Signup, { hint, error }));
    }
    const view = render(createElement(App));
    expect(voice.forms.get('signup')).toBeDefined();
    expect(JSON.parse(voice.appState.get('form.signup') ?? 'null')).toEqual({
      fields: [{ name: 'email', label: 'Email', type: 'email', description: 'Work email', value: '' }],
    });

    // A render updates the app state, with no change of the page.
    act(() => setHint('Any email'));
    expect(JSON.parse(voice.appState.get('form.signup') ?? 'null').fields[0].description).toBe('Any email');
    act(() => setError('The email is taken'));
    expect(JSON.parse(voice.appState.get('form.signup') ?? 'null').fields[0].error).toBe('The email is taken');

    view.unmount();
    expect(voice.forms.size).toBe(0);
    expect(voice.appState.get('form.signup')).toBeNull();
  });

  it('throws without a conversation', () => {
    function Bare() {
      const ref = useRef<HTMLFormElement>(null);
      useConversationForm(ref);
      return createElement('form', { ref });
    }
    jest.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(createElement(Bare))).toThrow(/needs a conversation/);
  });
});

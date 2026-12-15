import { BrowserConversation, defineForm, type InteractionClientGrant, type OmnioFormSchema } from '@soniox/client';
import { act, render } from '@testing-library/react';
import { createElement } from 'react';

import { ConversationProvider, useOmnioAction, useOmnioForm } from '../../src';

const GRANT: InteractionClientGrant = {
  interaction_id: 'int-1',
  ws_url: 'wss://interactions.test/ws/int-1',
  temp_api_key: 'temp-key',
  expires_at: '2026-12-03T12:00:00Z',
};

type Internals = { lookupToolHandler(name: string): ((args: unknown) => unknown) | undefined };

describe('useOmnioForm and useOmnioAction', () => {
  it('follows a schema that changes from render to render, and keeps the values', async () => {
    const voice = new BrowserConversation({ get_grant: async () => GRANT });
    const schema = (company: boolean): OmnioFormSchema =>
      defineForm({
        name: 'signup',
        fields: {
          email: { label: 'Email', type: 'email', required: true },
          ...(company && { company: { label: 'Company', required: true } }),
        },
      });
    let form: ReturnType<typeof useOmnioForm>['form'] = null;
    function Signup({ company }: { company: boolean }) {
      form = useOmnioForm(schema(company), { initial: { email: 'a@b.si' } }).form;
      return null;
    }
    const tree = (company: boolean) =>
      createElement(ConversationProvider, { value: voice }, createElement(Signup, { company }));
    const view = render(tree(false));
    const look = () => (voice as unknown as Internals).lookupToolHandler('omnio_look')?.({ target: 'signup' });
    await expect(look()).resolves.toMatchObject({ fields: { email: expect.any(String) } });
    expect(JSON.stringify(await look())).not.toContain('Company');

    view.rerender(tree(true));
    expect(JSON.stringify(await look())).toContain('Company');
    expect(form!.values).toEqual({ email: 'a@b.si' });
    expect(form!.missing()).toEqual(['company']);
    view.unmount();
    voice.dispose();
  });

  it('follows the description, arguments and confirm of the latest render', async () => {
    const voice = new BrowserConversation({ get_grant: async () => GRANT });
    function Cart({ step }: { step: number }) {
      useOmnioAction({
        name: 'confirm_step',
        description: `Confirms step ${step}.`,
        params: { step: { type: 'integer', enum: [step] } },
        required: ['step'],
        ...(step === 3 && { confirm: 'Submit the claim?' }),
        run: ({ step: s }) => `confirmed ${String(s)}`,
      });
      return null;
    }
    const tree = (step: number) => createElement(ConversationProvider, { value: voice }, createElement(Cart, { step }));
    const view = render(tree(1));
    const actions = () => JSON.parse(voice.appState.get('actions') ?? 'null') as { available: string[] };
    expect(actions().available).toEqual(['confirm_step(step: 1)']);
    view.rerender(tree(3));
    expect(actions().available).toEqual(['confirm_step(step: 3)']);
    const act_ = (args: unknown) => (voice as unknown as Internals).lookupToolHandler('omnio_act')?.(args);
    await expect(act_({ target: 'confirm_step', args: { step: 3 } })).rejects.toThrow('needs the user');
    await act(async () => {
      await expect(act_({ target: 'confirm_step', args: { step: 3 }, confirmed: true })).resolves.toBe('confirmed 3');
    });
    view.unmount();
    voice.dispose();
  });
});

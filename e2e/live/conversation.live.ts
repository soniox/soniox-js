import { expect, test, type Page } from '@playwright/test';

import { log, pageErrors, snapshot, startConversation, waitForStatus } from '../lib/harness';

/**
 * The live tier: real conversations with Omnio, from a real browser, with the key in SONIOX_API_KEY. The test speaks
 * a question into the microphone (TTS audio, played through the SDK's microphone path), and checks that Omnio heard
 * it, answered, and that the SDK played the answer to the end. See e2e/README.md.
 */
test.skip(!process.env.SONIOX_API_KEY, 'set SONIOX_API_KEY to run the live tier');

type Item = { kind: string; text: string | null; state: string | null };
const transcript = (page: Page): Promise<Item[]> => page.evaluate(() => (window as any).h.transcript());

const CASES = [
  { name: 'over a WebSocket, at the default context rate', cfg: {} },
  // A Bluetooth headset in call mode, which once made the microphone worklet send audio at the wrong rate.
  { name: 'over a WebSocket, at 8 kHz', cfg: { contextRate: 8000 } },
  { name: 'over WebRTC', cfg: { transport: 'webrtc', options: { webrtc: true } } },
] as const;

for (const { name, cfg } of CASES) {
  test(`talks with Omnio ${name}`, async ({ page }) => {
    await startConversation(page, { mic: 'speech', grantUrl: '/live/grant', ...cfg });
    await page.evaluate(() => (window as any).h.say('What is seven plus five?'));

    // Omnio heard the question ...
    await expect
      .poll(
        async () =>
          (await transcript(page))
            .filter((i) => i.kind === 'user_input')
            .map((i) => i.text)
            .join(' '),
        {
          timeout: 20_000,
        }
      )
      .toMatch(/seven plus five|7 ?\+ ?5/i);
    // ... answered it, and the SDK played the answer to the end.
    await expect
      .poll(
        async () => (await transcript(page)).find((i) => i.kind === 'agent_output' && i.state === 'done')?.text ?? '',
        { timeout: 30_000 }
      )
      .toMatch(/\b12\b|twelve/i);

    expect((await snapshot(page)).connection_health).toBe('ok');
    await page.evaluate(() => (window as any).h.conversation.stop());
    await waitForStatus(page, 'ended');
    expect((await snapshot(page)).end).toMatchObject({ cause: 'server', reason: 'client_stop' });
    const errors = (await log(page)).filter((e) => e.type === 'error');
    expect(errors).toEqual([]);
    expect(await pageErrors(page)).toEqual([]);
  });
}

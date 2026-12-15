import { expect, test } from '@playwright/test';

import {
  grantIds,
  pageErrors,
  receivedAudio,
  session,
  snapshot,
  startConversation,
  waitForAudio,
} from '../lib/harness';
import { amplitudeAt, between, dominantFrequency } from '../lib/signal';

/**
 * The microphone path in a real browser: the SDK's worklet resamples the context's audio to the server's 16 kHz.
 * The context rates are the ones real devices run: the browser's default (44.1 or 48 kHz), a Bluetooth headset in
 * call mode (8 or 16 kHz), and others. The rate of the server's audio must match the wall clock, and the tone
 * must keep its pitch: a wrong rate shows as a shifted pitch and too few or too many samples per second.
 */
const RATES: (number | null)[] = [null, 8000, 16000, 22050, 44100, 48000];
const MIC_HZ = 440;
const SECONDS = 3;

for (const rate of RATES) {
  test(`streams the microphone at 16 kHz from a ${rate ?? 'default'} Hz context`, async ({ page, request }) => {
    await startConversation(page, { contextRate: rate, micHz: MIC_HZ });
    const [id] = await grantIds(page);
    await waitForAudio(request, id!, SECONDS);
    await page.evaluate(() => (window as any).h.conversation.stop());

    const summary = await session(request, id!);
    expect(summary.protocols).toEqual(['soniox-api-key', 'e2e-temp-key']);

    // Samples per second of wall clock, over the chunks after the first.
    const { audio } = summary;
    expect(audio.length).toBeGreaterThan(20);
    const samples = audio.slice(1).reduce((n, a) => n + a.bytes / 2, 0);
    const seconds = (audio.at(-1)!.at - audio[0]!.at) / 1000;
    expect(samples / seconds).toBeGreaterThan(16000 * 0.95);
    expect(samples / seconds).toBeLessThan(16000 * 1.05);

    const y = await receivedAudio(request, id!);
    const steady = between(y, 16000, 0.5, SECONDS - 0.5);
    expect(dominantFrequency(steady, 16000)).toBeGreaterThan(MIC_HZ * 0.98);
    expect(dominantFrequency(steady, 16000)).toBeLessThan(MIC_HZ * 1.02);
    // The mic's tone has amplitude 0.3.
    expect(amplitudeAt(steady, MIC_HZ, 16000)).toBeGreaterThan(0.3 * 0.9);
    expect(amplitudeAt(steady, MIC_HZ, 16000)).toBeLessThan(0.3 * 1.1);
    expect(await pageErrors(page)).toEqual([]);
  });
}

test('streams the microphone from an AudioContext that the SDK creates', async ({ page, request }) => {
  await startConversation(page, { sdkContext: true, micHz: MIC_HZ });
  const [id] = await grantIds(page);
  await waitForAudio(request, id!, 1.5);
  const y = await receivedAudio(request, id!);
  expect(dominantFrequency(between(y, 16000, 0.5, 1.5), 16000)).toBeCloseTo(MIC_HZ, -1);
  expect(await snapshot(page)).toMatchObject({ status: 'live', microphone_status: 'on', audio_running: true });
});

test('goes on by text with microphone_fallback text when the user denies the microphone', async ({ page, request }) => {
  await startConversation(page, { mic: 'deny', options: { microphone_fallback: 'text' } });
  expect(await snapshot(page)).toMatchObject({
    status: 'live',
    microphone_status: 'blocked',
    microphone_error: expect.stringContaining('AudioPermissionError'),
  });
  // The conversation keeps streaming audio: silence at the pace of a microphone.
  const [id] = await grantIds(page);
  await waitForAudio(request, id!, 0.5);
  const y = await receivedAudio(request, id!);
  expect(y.every((v) => v === 0)).toBe(true);
});

test('loads its worklets on a page whose CSP refuses blob: URLs', async ({ page, request }) => {
  await startConversation(page, { micHz: MIC_HZ }, '?csp=no-blob');
  const [id] = await grantIds(page);
  await waitForAudio(request, id!, 0.5);
});

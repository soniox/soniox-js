import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  grantIds,
  pageErrors,
  playedOutput,
  positions,
  sendAgentTone,
  sendToClient,
  session,
  startConversation,
} from '../lib/harness';
import { amplitudeAt, between, dominantFrequency, firstSound, lastSound, rms } from '../lib/signal';

/**
 * Omnio's audio path in a real browser: the server sends 24 kHz PCM, the SDK's player worklet resamples it to the
 * context's rate and reports, with `position` messages, how much of each output has played. The page records
 * what the SDK sends to the speakers.
 */
const RATES: (number | null)[] = [null, 8000, 16000, 22050, 44100, 48000];

/** Starts a conversation, sends one output of a tone, and waits until the client reports it played to the end. */
async function playTone(
  page: Page,
  request: APIRequestContext,
  contextRate: number | null,
  tone: { hz: number; seconds: number; amplitude?: number }
) {
  await startConversation(page, { contextRate, mic: 'tone', micHz: 300, record: true });
  const [id] = await grantIds(page);
  await sendAgentTone(request, id!, { index: 0, ...tone });
  await expect
    .poll(async () => positions(await session(request, id!), 0).some((p) => p.done), { timeout: 15_000 })
    .toBe(true);
  // One render quantum after the end reaches the recorder.
  await page.waitForTimeout(200);
  return { id: id!, summary: await session(request, id!), output: await playedOutput(page) };
}

for (const rate of RATES) {
  test(`plays Omnio's audio at its pitch and length in a ${rate ?? 'default'} Hz context`, async ({
    page,
    request,
  }) => {
    const { summary, output } = await playTone(page, request, rate, { hz: 1000, seconds: 1 });

    // The client reports the whole output, and then that it is done.
    const reports = positions(summary, 0);
    expect(reports.at(-1)).toMatchObject({ done: true });
    expect(reports.at(-1)!.played_s).toBeCloseTo(1, 2);
    // The reports advance with the wall clock: played_s per second of arrival time is 1.
    const timed = summary.json.filter((j) => j.message.type === 'position' && !j.message.done);
    if (timed.length >= 3) {
      const first = timed[0]!;
      const last = timed.at(-1)!;
      const slope =
        ((last.message.played_s as number) - (first.message.played_s as number)) / ((last.at - first.at) / 1000);
      expect(slope).toBeGreaterThan(0.85);
      expect(slope).toBeLessThan(1.15);
    }

    // What reached the speakers: 1 s of a 1 kHz tone at amplitude 0.5.
    const { rate: contextRate, samples } = output;
    const start = firstSound(samples);
    const end = lastSound(samples);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(Math.abs((end - start) / contextRate - 1)).toBeLessThan(0.01);
    const steady = between(samples, contextRate, start / contextRate + 0.1, end / contextRate - 0.1);
    expect(dominantFrequency(steady, contextRate)).toBeCloseTo(1000, -1);
    expect(amplitudeAt(steady, 1000, contextRate)).toBeGreaterThan(0.5 * 0.94);
    expect(amplitudeAt(steady, 1000, contextRate)).toBeLessThan(0.5 * 1.06);
    expect(await pageErrors(page)).toEqual([]);
  });
}

for (const [rate, hz] of [
  [8000, 6000],
  [16000, 10000],
] as const) {
  test(`removes Omnio's audio above the Nyquist rate of a ${rate} Hz context instead of folding it`, async ({
    page,
    request,
  }) => {
    // Without its filter, the player folded this tone down to (rate - hz) Hz at almost full level.
    const { output } = await playTone(page, request, rate, { hz, seconds: 1 });
    const { rate: contextRate, samples } = output;
    // The tone is silent here, so look where it would sound: 0.3 s preroll on, for a second.
    const sounding = between(samples, contextRate, 0.5, 1.0);
    expect(sounding.length).toBe(contextRate / 2);
    expect(rms(sounding)).toBeLessThan(0.5 * 0.01);
  });
}

test('fades out and reports an output that the server cancels while it plays', async ({ page, request }) => {
  await startConversation(page, { mic: 'tone', micHz: 300, record: true });
  const [id] = await grantIds(page);
  await sendAgentTone(request, id!, { index: 0, hz: 1000, seconds: 5, end: false });
  // Let it play for a while.
  await expect
    .poll(async () => positions(await session(request, id!), 0).at(-1)?.played_s ?? 0, { timeout: 10_000 })
    .toBeGreaterThan(0.7);
  await sendToClient(request, id!, { type: 'agent_output_cancel', output_index: 0, cause: 'user' });
  await expect
    .poll(async () => positions(await session(request, id!), 0).some((p) => p.done), { timeout: 5_000 })
    .toBe(true);
  await page.waitForTimeout(300);

  const final = positions(await session(request, id!), 0).at(-1)!;
  expect(final.played_s).toBeGreaterThan(0.7);
  expect(final.played_s).toBeLessThan(3);
  // The speakers went quiet where the client says the output stopped, within the fade (0.1 s) and a little.
  const { rate, samples } = await playedOutput(page);
  const sounded = (lastSound(samples) - firstSound(samples)) / rate;
  expect(Math.abs(sounded - final.played_s)).toBeLessThan(0.15);
});

test('keeps reporting positions while the speaker is muted, and plays silence', async ({ page, request }) => {
  await startConversation(page, { mic: 'tone', micHz: 300, record: true, options: { speaker_muted: true } });
  const [id] = await grantIds(page);
  await sendAgentTone(request, id!, { index: 0, hz: 1000, seconds: 1 });
  await expect
    .poll(async () => positions(await session(request, id!), 0).some((p) => p.done), { timeout: 10_000 })
    .toBe(true);
  expect(positions(await session(request, id!), 0).at(-1)!.played_s).toBeCloseTo(1, 2);
  const { rate, samples } = await playedOutput(page);
  // Silence for as long as the output played, not just a short recording.
  expect(samples.length / rate).toBeGreaterThan(1);
  expect(firstSound(samples)).toBe(-1);
});

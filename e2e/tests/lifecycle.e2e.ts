import { expect, test } from '@playwright/test';

import {
  grantIds,
  log,
  pageErrors,
  receivedAudio,
  sendToClient,
  session,
  snapshot,
  startConversation,
  waitForAudio,
  waitForStatus,
} from '../lib/harness';
import { amplitudeAt, between } from '../lib/signal';

/** Things that happen to a live conversation from outside: the tab, the network, the audio device, the server. */

/**
 * `stop_on_page_hide` (default true) documents: "The server ends the interaction with the reason `client_stop`,
 * and not `client_disconnect`." The handler sends `stop` on `pagehide`, but the browser closes the socket with 1001
 * while it unloads the page, and the message does not always leave first.
 */
for (const how of ['navigates away', 'closes the tab'] as const) {
  test(`sends stop when the user ${how}`, async ({ browser, request, browserName }) => {
    // KNOWN BUG: Firefox often closes the socket before stop leaves, so the server sees a 1001 close and ends the
    // interaction with client_disconnect. The test makes three tries in Firefox, so that it fails steadily. Remove
    // the mark when Firefox delivers stop.
    test.fail(browserName === 'firefox', 'Firefox closes the socket before stop leaves');
    for (let attempt = 0; attempt < (browserName === 'firefox' ? 3 : 1); attempt++) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await startConversation(page);
      const [id] = await grantIds(page);
      if (how === 'navigates away') await page.goto('about:blank');
      // Not runBeforeUnload: true. In WebKit it leaves the page open, so pagehide never fires.
      else await page.close();
      await expect.poll(async () => (await session(request, id!)).closed, { timeout: 5_000 }).not.toBeNull();
      const summary = await session(request, id!);
      expect(summary.json.map((j) => j.message.type)).toContain('stop');
      expect(summary.closed!.code).toBe(1000);
      await context.close();
    }
  });
}

test('reports the connection as interrupted while the browser is offline, and ok after the next message', async ({
  page,
  request,
  context,
}) => {
  await startConversation(page);
  const [id] = await grantIds(page);
  expect((await snapshot(page)).connection_health).toBe('ok');

  await context.setOffline(true);
  await expect.poll(async () => (await snapshot(page)).connection_health).toBe('interrupted');
  await context.setOffline(false);
  // Back online, the connection counts as interrupted until the server shows that it still hears the client.
  await page.waitForTimeout(500);
  expect((await snapshot(page)).connection_health).toBe('interrupted');
  await sendToClient(request, id!, { type: 'e2e_ping' });
  await expect.poll(async () => (await snapshot(page)).connection_health).toBe('ok');
  expect((await snapshot(page)).status).toBe('live');
});

test('resumes the interaction after the server drops the connection', async ({ page, request }) => {
  await startConversation(page, { options: { resume_on_connection_lost: { attempts: 2, delay_ms: 200 } } });
  const [first] = await grantIds(page);
  await waitForAudio(request, first!, 0.5);

  expect((await request.post(`/sessions/${first}/drop`)).ok()).toBe(true);
  await expect.poll(async () => (await grantIds(page)).length, { timeout: 10_000 }).toBe(2);
  await waitForStatus(page, 'live');

  const grants = await page.evaluate(() => (window as any).h.grants);
  expect(grants[1].resume_interaction_id).toBe(first);
  const second = grants[1].interaction_id as string;
  // The microphone goes on into the new connection.
  await waitForAudio(request, second, 1);
  const y = await receivedAudio(request, second);
  expect(amplitudeAt(between(y, 16000, 0.2, 0.9), 440, 16000)).toBeGreaterThan(0.25);
  const statuses = (await log(page)).filter((e) => e.type === 'snapshot').map((e) => e.status);
  expect(statuses).toContain('resuming');
  expect(await pageErrors(page)).toEqual([]);
});

test('reports a suspended AudioContext, and streams the microphone again once it runs', async ({ page, request }) => {
  // What Safari on iOS does during a phone call, and other browsers when the OS takes the audio device.
  await startConversation(page);
  const [id] = await grantIds(page);
  await waitForAudio(request, id!, 0.5);

  await page.evaluate(() => (window as any).h.context.suspend());
  await expect.poll(async () => (await snapshot(page)).audio_running).toBe(false);
  expect((await snapshot(page)).status).toBe('live');
  const during = (await session(request, id!)).pcm_bytes;
  await page.waitForTimeout(1000);
  // Nothing renders, so the microphone sends nothing.
  expect((await session(request, id!)).pcm_bytes - during).toBeLessThan(32000 * 0.1);

  await page.evaluate(() => (window as any).h.context.resume());
  await expect.poll(async () => (await snapshot(page)).audio_running).toBe(true);
  const after = (await session(request, id!)).pcm_bytes;
  await expect.poll(async () => (await session(request, id!)).pcm_bytes - after).toBeGreaterThan(32000 * 0.5);
});

test('keeps the audio going when the browser ends the microphone track mid-call (a headset unplugged)', async ({
  page,
  request,
}) => {
  // The SDK never lets the interaction's audio stop while it is live: a muted microphone streams zeros, and a text
  // only conversation streams silence at a microphone's pace. Chromium renders an ended track's source as silence;
  // Firefox renders it as no input at all, which the microphone worklet now also streams as silence. Before, it
  // posted nothing in Firefox.
  //
  // What the snapshot should say is not decided: `microphone_status` documents `'on'` as "the conversation has
  // opened a microphone stream", and the SDK opens the microphone again only when the user grants the permission
  // again. The test pins today's answer ('on', no event) so that a change is a decision, not an accident.
  await startConversation(page);
  const [id] = await grantIds(page);
  await waitForAudio(request, id!, 0.5);

  // A device that goes away ends its track: readyState 'ended', and an 'ended' event (stop() fires none).
  await page.evaluate(() => {
    const { track } = (window as any).h.mic;
    track.stop();
    track.dispatchEvent(new Event('ended'));
  });
  const before = (await session(request, id!)).pcm_bytes;
  await page.waitForTimeout(1500);
  const after = await session(request, id!);
  const tail = (await receivedAudio(request, id!)).subarray(before / 2 + 8000);
  const observed = {
    snapshot: await snapshot(page),
    audio_s_after_end: (after.pcm_bytes - before) / 32000,
    audio_silent: tail.every((v) => v === 0),
    events: (await log(page)).filter((e) => e.type !== 'snapshot' && e.type !== 'getUserMedia').map((e) => e.type),
  };
  test.info().annotations.push({ type: 'observed', description: JSON.stringify(observed) });

  // What holds today: the conversation stays live and streams silence at the microphone's pace ...
  expect(observed.snapshot.status).toBe('live');
  expect(observed.audio_s_after_end).toBeGreaterThan(1);
  expect(observed.audio_silent).toBe(true);
  // ... and still says the microphone is on, with no event for the application.
  expect(observed.snapshot.microphone_status).toBe('on');
  expect(await pageErrors(page)).toEqual([]);
});

import { expect, type APIRequestContext, type Page } from '@playwright/test';

export type HarnessConfig = {
  contextRate?: number | null;
  sdkContext?: boolean;
  /** Record what the SDK sends to the speakers, for {@link playedOutput}. Needs the WebSocket transport. */
  record?: boolean;
  mic?: 'tone' | 'speech' | 'deny' | 'none';
  micHz?: number;
  micRate?: number | null;
  options?: Record<string, unknown>;
  ready?: Record<string, unknown>;
  grantUrl?: string;
  transport?: 'websocket' | 'webrtc';
};

export type Snapshot = {
  status: string;
  microphone_status: string;
  microphone_error: string | null;
  audio_running: boolean;
  connection_health: string | null;
  end: { cause: string; reason: string | null } | null;
};

export type LogEntry = { t: number; type: string; [key: string]: unknown };

export type SessionSummary = {
  id: string;
  connections: number;
  protocols: string[];
  connected: boolean;
  json: { at: number; message: { type: string; [key: string]: unknown } }[];
  pcm_bytes: number;
  audio: { at: number; bytes: number }[];
  closed: { code: number; reason: string } | null;
};

/**
 * Opens the harness page, configures it, and clicks start. Resolves once the conversation is live and, with
 * `record`, the page records the output.
 */
export async function startConversation(page: Page, cfg: HarnessConfig = {}, query = ''): Promise<void> {
  if (cfg.record && (cfg.sdkContext || cfg.transport === 'webrtc')) {
    throw new Error('record needs the page’s AudioContext and the WebSocket transport');
  }
  await page.goto(`/${query}`);
  await page.waitForFunction(() => (window as any).h?.ready === true);
  await page.evaluate((c) => (window as any).h.configure(c), cfg);
  await page.click('#start');
  await waitForStatus(page, 'live');
  if (cfg.record) {
    await page.waitForFunction(() => (window as any).h.output.ready || (window as any).h.output.error !== null);
    const error = await page.evaluate(() => (window as any).h.output.error as string | null);
    if (error !== null) throw new Error(`the page cannot record the output: ${error}`);
  }
}

export async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => (window as any).h.snapshot());
}

export async function log(page: Page): Promise<LogEntry[]> {
  return page.evaluate(() => (window as any).h.log);
}

export async function pageErrors(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as any).h.errors);
}

export async function waitForStatus(page: Page, status: string, timeout = 15_000): Promise<void> {
  try {
    await page.waitForFunction((s) => (window as any).h.snapshot()?.status === s, status, { timeout });
  } catch (error) {
    throw new Error(
      `status did not become ${status}; log: ${JSON.stringify(await log(page))}; errors: ${JSON.stringify(await pageErrors(page))}`,
      { cause: error }
    );
  }
}

/** The ids of the interactions that the page got grants for, in order. */
export async function grantIds(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as any).h.grants.map((g: { interaction_id: string }) => g.interaction_id));
}

export async function session(request: APIRequestContext, id: string): Promise<SessionSummary> {
  const response = await request.get(`/sessions/${id}`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as SessionSummary;
}

/**
 * Waits until the server has received `seconds` of the user's audio at 16 kHz. Audio starts when the browser has
 * started the audio device, which on a cold browser under load takes a second or more after the conversation is
 * live, so tests wait for audio instead of for a fixed time.
 */
export async function waitForAudio(request: APIRequestContext, id: string, seconds: number, timeout = 15_000) {
  await expect
    .poll(async () => (await session(request, id)).pcm_bytes / 32000, { timeout, intervals: [100] })
    .toBeGreaterThanOrEqual(seconds);
}

/** The user's audio that the server received, as samples in [-1, 1). */
export async function receivedAudio(request: APIRequestContext, id: string): Promise<Float32Array> {
  const bytes = await (await request.get(`/sessions/${id}/pcm`)).body();
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2));
  return Float32Array.from(pcm, (v) => v / 0x8000);
}

export async function sendAgentTone(
  request: APIRequestContext,
  id: string,
  tone: { index: number; hz: number; seconds: number; amplitude?: number; end?: boolean }
): Promise<void> {
  expect((await request.post(`/sessions/${id}/agent-tone`, { data: tone })).ok()).toBe(true);
}

export async function sendToClient(request: APIRequestContext, id: string, message: object): Promise<void> {
  expect((await request.post(`/sessions/${id}/send`, { data: { message } })).ok()).toBe(true);
}

/**
 * What the SDK played to the speakers, at the context's rate. Needs `record`. The recorder takes every render
 * quantum, silence included, so the recording is never empty.
 */
export async function playedOutput(page: Page): Promise<{ rate: number; samples: Float32Array }> {
  const { rate, base64 } = await page.evaluate(() => (window as any).h.takeOutput());
  const bytes = Buffer.from(base64 as string, 'base64');
  const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  expect(samples.length, 'the page recorded nothing').toBeGreaterThan(0);
  return { rate: rate as number, samples };
}

/** The `position` messages the client sent for an output. */
export function positions(summary: SessionSummary, index: number) {
  return summary.json
    .map((j) => j.message)
    .filter((m) => m.type === 'position' && m.output_index === index) as unknown as {
    played_s: number;
    done: boolean;
  }[];
}

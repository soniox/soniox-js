/**
 * Notices that the WebSocket of a conversation may no longer reach the server, before the browser reports it.
 *
 * When the device changes networks, the browser can keep a dead WebSocket open for a long time, without a `close` or
 * `error` event, and JavaScript cannot see the pings of the server.
 */

import type { InteractionSession } from '@soniox/core';

/** The time for which the connection takes none of the waiting data, after which it counts as interrupted. */
const STALL_MS = 2000;
const TICK_MS = 1000;

/**
 * Watches the WebSocket connection of a session, and reports it as interrupted in two cases:
 *
 * - The browser goes offline, or comes back online, until the server sends a message.
 * - The connection holds data to send, and takes none of it for {@link STALL_MS}, until it takes some, or the server
 *   sends a message.
 *
 * Neither proves that the connection is lost, so the watch only reports. It never closes the connection.
 *
 * @returns The function that stops the watch.
 */
export function watchConnection(session: InteractionSession): () => void {
  let wentOffline = false;
  let awaitingMessage = false;
  let mostTaken = 0;
  let stalledMs = 0;
  let lastTick = Date.now();

  const report = (): void => session.reportHealth(awaitingMessage || stalledMs >= STALL_MS ? 'interrupted' : 'ok');
  const onOffline = (): void => {
    wentOffline = true;
    awaitingMessage = true;
    report();
  };
  const onOnline = (): void => {
    if (!wentOffline) return;
    wentOffline = false;
    // A message that arrived meanwhile may have been on its way since before the outage.
    awaitingMessage = true;
    report();
  };
  const onMessage = (): void => {
    awaitingMessage = false;
    stalledMs = 0;
    report();
  };
  const tick = setInterval(() => {
    const now = Date.now();
    // A device that slept, or a throttled tab, must not count the gap as a stall.
    const elapsed = Math.min(now - lastTick, 2 * TICK_MS);
    lastTick = now;
    const { sent_bytes, buffered_bytes } = session.outgoing;
    const taken = sent_bytes - buffered_bytes;
    if (buffered_bytes === 0 || taken > mostTaken) {
      mostTaken = taken;
      stalledMs = 0;
    } else {
      stalledMs += elapsed;
    }
    report();
  }, TICK_MS);

  const onWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function';
  session.on('message', onMessage);
  session.on('unknown', onMessage);
  if (onWindow) {
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
  }
  return () => {
    clearInterval(tick);
    session.off('message', onMessage);
    session.off('unknown', onMessage);
    if (onWindow) {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    }
  };
}

/** Returns whether the browser reports that it has no network. */
function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false && typeof window !== 'undefined';
}

/**
 * Waits until the browser is online. If it was offline, also waits `settle_ms` after the `online` event, for the new
 * network to carry traffic.
 *
 * @returns `false` if the browser is still offline after `timeout_ms`, or the signal aborts.
 */
export function waitUntilOnline(signal: AbortSignal, settle_ms: number, timeout_ms: number): Promise<boolean> {
  if (!isOffline()) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const done = (online: boolean): void => {
      clearTimeout(timer);
      if (settleTimer) clearTimeout(settleTimer);
      window.removeEventListener('online', onOnline);
      signal.removeEventListener('abort', onAbort);
      resolve(online);
    };
    const onOnline = (): void => {
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => done(true), settle_ms);
    };
    const onAbort = (): void => done(false);
    const timer = setTimeout(() => done(!isOffline()), timeout_ms);
    window.addEventListener('online', onOnline);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * AudioWorklet module loading from embedded sources
 */

import { AudioUnavailableError } from '../errors.js';

const loaded = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();
/** The last load queued on each context. */
const queues = new WeakMap<BaseAudioContext, Promise<void>>();

/**
 * Hold the loads into a context, later ones included, until `until` settles.
 *
 * @internal
 */
export function holdWorkletLoads(context: BaseAudioContext, until: Promise<void>): void {
  const previous = queues.get(context) ?? Promise.resolve();
  queues.set(
    context,
    previous.then(() => until).catch(() => {})
  );
}

/**
 * Load an AudioWorklet module into a context, once per context and processor name.
 *
 * Loads into one context run one at a time, after any hold of
 * {@link holdWorkletLoads}: WebKitGTK freezes the page when two `addModule()`
 * calls on a context overlap, or when the context starts during one.
 *
 * Without `url`, the module is loaded from a Blob URL made from `source`. If
 * the browser refuses the Blob URL, as Safari does in a cross-origin iframe,
 * the module is loaded from a `data:` URL of the same source. Pages with a
 * strict Content Security Policy need `blob:` or `data:` in `script-src` (and
 * `worker-src`) for that, or a `url` that serves the same file.
 *
 * @internal
 */
export function loadWorklet(context: BaseAudioContext, name: string, source: string, url?: string): Promise<void> {
  let byName = loaded.get(context);
  if (!byName) {
    byName = new Map();
    loaded.set(context, byName);
  }
  const existing = byName.get(name);
  if (existing) return existing;

  const promise = (queues.get(context) ?? Promise.resolve()).then(() => addModule(context, source, url));
  queues.set(
    context,
    promise.catch(() => {})
  );
  byName.set(name, promise);
  promise.catch(() => {
    // A failed load can be retried.
    if (byName.get(name) === promise) byName.delete(name);
  });
  return promise;
}

async function addModule(context: BaseAudioContext, source: string, url: string | undefined): Promise<void> {
  if (!context.audioWorklet) {
    throw new AudioUnavailableError('AudioWorklet is not available (it needs a secure context)');
  }
  if ((context as AudioContext).state === 'closed') {
    throw new AudioUnavailableError('The AudioContext is closed');
  }
  if (url !== undefined) {
    await context.audioWorklet.addModule(url);
    return;
  }
  const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  try {
    await context.audioWorklet.addModule(blobUrl);
  } catch (error) {
    // Safari refuses a Blob URL module in a cross-origin iframe, and loads a data: URL there. If that
    // fails too, the first error says more.
    try {
      await context.audioWorklet.addModule(dataUrl(source));
    } catch {
      throw error;
    }
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/** A `data:` URL of a JavaScript module, percent-encoded as UTF-8. */
function dataUrl(source: string): string {
  return `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`;
}

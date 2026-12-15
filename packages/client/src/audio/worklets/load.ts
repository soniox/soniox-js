/**
 * AudioWorklet module loading from embedded sources
 */

import { AudioUnavailableError } from '../errors.js';

const loaded = new WeakMap<BaseAudioContext, Map<string, Promise<void>>>();

/**
 * Load an AudioWorklet module into a context, once per context and processor name.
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

  const promise = addModule(context, source, url);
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

import type { AudioData } from '../types/realtime.js';

/**
 * View audio data as a Uint8Array, without copying.
 */
export function toUint8Array(data: AudioData): Uint8Array {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }

  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/**
 * Decode base64 text into bytes. Uses `atob`, which browsers and Node both provide.
 */
export function decodeBase64ToUint8Array(base64: string): Uint8Array {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

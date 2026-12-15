/**
 * Microphone stream acquisition shared by the microphone audio sources
 */

import { AudioDeviceError, AudioPermissionError, AudioUnavailableError } from './errors.js';

/**
 * Ask the browser for a microphone stream, with typed errors.
 *
 * @param constraints - `MediaTrackConstraints` for the audio track
 * @returns The microphone `MediaStream`. The caller owns it and stops its tracks.
 * @throws AudioUnavailableError if `getUserMedia` is not available or the stream cannot be opened
 * @throws AudioPermissionError if microphone access is denied
 * @throws AudioDeviceError if no microphone is found, or it is in use or not readable
 */
export async function acquireMicrophoneStream(constraints: MediaTrackConstraints): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new AudioUnavailableError('navigator.mediaDevices.getUserMedia is not available');
  }

  try {
    return await navigator.mediaDevices.getUserMedia({ audio: constraints });
  } catch (err) {
    if (err instanceof DOMException) {
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        throw new AudioPermissionError('Microphone access denied by user', err);
      }
      if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        throw new AudioDeviceError('No microphone found', err);
      }
      if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
        throw new AudioDeviceError('Microphone is already in use or not readable', err);
      }
    }
    throw new AudioUnavailableError(err instanceof Error ? err.message : 'Failed to access microphone', err);
  }
}

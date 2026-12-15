/**
 * The backend of the live tier: real grants from the Interactions API, and speech from the TTS API, with the key in
 * SONIOX_API_KEY. The mock server mounts it under /live when the key is set. See e2e/README.md.
 *
 *   POST /live/grant    body: { resume_interaction_id, initial_state, transport }   returns an InteractionClientGrant
 *   POST /live/speech   body: { text }      returns the speech as pcm_s16le at 24 kHz
 */
import type http from 'node:http';

import { SonioxNodeClient } from '@soniox/node';

const MODEL = process.env.SONIOX_E2E_MODEL ?? 'omnio-v1';
const VOICE = process.env.SONIOX_E2E_VOICE ?? 'Emma';
// The user's voice, from TTS: a different one, so that a transcript never mixes the two up.
const TTS_VOICE = process.env.SONIOX_E2E_TTS_VOICE ?? 'Adrian';
export const SPEECH_RATE = 24000;

const INSTRUCTIONS =
  'You are the test agent of an automated test of a browser SDK. The user asks short arithmetic questions. ' +
  'Answer with one short sentence that states the result as a numeral, for example: "The answer is 12."';

const speechCache = new Map<string, Buffer>();

export function liveBackend(apiKey: string) {
  const client = new SonioxNodeClient({ api_key: apiKey });

  return async function handle(
    path: string,
    body: Record<string, unknown>,
    res: http.ServerResponse
  ): Promise<boolean> {
    if (path === '/live/grant') {
      const { resume_interaction_id, initial_state, transport } = body as {
        resume_interaction_id?: string | null;
        initial_state?: Record<string, string | null>;
        transport?: 'websocket' | 'webrtc';
      };
      const grant = resume_interaction_id
        ? await client.interactions.resumeGrant(resume_interaction_id, { initial_state })
        : await client.interactions.createGrant({
            model: MODEL,
            voice: VOICE,
            instructions: INSTRUCTIONS,
            initial_state,
            ...(transport && { transport }),
          });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(grant));
      return true;
    }
    if (path === '/live/speech') {
      const text = String(body.text);
      let pcm = speechCache.get(text);
      if (!pcm) {
        const audio = await client.tts.generate({
          text,
          voice: TTS_VOICE,
          language: 'en',
          audio_format: 'pcm_s16le',
          sample_rate: SPEECH_RATE,
        });
        pcm = Buffer.from(audio);
        speechCache.set(text, pcm);
      }
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(pcm);
      return true;
    }
    return false;
  };
}

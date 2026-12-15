// Checks of the public types. `npm run typecheck` compiles this file; Jest does not type-check the tests.
import { connectConversation, PacedAudioSink } from '../../src/index.js';
import type { SonioxNodeClient } from '../../src/index.js';

declare const client: SonioxNodeClient;
const create = { type: 'create', model: 'omnio-v1', voice: 'Emma', instructions: 'Hi.' } as const;

void connectConversation(create, { playback: 'assume_heard' });
void connectConversation(create, { playback: 'none', log: true });
void connectConversation(create, { playback: new PacedAudioSink() });
void client.realtime.connectConversation(create, { playback: 'none' });

// @ts-expect-error playback is required
void connectConversation(create, {});
// @ts-expect-error not a playback choice
void connectConversation(create, { playback: 'speaker' });

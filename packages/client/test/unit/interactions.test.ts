import {
  INTERACTION_CLIENT_MESSAGE_TYPES,
  INTERACTION_SERVER_MESSAGE_TYPES,
  InteractionSession,
  MAX_AUDIO_MESSAGE_BYTES,
  isInteractionServerError,
  type InteractionClientMessage,
  type InteractionCreateMessage,
  type InteractionServerError,
  type InteractionServerMessage,
  type InteractionSessionEvents,
  type InteractionSessionOptions,
  type InteractionToolCallMessage,
  type InteractionToolResultOutcome,
  type InteractionTranscriptItem,
  type CreateInteractionResponse,
} from '@soniox/client';

describe('@soniox/client Interactions exports', () => {
  it('exports the session and its runtime values', () => {
    expect(typeof InteractionSession).toBe('function');
    expect(typeof InteractionSession.join).toBe('function');
    expect(MAX_AUDIO_MESSAGE_BYTES).toBe(64 * 1024);
    expect(typeof isInteractionServerError).toBe('function');
    expect(INTERACTION_CLIENT_MESSAGE_TYPES).toContain('tool_result');
    expect(INTERACTION_SERVER_MESSAGE_TYPES).toContain('interaction_ready');
  });

  it('exports the session types and the generated wire types', () => {
    const create: InteractionCreateMessage = {
      type: 'create',
      model: 'omnio-v1',
      voice: 'Emma',
      instructions: 'Be brief.',
    };
    const options: InteractionSessionOptions = { ready_timeout_ms: 5000 };
    const outcome: InteractionToolResultOutcome = { result: 'ok' };
    const onToolCall: InteractionSessionEvents['tool_call'] = (call: InteractionToolCallMessage) => call.call_id;
    const sent: InteractionClientMessage = create;
    const received: InteractionServerMessage['type'] = 'interaction_ready';
    const items: InteractionTranscriptItem[] = [];
    const grant: Pick<CreateInteractionResponse, 'ws_url' | 'temp_api_key'> = { ws_url: 'wss://x', temp_api_key: 'k' };
    const errorType = (error: InteractionServerError): string => error.raw.error_type;

    const session = InteractionSession.join(grant, options);
    session.on('tool_call', onToolCall);
    expect([sent.type, received, items.length, outcome, typeof errorType]).toEqual([
      'create',
      'interaction_ready',
      0,
      { result: 'ok' },
      'function',
    ]);
  });
});

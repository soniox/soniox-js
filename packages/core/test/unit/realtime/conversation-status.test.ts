import {
  conversationPhase,
  isConversationActive,
  isConversationStopping,
  canStartConversation,
  type ConversationStatus,
} from '@soniox/core';

const ALL: ConversationStatus[] = ['idle', 'connecting', 'live', 'resuming', 'stopping', 'ended'];

describe('interaction status helpers', () => {
  it('splits every status into active or over, and marks stopping as ending', () => {
    expect(ALL.filter(isConversationActive)).toEqual(['connecting', 'live', 'resuming', 'stopping']);
    expect(ALL.filter(canStartConversation)).toEqual(['idle', 'ended']);
    expect(ALL.filter(isConversationStopping)).toEqual(['stopping']);
  });

  it('returns the phase: the status, with the end split by its cause', () => {
    const end = (cause: 'server' | 'connection_lost' | 'closed' | 'error') => ({ cause, reason: null, message: null });
    expect(ALL.filter((s) => s !== 'ended').map((status) => conversationPhase({ status, end: null }))).toEqual([
      'idle',
      'connecting',
      'live',
      'resuming',
      'stopping',
    ]);
    expect(conversationPhase({ status: 'ended', end: end('error') })).toBe('failed');
    expect(conversationPhase({ status: 'ended', end: end('connection_lost') })).toBe('dropped');
    expect(conversationPhase({ status: 'ended', end: end('server') })).toBe('ended');
    expect(conversationPhase({ status: 'ended', end: end('closed') })).toBe('ended');
    expect(conversationPhase({ status: 'ended', end: null })).toBe('ended');
  });
});

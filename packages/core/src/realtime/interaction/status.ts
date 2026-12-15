import type { ConversationEndInfo, ConversationPhase, ConversationStatus } from '../../types/interaction-helpers.js';

/**
 * Returns the phase of a conversation for display: its status, with the `ended` state split into `failed`
 * (the cause `error`), `dropped` (the cause `connection_lost`) and `ended` (any other cause). The
 * application can key the labels of its status display on the phase.
 *
 * @param snapshot - The snapshot of the conversation, or any object with its `status` and `end`.
 */
export function conversationPhase(snapshot: {
  status: ConversationStatus;
  end: ConversationEndInfo | null;
}): ConversationPhase {
  if (snapshot.status !== 'ended') return snapshot.status;
  if (snapshot.end?.cause === 'error') return 'failed';
  if (snapshot.end?.cause === 'connection_lost') return 'dropped';
  return 'ended';
}

/**
 * Returns whether a conversation in the state `status` is under way. A conversation is under way in the
 * `connecting`, `live`, `resuming` and `stopping` states. In these states, the application cannot start
 * the conversation: {@link Conversation.start} rejects with a {@link StateError}.
 */
export function isConversationActive(status: ConversationStatus): boolean {
  return status === 'connecting' || status === 'live' || status === 'resuming' || status === 'stopping';
}

/**
 * Returns whether the application can start a conversation in the state `status`. The application can
 * start a conversation in the `idle` state, before the first start, and in the `ended` state, after an
 * end for any reason, a failure included.
 */
export function canStartConversation(status: ConversationStatus): boolean {
  return status === 'idle' || status === 'ended';
}

/**
 * Returns whether a conversation in the state `status` is stopping. In the `stopping` state, the
 * application has called `stop()`, and the conversation waits for
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended}.
 */
export function isConversationStopping(status: ConversationStatus): boolean {
  return status === 'stopping';
}

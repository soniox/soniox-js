import type { InteractionSessionEvents } from '../../types/interactions.js';
import type { InteractionSession } from '../interaction.js';

/**
 * The members of `InteractionSession` that the conversation uses. The conversation depends on the
 * session through this type alone, so that a rename in the session changes only this file.
 *
 * @internal
 */
export type SessionPort = Pick<
  InteractionSession,
  | 'state'
  | 'transport'
  | 'connect'
  | 'sendAudio'
  | 'sendUserText'
  | 'sendEvent'
  | 'sendState'
  | 'sendToolResult'
  | 'reportPosition'
  | 'stopAgentOutput'
  | 'stop'
  | 'close'
  | 'on'
  | 'off'
>;

/**
 * The handlers of the session events that the conversation listens to.
 *
 * @internal
 */
export type SessionHandlers = Pick<
  InteractionSessionEvents,
  'message' | 'sent' | 'interaction_ready' | 'interaction_ended' | 'agent_output_audio' | 'error'
>;

/**
 * Registers the handlers on a session.
 *
 * @returns The function that removes the handlers.
 * @internal
 */
export function listenToSession(session: SessionPort, h: SessionHandlers): () => void {
  session.on('message', h.message);
  session.on('sent', h.sent);
  session.on('interaction_ready', h.interaction_ready);
  session.on('interaction_ended', h.interaction_ended);
  session.on('agent_output_audio', h.agent_output_audio);
  session.on('error', h.error);
  return () => {
    session.off('message', h.message);
    session.off('sent', h.sent);
    session.off('interaction_ready', h.interaction_ready);
    session.off('interaction_ended', h.interaction_ended);
    session.off('agent_output_audio', h.agent_output_audio);
    session.off('error', h.error);
  };
}

/**
 * Returns whether the session is in a terminal state: `ended`, `error` or `cancelled`.
 *
 * @internal
 */
export function isSessionOver(session: SessionPort): boolean {
  return session.state === 'ended' || session.state === 'error' || session.state === 'cancelled';
}

/**
 * Calls a send function, and returns `false` when it throws. The send methods of the session throw a
 * `StateError` before the session is ready.
 *
 * @internal
 */
export function trySend(send: () => boolean): boolean {
  try {
    return send();
  } catch {
    return false;
  }
}

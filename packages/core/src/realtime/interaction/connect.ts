import type { InteractionClientGrant, ConversationConnectTarget } from '../../types/interaction-helpers.js';
import type { InteractionJoinGrant, InteractionSessionOptions } from '../../types/interactions.js';
import { InteractionSession } from '../interaction.js';

/**
 * Creates the connect target of a grant, for {@link Conversation.start} or {@link Conversation.resume}.
 *
 * The target holds a new session that joins the interaction of the grant, the
 * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#initial_state | initial_state}
 * of the grant, and whether the interaction resumes another one. The interaction resumes another one
 * when the grant has a `resumed_from` value.
 *
 * The session joins with the temporary API key of the grant. The `auth_transport` of `session_options`
 * selects how the session sends the key; without it, the session uses its default. In a browser, the
 * session resolves a relative `ws_url` against `location.href`. Outside a browser, `ws_url` must be
 * absolute.
 *
 * @param grant - The grant from the backend.
 * @param session_options - The options of the new session.
 * @returns The connect target, with a session that has not connected yet.
 * @throws {TypeError} If `ws_url` is relative and there is no `location` to resolve it against.
 *
 * @example
 * ```typescript
 * const conversation = new Conversation({ playback, tool_handlers });
 * conversation.on('ready', (ready) => forwardReady(ready));
 * await conversation.start(() => connectTargetFromGrant(grant, { auth_transport: 'headers' }));
 * ```
 */
export function connectTargetFromGrant(
  grant: InteractionJoinGrant & Partial<Pick<InteractionClientGrant, 'initial_state' | 'resumed_from'>>,
  session_options?: InteractionSessionOptions
): ConversationConnectTarget {
  return {
    session: InteractionSession.join(grant, session_options),
    initial_state: grant.initial_state,
    resumed: grant.resumed_from != null,
  };
}

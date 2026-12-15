import type {
  ConversationTranscriptAgentOutput,
  ConversationTranscriptItem,
  ConversationTranscriptToolCall,
  ConversationTranscriptToolResult,
} from '../../types/interaction-helpers.js';
import type { InteractionServerMessage } from '../../types/interactions.js';

/**
 * The transcript of a conversation, and the user's live speech. The reducer replaces the state on every
 * change, and never changes it in place.
 *
 * @internal
 */
export type TranscriptState = {
  readonly items: readonly ConversationTranscriptItem[];
  readonly hearing: { readonly final: string; readonly nonfinal: string };
  readonly next_id: number;
  /**
   * The connection of each item, by item id. Output indexes and call ids count anew on each connection,
   * so the reducer matches items by connection as well.
   */
  readonly connections: ReadonlyMap<number, number>;
};

/**
 * An action that changes the transcript: a server message, the end of the playback of an output, or the
 * end of a connection, which ends the user's live speech and the playback of its outputs.
 *
 * @internal
 */
export type TranscriptAction =
  | { type: 'server'; message: InteractionServerMessage }
  | { type: 'agent_finished'; output_index: number; how: 'played' | 'cancelled' }
  | { type: 'connection_gone' };

/**
 * The connection and the time of an action.
 *
 * @internal
 */
export type TranscriptContext = {
  connection: number;
  at: number;
};

type Item = ConversationTranscriptItem;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type Draft = DistributiveOmit<Item, 'id' | 'at'>;

const NO_HEARING = Object.freeze({ final: '', nonfinal: '' });

/**
 * The empty transcript, without live speech.
 *
 * @internal
 */
export const EMPTY_TRANSCRIPT: TranscriptState = Object.freeze({
  items: Object.freeze([]),
  hearing: NO_HEARING,
  next_id: 1,
  connections: new Map<number, number>(),
});

/** Inserts an item at the end, or at `index`, with the next id and the time of the action. */
function add(state: TranscriptState, ctx: TranscriptContext, item: Draft, index = state.items.length): TranscriptState {
  const full = Object.freeze({ ...item, id: state.next_id, at: ctx.at }) as Item;
  const items = [...state.items];
  items.splice(index, 0, full);
  const connections = new Map(state.connections);
  connections.set(full.id, ctx.connection);
  return { ...state, items: Object.freeze(items), next_id: state.next_id + 1, connections };
}

/** Removes the items with the given ids. */
function remove(state: TranscriptState, ids: readonly number[]): TranscriptState {
  if (ids.length === 0) return state;
  const connections = new Map(state.connections);
  for (const id of ids) connections.delete(id);
  return { ...state, items: Object.freeze(state.items.filter((item) => !ids.includes(item.id))), connections };
}

/**
 * Replaces the first item that matches with a changed copy. The function returns the same state when no
 * item matches, or when `change` returns `null`.
 */
function update<T extends Item>(
  state: TranscriptState,
  match: (item: Item) => item is T,
  change: (item: T) => Partial<T> | null
): TranscriptState {
  const index = state.items.findIndex(match);
  if (index < 0) return state;
  const changes = change(state.items[index] as T);
  if (!changes) return state;
  const next = [...state.items];
  next[index] = Object.freeze({ ...state.items[index], ...changes }) as Item;
  return { ...state, items: Object.freeze(next) };
}

function on(state: TranscriptState, connection: number) {
  return (item: Item) => state.connections.get(item.id) === connection;
}

const agentOf =
  (state: TranscriptState, connection: number, output_index: number) =>
  (item: Item): item is ConversationTranscriptAgentOutput =>
    item.type === 'agent_output' && item.output_index === output_index && on(state, connection)(item);

const callOf =
  (state: TranscriptState, connection: number, call_id: string) =>
  (item: Item): item is ConversationTranscriptToolCall =>
    item.type === 'tool_call' && item.call_id === call_id && on(state, connection)(item);

const resultOf =
  (state: TranscriptState, connection: number, call_id: string) =>
  (item: Item): item is ConversationTranscriptToolResult =>
    item.type === 'tool_result' && item.call_id === call_id && on(state, connection)(item);

function addCall(
  state: TranscriptState,
  ctx: TranscriptContext,
  call: { call_id: string; name: string; arguments: string }
): TranscriptState {
  if (state.items.some(callOf(state, ctx.connection, call.call_id))) return state;
  return add(state, ctx, { type: 'tool_call', call_id: call.call_id, name: call.name, arguments: call.arguments });
}

function setResult(
  state: TranscriptState,
  ctx: TranscriptContext,
  result: { call_id: string; output: string; status: ConversationTranscriptToolResult['status'] }
): TranscriptState {
  const match = resultOf(state, ctx.connection, result.call_id);
  if (state.items.some(match)) return update(state, match, () => ({ output: result.output, status: result.status }));
  return add(state, ctx, { type: 'tool_result', ...result });
}

function reduceServer(
  state: TranscriptState,
  ctx: TranscriptContext,
  message: InteractionServerMessage
): TranscriptState {
  const c = ctx.connection;
  switch (message.type) {
    case 'user_hearing':
      return { ...state, hearing: Object.freeze({ final: message.final, nonfinal: message.nonfinal }) };
    case 'user_input':
      return {
        ...add(state, ctx, { type: 'user_input', text: message.text, typed: message.typed }),
        hearing: NO_HEARING,
      };
    case 'event_recorded':
      return add(state, ctx, { type: 'event', content: message.content, source: message.source });
    case 'agent_output_start':
      if (state.items.some(agentOf(state, c, message.output_index))) return state;
      return add(state, ctx, {
        type: 'agent_output',
        text: '',
        output_index: message.output_index,
        state: 'speaking',
      });
    case 'agent_output_text':
      return update(state, agentOf(state, c, message.output_index), (item) => ({ text: item.text + message.text }));
    case 'agent_output_text_end':
      return update(state, agentOf(state, c, message.output_index), () => ({ text: message.text }));
    case 'agent_output_cancel': {
      // As in the transcript: the interruption right after the output the user talked over.
      if (message.cause !== 'user') return state;
      const index = state.items.findIndex(agentOf(state, c, message.output_index));
      if (index < 0 || state.items[index + 1]?.type === 'interruption') return state;
      return add(state, ctx, { type: 'interruption' }, index + 1);
    }
    case 'agent_output_heard': {
      const match = agentOf(state, c, message.output_index);
      const index = state.items.findIndex(match);
      if (index < 0) return state;
      if (message.text === '') {
        // The user heard none of it: the output goes, and with it its interruption.
        const next = state.items[index + 1];
        return remove(state, [state.items[index]!.id, ...(next?.type === 'interruption' ? [next.id] : [])]);
      }
      return update(state, match, () => ({ text: message.text, state: 'cancelled' as const }));
    }
    case 'tool_start':
    case 'tool_call':
      return addCall(state, ctx, message);
    case 'tool_cancel':
      if (state.items.some(resultOf(state, c, message.call_id))) return state;
      return setResult(state, ctx, { call_id: message.call_id, output: '', status: 'cancelled' });
    case 'tool_result':
      return setResult(state, ctx, { call_id: message.call_id, output: message.output, status: message.status });
    default:
      return state;
  }
}

/**
 * Returns the transcript after one action. The reducer matches items by connection, so the output
 * indexes and call ids of different connections never match each other.
 *
 * The reducer applies a server message as follows, and ignores every other message:
 *
 * - `user_hearing` replaces the user's live speech.
 * - `user_input` adds a user input item, and clears the user's live speech.
 * - `event_recorded` adds an event item.
 * - `agent_output_start` adds an output item in the `speaking` state, unless an item for the output
 *   exists.
 * - `agent_output_text` appends text to the output item, and `agent_output_text_end` replaces its text.
 * - `agent_output_cancel` with the cause `user` inserts an interruption item right after the output
 *   item, unless one is there.
 * - `agent_output_heard` with empty text removes the output item, and the interruption item right after
 *   it. With text, the message replaces the text of the output item, and sets its state to `cancelled`.
 * - `tool_start` and `tool_call` add a tool call item, unless an item for the call exists.
 * - `tool_cancel` adds a tool result item with the status `cancelled` and an empty output, unless the
 *   call has a result item.
 * - `tool_result` adds a tool result item, or replaces the output and the status of the existing one.
 *
 * The `agent_finished` action moves an output item in the `speaking` state to the `done` or `cancelled`
 * state. The `connection_gone` action moves every output item of the connection that is still in the
 * `speaking` state to the `cancelled` state, because its playback stopped with the connection, and clears
 * the user's live speech.
 *
 * @internal
 */
export function reduceTranscript(
  state: TranscriptState,
  action: TranscriptAction,
  ctx: TranscriptContext
): TranscriptState {
  switch (action.type) {
    case 'server':
      return reduceServer(state, ctx, action.message);
    case 'agent_finished':
      return update(state, agentOf(state, ctx.connection, action.output_index), (item) =>
        item.state === 'speaking'
          ? { state: action.how === 'played' ? ('done' as const) : ('cancelled' as const) }
          : null
      );
    case 'connection_gone': {
      const speaking = (item: Item) =>
        item.type === 'agent_output' && item.state === 'speaking' && on(state, ctx.connection)(item);
      const items = state.items.some(speaking)
        ? Object.freeze(
            state.items.map((item) => (speaking(item) ? Object.freeze({ ...item, state: 'cancelled' as const }) : item))
          )
        : state.items;
      if (items === state.items && state.hearing === NO_HEARING) return state;
      return { ...state, items, hearing: NO_HEARING };
    }
  }
}

/**
 * Finds the tool call item and the tool result item of a call on a connection.
 *
 * @internal
 */
export function findToolCall(
  state: TranscriptState,
  connection: number,
  call_id: string
): { call: ConversationTranscriptToolCall | undefined; result: ConversationTranscriptToolResult | undefined } {
  return {
    call: state.items.find(callOf(state, connection, call_id)),
    result: state.items.find(resultOf(state, connection, call_id)),
  };
}

/**
 * Counts the tool call items, for tools of any kind, that have no tool result item on the same
 * connection.
 *
 * @internal
 */
export function countRunningTools(state: TranscriptState): number {
  const done = new Set<string>();
  for (const item of state.items) {
    if (item.type === 'tool_result') done.add(`${state.connections.get(item.id)}:${item.call_id}`);
  }
  let running = 0;
  for (const item of state.items) {
    if (item.type === 'tool_call' && !done.has(`${state.connections.get(item.id)}:${item.call_id}`)) running++;
  }
  return running;
}

/**
 * Returns the connection of an item.
 *
 * @internal
 */
export function connectionOf(state: TranscriptState, item: ConversationTranscriptItem): number | undefined {
  return state.connections.get(item.id);
}
